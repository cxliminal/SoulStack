"""An isolated, offline MLX decoder for 16 kHz mono PCM from SoulStack.

The parent process owns capture, language selection, file decoding and VAD.
Inputs are bounded utterances or cumulative captions. Only two temporary
decoder states are retained in RAM. No recording paths or network access
are needed. Never echo a transcript to stderr, including on decoder failure.
"""
import base64
import json
import sys
import time
from pathlib import Path

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root / "py"))
import mlx.core as mx
import numpy as np
from mlx_qwen3_asr import load_model, transcribe

mx.set_cache_limit(128 * 1024 * 1024)
model, _ = load_model(str(root / "model"), dtype=mx.bfloat16)


streams = {}
session = None


def preview(key, samples, language, context):
    # The session reuses the loaded weights. Keep each microphone / system
    # lane separate. A request id alone can never retrieve earlier text:
    # require an exact PCM prefix and matching language and vocabulary.
    global session
    if session is None:
        from mlx_qwen3_asr.session import Session
        session = Session(model, dtype=mx.bfloat16, tokenizer_model=str(root / "model"))
    previous = streams.pop(key, None)
    state, offset = None, 0
    if previous:
        _, old, settings, old_state = previous
        if (settings == (language, context) and old.size < samples.size
                and np.array_equal(samples[:old.size], old)):
            state, offset = old_state, old.size
    if state is None:
        state = session.init_streaming(
            language=language, context=context, chunk_size_sec=samples.size / 16000,
            max_context_sec=17, max_new_tokens=240, finalization_mode="latency",
        )
    # If the UI skipped a tick, consume the entire new suffix in one step.
    state.chunk_size_samples = samples.size - offset
    session.feed_audio(samples[offset:], state)
    if len(streams) >= 2:
        del streams[next(iter(streams))]
    streams[key] = time.monotonic(), samples, (language, context), state
    return {"text": state.text.strip(), "language": language}


# Decode one short, fixed-language turn without waiting for the CPU at
# every token. At most one model step is outstanding. The prompt, greedy
# choices, EOS and repetition limits are identical to the offline decoder.
# There is no text draft, shared prefix, conversation state or sampling.
turn_tokenizer = None


def short_turn(samples, language, context, budget):
    global turn_tokenizer
    from mlx_qwen3_asr.audio import compute_features
    from mlx_qwen3_asr.generate import GenerationConfig, detect_repetition
    from mlx_qwen3_asr.tokenizer import Tokenizer, parse_asr_output
    if turn_tokenizer is None:
        turn_tokenizer = Tokenizer(str(root / "model"))
    mel, lengths = compute_features(samples)
    features, _ = model.audio_tower(mel.astype(mx.bfloat16), lengths)
    prompt = turn_tokenizer.build_prompt_tokens(
        n_audio_tokens=features.shape[1], language=language, context=context,
    )
    limit = len(prompt) + budget
    cache = model.create_cache(max_seq_len=limit)
    positions = mx.broadcast_to(mx.arange(limit)[None, None, :], (1, 3, limit))
    logits = model.prefill(
        input_ids=mx.array([prompt]), audio_features=features,
        position_ids=positions[:, :, :len(prompt)], cache=cache,
    )
    stop = GenerationConfig(max_new_tokens=budget).eos_token_ids
    current = mx.argmax(logits, axis=-1)
    tokens = []
    for position in range(len(prompt), limit):
        if position + 1 < limit:
            scores = model.step(
                input_ids=current, position_ids=positions[:, :, position:position + 1],
                cache=cache, validate_input_ids=False,
            )
            following = mx.argmax(scores, axis=-1)
            mx.async_eval(following)
        word = current.item()
        if word in stop:
            break
        tokens.append(word)
        if position + 1 == limit or detect_repetition(tokens):
            break
        current = following
    text = parse_asr_output(turn_tokenizer.decode(tokens), user_language=language)[1]
    return {"text": text.strip(), "language": language}


def decode(request):
    now = time.monotonic()
    for previous in list(streams):
        if now - streams[previous][0] > 12:
            del streams[previous]
    if request.get("warm"):
        return {"ready": True}
    pcm = np.frombuffer(base64.b64decode(request["pcm"], validate=True), dtype="<i2")
    if not 1600 <= pcm.size <= 30 * 16000:
        return {"error": True}
    samples = pcm.astype(np.float32) / 32768
    key = request.get("stream")
    if key:
        if request.get("preview") and 25600 <= samples.size <= 256000:
            try:
                return preview(key, samples, request.get("language"), request.get("context", ""))
            except Exception:
                # Never take the saved-file decoder down with a preview.
                streams.pop(key, None)
                return {"text": ""}
        # A final may end *before* the last preview due to pause lookahead.
        # Always decode the committed samples afresh, without a locked prefix.
        streams.pop(key, None)
    budget = min(480, int(32 + pcm.size * 14 / 16000))
    language = request.get("language")
    if 48000 <= samples.size <= 256000 and language in ("Chinese", "English"):
        try:
            return short_turn(samples, language, request.get("context", ""), budget)
        except Exception:
            # Other compatible offline runtimes can use their public API.
            pass
    result = transcribe(
        samples,
        model=model,
        language=request.get("language"),
        context=request.get("context", ""),
        dtype=mx.bfloat16,
        max_new_tokens=budget,
    )
    return {"text": result.text.strip(), "language": result.language}


if __name__ == "__main__":
    for line in sys.stdin.buffer:
        try:
            answer = decode(json.loads(line))
        except Exception:
            answer = {"error": True}
        print(json.dumps(answer, ensure_ascii=True, separators=(",", ":")), flush=True)
        del line, answer
