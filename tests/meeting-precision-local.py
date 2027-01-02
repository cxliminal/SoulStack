"""Local identity checks against the installed MLX decoder, with no network."""
import base64
import importlib.util
from pathlib import Path
import sys

script = Path(__file__).resolve().parents[1] / "server" / "speech-precision.py"
spec = importlib.util.spec_from_file_location("speech_precision", script)
speech = importlib.util.module_from_spec(spec)
spec.loader.exec_module(speech)
raw = sys.stdin.buffer.read(16 * 32000)
assert raw and len(raw) % 2 == 0
raw = raw.ljust(3 * 32000, b'\0')


def fail(*args, **kwargs):
    raise AssertionError("unexpected fallback")


# Exercise both length bounds, the token limit, context, and cleanup of
# preview state at the final. Do not hand any generated text to the next turn.
def compare(pcm, language, context, forced_budget=None):
    samples = speech.np.frombuffer(pcm, dtype="<i2").astype(speech.np.float32) / 32768
    budget = forced_budget or min(480, int(32 + samples.size * 14 / 16000))
    reference = speech.transcribe(
        samples, model=speech.model, language=language, context=context,
        dtype=speech.mx.bfloat16, max_new_tokens=budget,
    )
    prior = speech.transcribe
    try:
        speech.transcribe = fail
        if forced_budget:
            result = speech.short_turn(samples, language, context, forced_budget)
        else:
            speech.streams[17] = (speech.time.monotonic(), None, None, None)
            result = speech.decode({
                "pcm": base64.b64encode(pcm), "stream": 17,
                "language": language, "context": context,
            })
            assert 17 not in speech.streams
    finally:
        speech.transcribe = prior
    assert result == {"text": reference.text.strip(), "language": reference.language}
    return result


compare(raw[:96000], "Chinese", "")
full = compare(raw, "Chinese", "项目、进度")
assert full["text"]
compare(raw[:96000], "English", "")
compare((raw + bytes(16 * 32000))[:16 * 32000], "Chinese", "")
compare(raw, "Chinese", "", 1)
compare(raw, "Chinese", "", 4)
compare(raw[:96000], "Chinese", "")
original = speech.short_turn
try:
    speech.short_turn = fail
    fallback = speech.decode({"pcm": base64.b64encode(raw), "language": "Chinese", "context": "项目、进度"})
    assert fallback == full
finally:
    speech.short_turn = original
