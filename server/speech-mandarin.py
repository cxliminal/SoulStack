"""Isolated MLX inference for the local FireRedASR2-AED INT8 meeting pack.

Reuses the verified Python, NumPy and MLX of the optional precision pack.
Each request is bounded mono PCM, never a path or a prompt. The parent
retains the sherpa-onnx CPU implementation as the independent fallback.
"""
import base64
import json
import re
import sys
import time
from collections import deque
from pathlib import Path

sys.path[:0] = [str(Path(sys.argv[1]).resolve() / "py"), str(Path(__file__).resolve().parent)]
import mlx.core as mx
import numpy as np
from fire_red_weights import Weights
from mandarin_tone import pitch_change

mx.set_cache_limit(128 * 1024 * 1024)


def _filters():
    bins = np.log1p(np.arange(256) * 16000 / (512 * 700))
    edges = np.linspace(np.log1p(20 / 700), np.log1p(8000 / 700), 82)
    return np.maximum(1 - np.abs(bins[:, None] - edges[None, 1:-1]) / (edges[1] - edges[0]), 0).astype(np.float32)


WINDOW = (np.hanning(400) ** 0.85).astype(np.float32)
FILTERS = _filters()


def features(pcm, meta):
    # Same 16 kHz Kaldi features as the CPU path. Raw int16 scale, complete
    # 25 ms frames at 10 ms hops, no dither, pre-emphasis and Povey window.
    frames = np.lib.stride_tricks.sliding_window_view(pcm.astype(np.float32), 400)[::160]
    x = frames - frames.mean(axis=-1, keepdims=True)
    x -= 0.97 * np.pad(x, ((0, 0), (1, 0)), mode="edge")[:, :-1]
    spec = np.abs(np.fft.rfft(x * WINDOW, 512, axis=-1))[:, :256] ** 2
    mel = np.einsum("ij,jk->ik", spec, FILTERS)
    logmel = np.log(np.maximum(mel, np.finfo(np.float32).eps))
    normalized = (logmel - meta["cmvn_mean"]) * meta["cmvn_inv_stddev"]
    return mx.array(np.pad(normalized, ((0, 6), (0, 0))).astype(np.float16))[None, :, :, None]


def layer(name, index):
    # In this export the first projection has no numeric suffix.
    return name + (f"_{index}" if index else "")


def heads(x):
    return x.reshape(x.shape[0], -1, 20, 64).transpose(0, 2, 1, 3)


def merge(x):
    return x.transpose(0, 2, 1, 3).reshape(x.shape[0], -1, 1280)


def feed_forward(p, x, key):
    y = p.linear(p.norm(x, key + "0"), key + "1")
    return x + 0.5 * p.linear(y * mx.sigmoid(y), key + "4")


def relative_attention(p, x, pos, key):
    n = x.shape[1]
    q, k, v = [
        heads(p.linear(p.norm(x, key + "layer_norm_" + z), key + "w_" + z + "s"))
        for z in "qkv"
    ]
    r = heads(p.linear(pos, key + "linear_pos"))
    u_bias, v_bias = [p.val[key + "pos_bias_" + z][:, None, :] for z in "uv"]
    # Shift each relative-position row i to start at column n-1-i.
    rel = (q + v_bias) @ r.swapaxes(-1, -2)
    padded = mx.pad(rel, ((0, 0), (0, 0), (0, 0), (1, 0)))
    rel = padded.reshape(1, 20, 2 * n, n)[:, :, 1:].reshape(1, 20, n, 2 * n - 1)[:, :, :, :n]
    scores = ((q + u_bias) @ k.swapaxes(-1, -2) + rel) * 0.125
    prob = mx.softmax(scores, axis=-1, precise=True)
    return x + p.linear(merge(prob @ v), key + "fc")


def convolution(p, x, key):
    y = p.linear(p.norm(x, key + "pre_layer_norm"), key + "pointwise_conv1")
    left, right = mx.split(y, 2, axis=-1)
    y = mx.conv1d(left * mx.sigmoid(right), p.val[key + "depthwise_conv.weight"], padding=16, groups=2560)
    y = p.norm(y, key + "batch_norm")
    return x + p.linear(y * mx.sigmoid(y), key + "pointwise_conv2")


def encode(p, pcm):
    x = features(pcm, p.meta)
    for j in (0, 2):
        key = f"encoder.input_preprocessor.conv.{j}"
        x = mx.maximum(mx.conv2d(x, p.val[key + ".weight"], stride=2) + p.val[key + ".bias"], 0.0)
    n = x.shape[1]
    x = p.linear(x.transpose(0, 1, 3, 2).reshape(1, n, 608), "encoder.input_preprocessor.out")
    pos = p.val["encoder.positional_encoding.pe"][:, 5000 - n:4999 + n]
    for i in range(16):
        key = f"encoder.layer_stack.{i}."
        x = feed_forward(p, x, key + "ffn1.net.")
        x = relative_attention(p, x, pos, key + "mhsa.")
        x = convolution(p, x, key + "conv.")
        x = p.norm(feed_forward(p, x, key + "ffn2.net."), key + "layer_norm")
        if i % 4 == 3:
            mx.eval(x)
    cross = []
    for i in range(16):
        cross.append([
            heads(p.linear(x, layer(f"w_{z}s", i), f"decoder.layer_stack.{i}.cross_attn.w_{z}s"))
            for z in "kv"
        ])
    mx.eval(cross)
    return cross


def decode_step(p, tokens, offset, cross, cache, queries=None):
    x = p.val["decoder.tgt_word_emb.weight"][tokens] * (1280 ** 0.5)
    x = x + p.val["decoder.positional_encoding.pe"][:, offset:offset + tokens.shape[1]]
    for i in range(16):
        key = f"decoder.layer_stack.{i}."
        for j, which in enumerate(("self_attn", "cross_attn")):
            name = key + which
            y = p.norm(x, name + "_norm")
            q = heads(p.linear(y, layer("w_qs", i * 2 + j), name + ".w_qs"))
            if j:
                k, v = cross[i]
                if queries is not None and i >= 8:
                    queries.append(q)
            else:
                kv = [heads(p.linear(y, layer(f"w_{z}s", i), name + f".w_{z}s")) for z in "kv"]
                if cache[i]:
                    kv = [mx.concatenate([old, new], axis=2) for old, new in zip(cache[i], kv)]
                cache[i] = kv
                k, v = kv
            mask = "causal" if j == 0 and tokens.shape[1] > 1 else None
            y = mx.fast.scaled_dot_product_attention(q, k, v, scale=0.125, mask=mask)
            x = x + p.linear(merge(y), layer("fc", i * 2 + j), name + ".fc")
        y = p.linear(p.norm(x, key + "mlp_norm"), layer("mlp.w_1", i), key + "mlp.w_1")
        y = y * 0.5 * (1 + mx.erf(y * (0.5 ** 0.5)))
        x = x + p.linear(y, layer("mlp.w_2", i), key + "mlp.w_2")
    result = p.linear(p.norm(x, "decoder.layer_norm_out"), "tgt_word_prj")
    return result if tokens.shape[1] > 1 else result[:, 0]


AMBIGUOUS = re.compile(
    r"(?<![是第零一二两三四五六七八九十百千万亿])([是十])[一二三四五六七八九]"
    r"[零一二三四五六七八九十百千万亿]{0,10}(?:元|块|人|件|套|辆|台|天|点|小时|分钟|万|亿)"
)


def aligned_frame(keys, queries):
    scores = mx.concatenate([q @ k.swapaxes(-1, -2) for q, (k, _) in zip(queries, keys[8:])]) * 0.125
    prob = np.asarray(mx.softmax(scores.astype(mx.float32), axis=-1, precise=True))
    pos = prob.argmax(axis=-1)
    # Early encoder frames often collect attention unrelated to speech.
    peaks = pos[(pos > 8) & (prob.max(axis=-1) > 0.3)]
    if len(peaks) < 9:
        return None
    frame = int(round(np.median(peaks)))
    if np.sum(abs(peaks - frame) <= 3) < max(7, len(peaks) * 0.55):
        return None
    return frame


def repeating_han(words, tokens):
    """Match the parent's rejection threshold, without rescanning text."""
    for size in range(1, min(14, len(words) // 7) + 1):
        if words[-1] != words[-1 - size]:
            continue
        unit = words[-size:]
        if words[-7 * size:] == unit * 7 and all(
                re.fullmatch(r"[\u3400-\u9fff]", tokens[index]) for index in unit):
            return True
    return False


def last_word(keys, before, final, samples, text):
    """Estimate unused audio only when both final tokens have clear, ordered peaks."""
    if not before or not final or samples < 80000 or not re.fullmatch(r"[\u3400-\u9fff]{6,}", text):
        return None
    end = aligned_frame(keys, final)
    if end is None or samples - end * 640 < 32000:
        return None
    previous = aligned_frame(keys, before)
    if previous is not None and 1 <= end - previous <= 18:
        return 40 * end
    return None


class UnfinishedUtterance(ValueError):
    """One path ran out of tokens. The model can still read the next clip."""


def reading_quality(text, scores, vocabulary=None):
    # Only a single token per Han character can be located reliably. Keep
    # logits inside the local worker. A decoder score is not a calibrated
    # probability that a word is correct.
    if len(scores) != len(text) or not re.fullmatch(r"[\u3400-\u9fff]+", text):
        return None
    logits = mx.concatenate(scores, axis=0).astype(mx.float32)
    distribution = mx.softmax(logits, axis=-1, precise=True)
    peaks = np.asarray(mx.max(distribution, axis=1))
    if not np.isfinite(peaks).all():
        return None
    low = np.flatnonzero(peaks <= 0.30).tolist()[:8]
    poor = len(scores) >= 8 and float(peaks.mean()) < 0.72
    quality = {"low": low, "poor": poor} if poor or low else {}
    # Keep only near-ties for single-character units. Non-numeric changes
    # and the probabilities themselves stay inside the local process.
    if vocabulary is not None:
        for i in range(1, len(text)):
            after_number = text[i - 1] in "一二两三四五六七八九十百千万亿"
            if peaks[i] > .90 or (not after_number and peaks[i - 1] > .50):
                continue
            row = np.asarray(distribution[i])
            top = np.argpartition(row, -2)[-2:]
            if row[top[0]] == row[top[1]]:
                continue
            alternate = int(top[np.argmin(row[top])])
            unit = vocabulary[alternate]
            if row[alternate] < .10:
                unit = ""
            if after_number:
                if len(unit) == 1 and unit in "辆件台套份名吨米元斤人天":
                    quality.setdefault("units", []).append([i, unit])
            else:
                # A second possibility is a low-scoring syllable immediately
                # before a physical unit. No scores or alternative sentences
                # leave the local worker.
                physical = "辆件台套份吨米斤"
                if text[i] in physical:
                    unit = text[i]
                if len(unit) == 1 and unit in physical:
                    quality.setdefault("counts", []).append([i, unit])
            if max(len(quality.get("units", [])), len(quality.get("counts", []))) >= 3:
                break
    return quality or None


def verify_prefix(decoder, cross, draft, scoring=None, shi=(), recent=None):
    # Score all the old tokens in parallel against the NEW encoder output.
    # The triangular mask prevents any token from seeing a later answer.
    # Stop at the first disagreement or close call and discard that suffix
    # of the self-attention cache, including the very first disputed token.
    cache = [None] * 16
    tokens = mx.array([[3] + draft[:-1]])
    queries = [] if recent is not None else None
    logits = decode_step(decoder, tokens, 0, cross, cache, queries)[0]
    top = mx.argmax(logits, axis=-1)
    scores = np.asarray(mx.topk(logits, 2, axis=-1))
    uncertain = ~np.isfinite(scores).all(axis=1)
    uncertain |= np.abs(scores[:, 1] - scores[:, 0]) <= 0.07
    mismatch = np.flatnonzero((np.asarray(top) != draft) | uncertain)
    count = int(mismatch[0]) if mismatch.size else len(draft)
    if scoring is not None and count:
        # Keep a potential 是 / 十 pair on the one-step path, with its
        # original attention heads and independent pitch and replay checks.
        # Do not retain any probability or cache computed by an earlier job.
        if shi and any(token in shi for token in draft[:count]):
            pairs = np.asarray(logits[:count, mx.array(shi)].astype(mx.float32))
            for i, token in enumerate(draft[:count]):
                if token in shi and abs(pairs[i, 0] - pairs[i, 1]) <= 6.5:
                    count = i
                    break
        # Only keep the last two accepted positions on the *new* audio.
        # The ending check must never use a rejected token or stale peak.
        if recent is not None:
            for pos in range(max(0, count - 2), count):
                recent.append([q[:, :, pos:pos + 1, :] for q in queries])
        scoring.extend(logits[i:i + 1] for i in range(count))
    if count == len(draft):
        return draft, cache
    if not count:
        return [], [None] * 16
    return draft[:count], [[t[:, :, :count, :] for t in pair] for pair in cache]


class Previews:
    # An identifier by itself never retrieves a previous result. The PCM
    # must also be an exact extension. Keep at most a mic and system lane.
    def __init__(self):
        self.last = {}

    def take(self, key, audio):
        now = time.monotonic()
        self.last = {k: v for k, v in self.last.items() if now - v[0] < 12}
        prior = self.last.pop(key, None)
        if prior and prior[1].size < audio.size and np.array_equal(prior[1], audio[:prior[1].size]):
            return prior[2]
        return []

    def store(self, key, audio, tokens):
        if key and 4 <= len(tokens) <= 160 and audio.size <= 256000:
            if len(self.last) >= 2:
                del self.last[next(iter(self.last))]
            self.last[key] = (time.monotonic(), audio, tokens)



class Recognizer:
    def __init__(self, folder):
        self.previews = Previews()
        rows = (folder / "tokens.txt").read_text(encoding="utf-8").splitlines()
        self.tokens = [row.rsplit(" ", 1)[0] for row in rows]
        self.encoder = Weights(folder / "encoder.int8.onnx")
        self.decoder = Weights(folder / "decoder.int8.onnx")
        self.shi = [self.tokens.index(c) for c in "是十"]

    def second_choice(self, logits, token, queries, cross, pcm):
        values = np.asarray(logits.astype(mx.float32))[0]
        other = self.shi[1 - self.shi.index(token)]
        gap = float(values[token] - values[other])
        if gap > 6.0 or np.sum(values > values[other]) > 1:
            return None
        frame = aligned_frame(cross, queries)
        change = pitch_change(pcm, frame) if frame is not None else None
        return other, gap, change

    def review(self, pcm, cross, cache, words, choices):
        text = "".join(self.tokens[w] for w in words)
        if len(text) != len(words) or not choices:
            return None
        positions = [m for m in AMBIGUOUS.finditer(text) if m.start() in choices]
        if len(positions) != 1:
            return None
        m = positions[0]
        i = m.start()
        other, gap, change = choices[i]
        # Reuse the unchanged prefix. A second decoding branch must agree
        # throughout the complete value, currency or classifier.
        replay = [[v[:, :, :i + 1, :] for v in kv] for kv in cache]
        token = other
        for j in range(i + 1, m.end()):
            scores = decode_step(self.decoder, mx.array([[token]]), j, cross, replay)
            token = mx.argmax(scores, axis=-1).item()
            if token != words[j]:
                return None
        alt = self.tokens[other]
        strength = 1.6 if gap > 4 else 0.8 if gap < 2 else 1.05
        support = change is not None and ((alt == "是" and change < -strength) or (alt == "十" and change > strength))
        if not support and (gap >= 2.0 or (change is not None and abs(change) >= 0.8)):
            return None
        return {"text": text[:i] + alt + text[i + 1:], "prefer": support}

    def transcribe(self, pcm, check=False, preview=None):
        cross = encode(self.encoder, pcm)
        token = mx.array([[3]])  # <sos>
        cache, words = [None] * 16, []
        limit = min(int(pcm.size / 16000 * 12 + 8), 360)
        choices, scores = {}, []
        recent = deque((None, None), maxlen=2)
        # Even on the last caption, re-encode the complete utterance
        # and check the old prefix from SOS. Never trust the previous
        # logits, a different PCM prefix or a saved recording as a draft.
        if preview:
            draft = self.previews.take(preview, pcm)
            if 4 <= len(draft) < limit:
                try:
                    words, cache = verify_prefix(self.decoder, cross, draft,
                                                  scores if check else None, self.shi,
                                                  recent if check and pcm.size >= 80000 else None)
                except Exception:
                    words, cache, scores = [], [None] * 16, []
                    recent = deque((None, None), maxlen=2)
                if words:
                    token = mx.array([[words[-1]]])
        start = len(words)
        logits, queries = None, None
        # Issue one step ahead on Metal before reading the previous token.
        # This uses exactly the same greedy decisions, with no locked prefix.
        for step in range(start, limit + 1):
            previous, previous_scores, previous_heads = token, logits, queries
            if step < limit:
                queries = [] if check else None
                logits = decode_step(self.decoder, token, step, cross, cache, queries)
                token = mx.argmax(logits, axis=-1, keepdims=True)
                mx.async_eval(token)
            if step == start:
                continue
            index = previous.item()
            if index == 4:  # <eos>
                text = "".join(self.tokens[w] for w in words).replace("▁", " ").strip()
                if not check:
                    if preview:
                        self.previews.store(preview, pcm, words)
                    return text
                # An optional pitch check must never lose a completed sentence.
                try:
                    number = self.review(pcm, cross, cache, words, choices)
                except Exception:
                    number = None
                result = {"text": text, "number": number}
                try:
                    quality = reading_quality(text, scores, self.tokens)
                    if quality:
                        result["quality"] = quality
                except Exception:
                    pass
                try:
                    end = last_word(cross, recent[0], recent[1], pcm.size, text)
                    if end:
                        result.setdefault("quality", {})["lastWordMs"] = end
                except Exception:
                    pass
                return result
            if check:
                scores.append(previous_scores)
                recent.append(previous_heads)
            if check and index in self.shi and len(choices) < 4:
                # The pitch check only uses the current token.
                try:
                    detail = self.second_choice(previous_scores, index, previous_heads, cross, pcm)
                    if detail:
                        choices[step - 1] = detail
                except Exception:
                    pass
            words.append(index)
            # Repeated words would be rejected by preciseText. Retry
            # the complete audio once instead of returning a prefix.
            if repeating_han(words, self.tokens):
                raise UnfinishedUtterance
        # A decoder that did not finish cannot supply a verified reading.
        raise UnfinishedUtterance


def serve(model, line):
    request = json.loads(line)
    if request.get("warm"):
        return {"ready": True}
    pcm = np.frombuffer(base64.b64decode(request["pcm"], validate=True), dtype="<i2")
    if not 1600 <= pcm.size <= 480000:
        raise ValueError("Invalid speech duration")
    key = request.get("stream")
    preview = key and request.get("preview") and 25600 <= pcm.size <= 256000
    finish = key and not preview and request.get("check")
    if key and not preview and not finish:
        model.previews.last.pop(key, None)

    def read(audio):
        if finish and audio is pcm:
            try:
                return model.transcribe(audio, check=True, preview=key)
            finally:
                model.previews.last.pop(key, None)
        if request.get("check"):
            return model.transcribe(audio, True)
        if preview and audio is pcm:
            return {"text": model.transcribe(audio, preview=key)}
        return {"text": model.transcribe(audio)}

    try:
        return read(pcm)
    except UnfinishedUtterance:
        pass
    # Keep every original sample at its original position. A short quiet
    # ending can let the decoder finish even when a cut ends mid-speech.
    # Never emit the truncated prefix or extend the recording timeline.
    tail = min(4800, 480000 - pcm.size)
    if tail >= 80:
        try:
            reply = read(np.pad(pcm, (0, tail)))
            return {**reply, "retried": True}
        except UnfinishedUtterance:
            pass
    # A usable empty response lets the parent keep the independent reading.
    # Process / model failures still propagate to the normal CPU fallback.
    return {"text": ""}


if __name__ == "__main__":
    model = Recognizer(Path(sys.argv[2]))
    for line in sys.stdin.buffer:
        try:
            answer = serve(model, line)
        except Exception:
            answer = {"error": True}
        print(json.dumps(answer, ensure_ascii=True, separators=(",", ":")), flush=True)
        del line, answer
