"""An isolated, offline MLX decoder for 16 kHz mono PCM from SoulStack.

The parent process owns capture, language selection, file decoding and VAD.
Only one utterance at a time is received. No recording paths or network access
are needed. Never echo a transcript to stderr, including on decoder failure.
"""
import base64
import json
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root / "py"))
import mlx.core as mx
import numpy as np
from mlx_qwen3_asr import load_model, transcribe

mx.set_cache_limit(128 * 1024 * 1024)
model, _ = load_model(str(root / "model"), dtype=mx.bfloat16)


def decode(request):
    if request.get("warm"):
        return {"ready": True}
    pcm = np.frombuffer(base64.b64decode(request["pcm"], validate=True), dtype="<i2")
    if not 1600 <= pcm.size <= 30 * 16000:
        return {"error": True}
    samples = pcm.astype(np.float32) / 32768
    result = transcribe(
        samples,
        model=model,
        language=request.get("language"),
        context=request.get("context", ""),
        dtype=mx.bfloat16,
        max_new_tokens=min(480, int(32 + pcm.size * 14 / 16000)),
    )
    return {"text": result.text.strip(), "language": result.language}


for line in sys.stdin.buffer:
    try:
        answer = decode(json.loads(line))
    except Exception:
        answer = {"error": True}
    print(json.dumps(answer, ensure_ascii=True, separators=(",", ":")), flush=True)
    del line, answer
