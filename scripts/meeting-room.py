"""Synthetic room tone and brief replies for repeatable, offline ASR tests."""
import json
from pathlib import Path
import subprocess
import sys
import wave

pack, output, ffmpeg, suite = sys.argv[1:]
sys.path.insert(0, str(Path(pack) / "py"))
import numpy as np

folder = Path(output)
rate = 16000
rng = np.random.default_rng(14001)
table = []


def save(key, samples):
    with (folder / (key + ".wav")).open("xb") as file, wave.open(file, "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", "NONE"))
        stream.writeframes(samples.tobytes())


def signal(mode):
    n = rate * 8
    t = np.arange(n) / rate
    z = rng.standard_normal(n)

    def band(upper, lower=0):
        f = np.fft.rfftfreq(n, 1 / rate)
        return np.fft.irfft(np.fft.rfft(z) * ((f > lower) & (f < upper)))

    hum = np.sin(2 * np.pi * 100 * t) + 0.35 * np.sin(2 * np.pi * 50 * t)
    drift = np.sqrt(0.54 + 0.46 * np.sin(2 * np.pi * 1.13 * t))
    if mode == "steady":
        return z
    if mode == "pulses":
        return (0.02 + (np.arange(n) % 14303 < 880)) * z
    if mode == "wind":
        return band(120) * drift
    if mode == "fan":
        return band(800, 75) + 0.11 * hum
    if mode == "clicks":
        return (rng.random(n) > 0.999) * np.sign(z)
    if mode == "objects":
        return band(2800, 450) * np.exp(-20 * (t % 0.584)) * drift
    if mode == "office":
        return 0.05 * z + 0.28 * hum + band(400, 170) * (0.5 + drift)
    if mode == "air":
        return band(2300, 180) * drift
    if mode == "hiss":
        return band(7830, 5600)
    if mode == "steps":
        return band(380, 80) * np.exp(-32 * (t % 0.54)) + 0.005 * z
    if mode == "rain":
        return np.abs(z) ** 3.2 * np.sign(z)
    if mode == "rustle":
        return band(1630, 230) * np.clip((t % 0.937 - 0.25) * 2, 0, 1) * np.clip((0.796 - t % 0.937) * 2, 0, 1)
    raise ValueError(mode)


def pcm(x):
    return np.clip(np.rint(x), -32768, 32767).astype("<i2")


def phrase(voice, text, i):
    aiff = folder / "reply.aiff"
    subprocess.run(["/usr/bin/say", "-v", voice, "-r", str(163 + (i % 3) * 18), "-o", aiff, text], check=True)
    raw = subprocess.check_output([
        ffmpeg, "-nostdin", "-v", "error", "-i", aiff, "-ac", "1", "-ar", str(rate), "-f", "f32le", "pipe:1",
    ])
    a = np.frombuffer(raw, "<f4")
    active = np.flatnonzero(abs(a) > 0.012)
    if not active.size:
        raise ValueError("Empty phrase")
    a = a[max(0, active.min() - 1600):active.max() + 1250].copy()
    a /= np.mean(a ** 2) ** 0.5
    return np.pad(a, (4700, 14000))


sounds = []
for level in [0.0015, 0.004, 0.027]:
    for mode in "steady pulses wind fan clicks objects office air hiss steps rain rustle".split():
        u = signal(mode)
        x = np.pad(pcm(u * (level * 32768 / np.mean(u * u) ** 0.5)), (8000, 14000))
        key = "ambient%02d" % len(sounds)
        sounds.append(x)
        if suite == "noise":
            save(key, x)
            table.append(dict(key=key, group=mode))

if suite == "replies":
    for words, voices in [
        ("好 嗯 是 不 对 要 先等一下 五 行 别 发 喂 我 收到 可以 六", ["Tingting", "Eddy (Chinese (China mainland))"]),
        ("Okay I The No Yeah Yes Fine Stop Wait Three Hold Sure So Oh Right Hi", ["Samantha", "Daniel"]),
    ]:
        for i, text in enumerate(words.split()):
            voice = phrase(voices[i % 2], text, i)
            for group, level, snr in [
                ("clean", 0.035, None), ("veryLow", 0.0015, None), ("snr5", 0.016, 5), ("snr0", 0.016, 0),
            ]:
                x = voice.copy()
                if snr is not None:
                    index = [0, 3, 6, 7, 8, 10][i % 6] + 12 * ((i // 6) % 3)
                    noise = sounds[index][13000:13000 + len(x)].astype("f")
                    x += noise / np.mean(noise ** 2) ** 0.5 / 10 ** (snr / 20)
                key = "shortreply%03d" % len(table)
                save(key, pcm(x * 32768 * level))
                table.append(dict(key=key, group=group, truth=text))

if len(table) != {"noise": 36, "replies": 128}[suite]:
    raise ValueError("Unexpected suite length")
print(json.dumps(table))
