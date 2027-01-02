"""Render the controlled local channel and echo benchmarks. No user input."""
import json
import math
import random
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "py"))
import numpy as np

out = Path(sys.argv[2])
rate = 16000


def load(i):
    with wave.open(str(out / f"probe{i:02d}.wav")) as f:
        if (f.getnchannels(), f.getframerate(), f.getsampwidth()) != (1, rate, 2):
            raise ValueError("Unexpected fixture audio format")
        return np.frombuffer(f.readframes(f.getnframes()), "<i2").astype(float)


texts = json.loads((out / "phrases.json").read_text(encoding="utf-8"))
clips = [load(i) for i in range(len(texts))]


def scaled(i, rms):
    x = clips[i]
    return x * (rms * 32768 / math.sqrt(np.dot(x, x) / len(x)))


def save(name, starts, audio):
    annotations = []
    for i, start in enumerate(starts):
        end = start + len(clips[i])
        annotations.append(f'xmin = {start/rate:.6f}\nxmax = {end/rate:.6f}\ntext = "{texts[i]}"\n')
    pcm = np.rint(audio.clip(-32768, 32767)).astype("<i2")
    with wave.open(str(out / (name + ".wav")), "wb") as f:
        f.setnchannels(1 if pcm.ndim == 1 else pcm.shape[1])
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(pcm.tobytes())
    (out / (name + ".TextGrid")).write_text("".join(annotations), encoding="utf-8")


def sequence(name, levels):
    pos = 2500
    starts = []
    audio = np.zeros(pos + sum(map(len, clips)) + 8000)
    for i, x in enumerate(clips):
        starts.append(pos)
        samples = scaled(i, levels[i % len(levels)])
        audio[pos:pos+len(x)] += samples
        if name == "room":
            # Synthetic short early reflections followed by a weak late tail.
            for offset, gain in [(430, .23), (821, -.15), (1270, .12), (2048, -.073), (3851, .04)]:
                audio[pos+offset:pos+offset+len(x)] += gain * samples
        pos += len(x)
    if name == "room":
        rng = random.Random(2472)
        for i in range(len(audio)):
            audio[i] += rng.gauss(0, 130) + 45 * math.sin(i * 2 * math.pi * 50 / rate)
    save(name, starts, audio)


def overlap():
    # Every pair speaks at once with the second voice delayed by 740 ms.
    pos = 1600
    starts = []
    for i in range(0, len(clips), 2):
        starts.extend([pos, pos + 11840])
        pos += max(len(clips[i]), 11840 + len(clips[i + 1]))
    tracks = np.zeros((pos + 8000, 2))
    for i, start in enumerate(starts):
        tracks[start:start+len(clips[i]), i % 2] = scaled(i, .03)
    save("overlap", starts, tracks)


def speaker():
    # Alternating remote and local voices with three interruptions. Only
    # the left channel picks up the room response from the right channel.
    pos = 1600
    starts = []
    for i, x in enumerate(clips[:16]):
        if i % 5 == 4:
            pos -= round(min(len(x) * .48, 2.2 * rate))
        starts.append(pos)
        pos += len(x) + 3200
    tracks = np.zeros((pos, 2))
    for i, start in enumerate(starts):
        tracks[start:start+len(clips[i]), i % 2] += scaled(i, .032)
    save("split", starts, tracks)

    def shift(x, n):
        return np.pad(x[:-n], (n, 0))

    delayed = shift(tracks[:, 1], 957)
    direct = np.convolve(delayed, [.035, .065, .15, .065, .045, .025, .01], mode="same")
    tracks[:, 0] += (direct + .045 * shift(delayed, 67) - .047 * shift(delayed, 190)
                     + .015 * shift(delayed, 577) + .009 * shift(delayed, 1468))
    tracks[:, 0] += np.random.default_rng(2472).normal(0, 11, pos)
    save("speaker", starts, tracks)


sequence("linked", [.03])
sequence("uneven", [.035, .00125, .003, .015])
sequence("room", [.026])
overlap()
speaker()
