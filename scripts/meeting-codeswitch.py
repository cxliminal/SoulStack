"""Local evaluation only. Read the official CAiRE/ASCEND Parquet from disk.
https://huggingface.co/datasets/CAiRE/ASCEND (CC BY-SA 4.0)
"""
import hashlib
import io
import json
import sys
import wave
from pathlib import Path

# One Parquet file per split at revision 737e9800ae31be9932ba8464c80366559bd28424.
HASHES = {
    "validation": "3bdec53d2abfd3dd4f0d86a6df4e27e60f20660edc9b66055ae0ef8ec05cf7e2",
    "test": "a4c81d2b5ed6124f052089a695972808c16e0ce0c365ec9773c5d1a8fcf043a7",
}


def prepare(path, dest, labelled=False):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    split = next((name for name, value in HASHES.items() if value == digest), None)
    if split is None:
        raise SystemExit("请使用指定版本的 ASCEND 验证集或测试集。")
    try:
        import pyarrow.parquet as pq
    except ImportError:
        raise SystemExit("只有此评测脚本需要 Python 3 的 pyarrow 环境。") from None
    rows = [r for r in pq.read_table(path).to_pylist() if r["language"] == "mixed"]
    # Never score an unknown span by slicing an ASR segment after decoding.
    # In the labelled suite, replay complete utterances from scratch.
    with_unknown = sum("[UNK]" in r["transcription"].upper() for r in rows)
    if labelled:
        rows = [r for r in rows if "[UNK]" not in r["transcription"].upper()]
    clips = []
    seen = set()
    samples = 0
    for offset in range(0, len(rows), 20):
        key = f"ascend-{split}{'-labelled' if labelled else ''}-{offset // 20:02d}"
        data = bytearray(16000)
        labels = []
        for row in rows[offset:offset + 20]:
            with wave.open(io.BytesIO(row["audio"]["bytes"])) as wav:
                if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
                    raise ValueError("需要 16 kHz 单声道 PCM16")
                pcm = wav.readframes(wav.getnframes())
            seen.add(hashlib.sha256(pcm).digest())
            samples += len(pcm) // 2
            text = row["transcription"].strip().replace('"', '').replace("\n", " ")
            start = len(data) / 32000
            data += pcm
            end = len(data) / 32000
            data += bytes(32000)
            labels.append(f'xmin = {start:.8f}\nxmax = {end:.8f}\ntext = "{text}"\n')
        with wave.open(str(dest / (key + ".wav")), "wb") as out:
            out.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            out.writeframes(data)
        (dest / (key + ".TextGrid")).write_text("".join(labels), encoding="utf8")
        clips.append(key)
    print(json.dumps({
        "labelled": labelled, "sourceWithUnknown": with_unknown,
        "sessions": len({r["session_id"] for r in rows}),
        "split": split, "utterances": len(rows), "unique": len(seen),
        "speakers": len({r["original_speaker_id"] for r in rows}),
        "seconds": round(samples / 16000, 4), "clips": clips,
    }))


if __name__ == "__main__":
    prepare(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:] == ["--labelled"])
