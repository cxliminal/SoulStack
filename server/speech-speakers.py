"""Local MOSS-Transcribe-Diarize 0.9B inference for one saved block.

The installer pins one safetensors file. Only load tensors. Reuse the
isolated MLX runtime, vocab and BPE merges already in the Qwen pack.
No repository code, model-supplied chat templates or tokenizer scripts.
"""
import base64
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(sys.argv[1])
sys.path.insert(0, str(ROOT / "py"))
import mlx.core as mx
import numpy as np
from mlx_qwen3_asr.decoder import KVCache
from mlx_qwen3_asr.tokenizer import _NativeQwenBPETokenizer

mx.set_cache_limit(128 * 1024**2)
SAMPLE_RATE = 16000
CHUNK = 30 * SAMPLE_RATE
AUDIO = 151671
SCHEMA = "0ecd6ab144bdfe033db104cf6746c562e3e50c54a70234f289b0d0b4110a1849"


def weights(path):
    arrays = mx.load(path, format="safetensors")
    if len(arrays) != 683 or any(v.dtype != mx.bfloat16 for v in arrays.values()):
        raise ValueError("Unexpected tensor types")
    layout = sorted((k, list(v.shape), "BF16") for k, v in arrays.items())
    signature = hashlib.sha256(json.dumps(layout, separators=(",", ":")).encode()).hexdigest()
    if signature != SCHEMA:
        raise ValueError("Unexpected tensor layout")
    return {k.removeprefix("model."): v for k, v in arrays.items()}


def tokenizer():
    bpe = _NativeQwenBPETokenizer(str(ROOT / "model"))
    if bpe.encode("<|audio_start|><|audio_end|>") != [151669, 151670]:
        raise ValueError("Audio token mismatch")
    if bpe.encode("<|im_start|><|im_end|>") != [151644, 151645]:
        raise ValueError("Chat token mismatch")
    return bpe


def frame_tokens(bpe, length):
    # The network expects one timestamp per 62 audio tokens (5 seconds
    # rounded down), plus the unmarked remainder of the last interval.
    task = (
        "请将音频转写为文本，每一段需以起始时间戳和说话人编号（[S01]、[S02]、[S03]…）开头，"
        "正文为对应的语音内容，并在段末标注结束时间戳，以清晰标明该段语音范围。"
    )
    head = bpe.encode("<|im_start|>system\nYou are a helpful assistant.<|im_end|>\n<|im_start|>user\n<|audio_start|>")
    tail = bpe.encode("<|audio_end|>\n" + task + "<|im_end|>\n<|im_start|>assistant\n")
    span = []
    at = 0
    for sec in range(5, int(length / 12.5) + 1, 5):
        end = sec // 5 * 62
        span.extend([AUDIO] * (end - at))
        span.extend(bpe.encode(digit)[0] for digit in str(sec))
        at = end
    span.extend([AUDIO] * (length - at))
    return head + span + tail


def filters():
    slope = math.log(6.4) / 27
    z = np.linspace(0, 15 + math.log(8) / slope, 82)
    bins = np.where(z < 15, z * 1000 / 15, np.exp((z - 15) * slope) * 1000)
    left, center, right = bins[:-2], bins[1:-1], bins[2:]
    hz = np.arange(201)[:, None] * 40
    tri = np.maximum(0, np.minimum((hz - left) / (center - left), (right - hz) / (right - center)))
    return (tri * 2 / (right - left)).astype("f")


WINDOW = np.hanning(401).astype("f")[:-1]
MEL = filters()


def features(pcm):
    padded = np.pad(pcm.astype("f") / 32768, (0, CHUNK - len(pcm)))
    framed = np.lib.stride_tricks.sliding_window_view(np.pad(padded, (200, 200), mode="reflect"), 400)
    power = np.square(np.abs(np.fft.rfft(framed[:-1:160] * WINDOW, axis=1))).astype("f")
    mel = np.log10(np.maximum(np.einsum("ij,jk->ik", power, MEL), 1e-10))
    return mx.array(((np.maximum(mel, mel.max() - 8.0) + 4.0) / 4.0)[None]).astype(mx.bfloat16)


def norm(x, key, eps=1e-5):
    return mx.fast.layer_norm(x, W[key + ".weight"], W[key + ".bias"], eps)


def linear(x, key):
    y = x @ W[key + ".weight"].T
    bias = W.get(key + ".bias")
    return y if bias is None else y + bias


def gelu(x):
    return x * 0.5 * (1 + mx.erf(x * math.sqrt(0.5)))


def encode(x):
    for stride in (1, 2):
        p = "whisper_encoder.conv" + str(stride)
        kernel = W[p + ".weight"].transpose(0, 2, 1)
        x = gelu(mx.conv1d(x, kernel, stride=stride, padding=1) + W[p + ".bias"])
    x = x + W["whisper_encoder.embed_positions.weight"]
    for i in range(24):
        key = f"whisper_encoder.layers.{i}."
        p = key + "self_attn."
        z = norm(x, key + "self_attn_layer_norm")
        q, k, v = [linear(z, p + t + "_proj").reshape(1, -1, 16, 64).transpose(0, 2, 1, 3) for t in "qkv"]
        att = mx.fast.scaled_dot_product_attention(q, k, v, scale=0.125)
        x = x + linear(att.transpose(0, 2, 1, 3).reshape(z.shape), p + "out_proj")
        z = gelu(linear(norm(x, key + "final_layer_norm"), key + "fc1"))
        x = x + linear(z, key + "fc2")
        if i % 6 == 5:
            mx.eval(x)
    return norm(x, "whisper_encoder.layer_norm")


def audio_tokens(audio):
    # Four successive 20 ms encoder frames make one decoder input.
    parts = []
    for start in range(0, len(audio), CHUNK):
        pcm = audio[start : start + CHUNK]
        count = (len(pcm) + 1279) // 1280
        encoded = encode(features(pcm))[:, : count * 4].reshape(1, count, 4096)
        parts.append(encoded)
    z = linear(mx.concatenate(parts, axis=1), "vq_adaptor.layers.0")
    z = linear(z * mx.sigmoid(z), "vq_adaptor.layers.2")
    z = norm(z, "vq_adaptor.layers.3", 1e-6)
    mx.eval(z)
    return z


def rms(x, key):
    return mx.fast.rms_norm(x, W[key + ".weight"], 1e-6)


def language(x, cache):
    offset = cache.offset
    for i in range(28):
        b = f"language_model.layers.{i}."
        z = rms(x, b + "input_layernorm")
        p = b + "self_attn."
        q, k, v = [
            linear(z, p + t + "_proj").reshape(1, x.shape[1], -1, 128).transpose(0, 2, 1, 3)
            for t in "qkv"
        ]
        q, k = [
            mx.fast.rope(rms(t, p + r + "_norm"), 128, traditional=False,
                         base=1000000.0, scale=1.0, offset=offset)
            for t, r in ((q, "q"), (k, "k"))
        ]
        k, v = cache.update(k, v, i)
        mask = "causal" if x.shape[1] > 1 else None
        h = mx.fast.scaled_dot_product_attention(q, k, v, scale=128**-0.5, mask=mask)
        x = x + linear(h.transpose(0, 2, 1, 3).reshape(1, x.shape[1], 2048), p + "o_proj")
        z = rms(x, b + "post_attention_layernorm")
        gate = linear(z, b + "mlp.gate_proj")
        x = x + linear(gate * mx.sigmoid(gate) * linear(z, b + "mlp.up_proj"), b + "mlp.down_proj")
    z = rms(x[:, -1], "language_model.norm")
    return mx.argmax(z @ W["language_model.embed_tokens.weight"].T, axis=-1)


def recognize(audio, bpe):
    encoded = audio_tokens(audio)
    ids = frame_tokens(bpe, encoded.shape[1])
    embedding = W["language_model.embed_tokens.weight"]
    x = embedding[mx.array(ids)]
    x[mx.array(np.flatnonzero(np.array(ids) == AUDIO).astype(np.int32))] = encoded[0]
    # A fast exchange adds a pair of timestamps and a speaker token
    # on every interruption. Keep room for the closing time and EOS.
    limit = min(2800, round(len(audio) / SAMPLE_RATE * 24 + 80))
    cache = KVCache(num_layers=28, max_seq_len=len(ids) + limit)
    token = language(x[None], cache)
    mx.eval(token)
    output = []
    for _ in range(limit):
        previous = token
        token = language(embedding[previous][None], cache)
        mx.async_eval(token)
        value = previous.item()
        if value in (151643, 151645):
            mx.eval(token)
            return bpe.decode(output)
        output.append(value)
        if len(output) > 76 and len(output) % 12 == 0:
            if any(output[-n:] * max(5, 24 // n) == output[-n * max(5, 24 // n):] for n in range(1, 18)):
                break
    # Truncation and loops invalidate the whole proposed timeline.
    mx.eval(token)
    return ""


def serve(line, bpe):
    request = json.loads(line)
    if set(request) != {"pcm"}:
        raise ValueError("Expected PCM only")
    pcm = np.frombuffer(base64.b64decode(request["pcm"], validate=True), dtype="<i2")
    if not 16 * SAMPLE_RATE <= len(pcm) <= 180 * SAMPLE_RATE:
        raise ValueError("Invalid audio length")
    return recognize(pcm, bpe)


if __name__ == "__main__":
    W = weights(sys.argv[2])
    vocab = tokenizer()
    for line in sys.stdin:
        try:
            text = serve(line, vocab)
        except (KeyError, ValueError, TypeError):
            text = ""
        print(json.dumps({"text": text}, ensure_ascii=False), flush=True)
