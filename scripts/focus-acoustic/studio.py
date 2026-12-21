"""Offline render of the SoulStack acoustic lead sheets. No runtime DSP or downloads."""

import numpy as np
import soundfile as sf
from scipy import signal
from functools import lru_cache
from zlib import crc32

rate = 32000
scale = [0, 2, 4, 5, 7, 9, 11]
tau = 2 * np.pi


def filtered(x, freq, mode="lowpass", order=2):
    return signal.sosfilt(signal.butter(order, freq, btype=mode, fs=rate, output="sos"), x, axis=0).astype(
        np.float32
    )


def level(x):
    return x / np.sqrt(np.mean(x[: int(rate * 0.46)] ** 2))


# The Kawai v2 source uses C3 for middle C. Use small transpositions
# from the cleanest samples, keeping enough stereo coherence for mono.
def piano(directory, midi, tone):
    keys = {
        33: "A0",
        36: "C1",
        39: "D#1",
        42: "F#1",
        45: "A1",
        48: "C2",
        52: "E2",
        54: "F#2",
        58: "A#2",
        60: "C3",
        64: "E3",
        66: "F#3",
        68: "G#3",
        70: "A#3",
        72: "C4",
        76: "E4",
        80: "G#4",
        82: "A#4",
    }
    src = min(keys, key=lambda k: abs(midi - k))
    data, hz = sf.read(directory / (keys[src] + ".wav"), frames=44100 * 10, dtype="float32")
    a = int(np.argmax(np.max(np.abs(data), axis=1) > np.max(np.abs(data)) * 0.01))
    data = data[max(0, a - 55) :]
    step = hz / rate * 2 ** ((midi - src) / 12)
    time = np.arange(0, len(data) - 1, step)
    index = time.astype(np.int32)
    frac = (time - index).astype("f")[:, None]
    a = data[index] * (1 - frac) + data[index + 1] * frac
    if np.mean(a[:rate, 0] * a[:rate, 1]) < 0:
        a[:, 1] *= -1
    cutoff = {"felt": 1950, "jazz": 2550}.get(tone, 3650) + (midi - 54) * 23
    return level(filtered(a * 0.64 + a.mean(axis=1, keepdims=True) * 0.36, cutoff))


def synth(key, family, voice):
    f = 440 * 2 ** ((key - 69) / 12)
    rng = np.random.default_rng(133 * key + voice + 13 * len(family))
    air = family in ("dizi", "xiao")
    bowed = family in ("cello", "strings")
    n = int(rate * (8 if bowed else 6))
    t = np.arange(n) / rate
    if air or bowed:
        # Partial vibrato, slightly asynchronous desks in the string section.
        count = 1 if air else (2 if family == "cello" else 4)
        sound = np.zeros((n, 2))
        for i in range(count):
            vibrato = (1 - np.exp(-t * 2)) * np.sin(
                tau * (rng.uniform(4.3, 5.3) * t + 0.044 * np.sin(6 * t)) + i
            )
            drift = rng.uniform(-0.0015, 0.0015) + 0.0007 * np.sin(4.3 * t + i)
            phase = tau * f / rate * np.cumsum(1 + drift + 0.0019 * vibrato - 0.018 * np.exp(-t * 31))
            x = np.zeros_like(phase)
            for k in range(1, min(14 if bowed else 6, int(9000 / f))):
                h = k * f
                weight = k ** (-1.13 if bowed else -2.5)
                if bowed:
                    weight *= 0.42 + 1 / (1 + ((h - 480) / 290) ** 2) + 0.72 / (1 + ((h - 1200) / 240) ** 2)
                x += np.sin(k * phase + rng.uniform(-3, 3)) * weight
            noise = filtered(rng.normal(size=n), [f * 0.65, min(f * 7, 6000)], "bandpass")
            x += noise * (0.011 if bowed else 0.035) * (0.6 + 0.4 * np.exp(-8 * t))
            swell = 0.92 + 0.046 * np.sin(3 * t + i) + 0.03 * np.sin(6.4 * t)
            pan = ((i + 0.5) / count - 0.5) * 1.45
            sound += (x * swell)[:, None] * np.sqrt([1 - pan, 1 + pan])
        return level(sound).astype("f")
    # Two polarizations of a plucked string, a bridge reflection and
    # instrument-body resonances. Upper partials decay faster than the root.
    pick, decay, softness, bend = {
        "nylon": (0.214, 1.04, 0.28, 0),
        "folk": (0.166, 1.2, 0.22, 0),
        "steel": (0.126, 1.22, 0.16, 0),
        "pizz": (0.22, 0.33, 0.39, 0),
        "harp": (0.19, 1.7, 0.31, 0),
        "qin": (0.152, 1.15, 0.25, 0.009),
        "zheng": (0.102, 1.8, 0.17, 0.004),
        "pipa": (0.078, 0.79, 0.27, 0.005),
    }[family]
    pick += rng.uniform(-0.012, 0.012)
    decay *= np.clip((280 / f) ** 0.28, 0.64, 1.25)
    phase = tau * f * (t + 0.00020 * (1 - np.exp(-23 * t)) + bend / 5 * np.sin(4 * t) * np.exp(-t * 1.3))
    x = np.zeros(n)
    for k in range(1, min(22, int(9200 / f))):
        h = k * f
        box = 0.65 + 0.43 / (1 + ((h - 202) / 55) ** 2) + 0.46 / (1 + ((h - 410) / 137) ** 2)
        w = np.sin(np.pi * k * pick) / (k ** (1.07 + softness)) * box
        a = phase * k * (1 + 0.000018 * k * k)
        amount = 1 / decay * (1 + (k - 1) ** 1.2 * 0.34)
        length = min(n, int(7 * rate / amount))
        x[:length] += (
            w * (np.sin(a[:length]) + 0.32 * np.sin(a[:length] * 1.0017)) * np.exp(-t[:length] * amount)
        )
    x += filtered(rng.normal(size=n), [280, 4200], "bandpass") * 0.024 * np.exp(-50 * t)
    mono = level(x).astype("f")
    return np.stack([mono, mono], axis=1)


def room(dry, seconds, amount, rng):
    # Exponential stereo impulse with sparse early reflections, a
    # decorrelated high-density tail and darker air absorption.
    wet = np.zeros_like(dry)
    n = int(rate * seconds * 1.4)
    t = np.arange(n) / rate
    mono = dry.mean(axis=1)
    for side in range(2):
        impulse = rng.standard_normal(n) * np.exp(-6.91 * t / seconds) * (1 - np.exp(-24 * t))
        impulse[: int(rate * 0.018)] = 0
        impulse = filtered(impulse, [160, 3600], "bandpass")
        impulse *= 1 / np.sqrt(np.sum(impulse**2))
        for delay in (0.023, 0.047, 0.059, 0.087):
            impulse[int(rate * (delay + rng.uniform(-0.005, 0.005)))] += rng.uniform(0.11, 0.21)
        out = signal.oaconvolve(mono, impulse)
        wet[:, side] = out[: len(dry)]
        wet[: n - 1, side] += out[len(dry) :]
    wet *= amount * np.sqrt(np.mean(dry**2) / np.mean(wet**2))
    return dry + wet


def perform(score, directory):
    rng = np.random.default_rng(crc32(score.slug.encode()))
    mode = score.voicing
    eastern = score.family == "东方雅乐"
    strings = score.family == "室内弦乐"
    guitar = score.family == "指弹吉他"
    pluck = {"silk": "zheng", "xiao": "qin", "dizi": "zheng", "duet": "nylon", "bossa": "nylon"}.get(
        mode, mode
    )
    bass = pluck if guitar or eastern or mode in ("pizz", "harp") else "piano"
    lead = mode if mode in ("xiao", "dizi", "zheng", "qin", "pipa", "folk", "steel", "nylon") else "piano"
    beats = len(score.bass.split()[0])
    tick = 30 / score.bpm
    a, b = score.theme.split(), score.bridge.split()
    # Pickup, statement, development, variation and return. Leave the last
    # harmony ringing into the next iteration instead of repeating a silent gap.
    bars = [(s, "prelude") for s in a[:4]] + [(s, "theme") for s in a] + [(s, "bridge") for s in b]
    if tick * beats * 32 < 104:
        bars += [(s, "answer") for s in b[4:] + a[4:]]
    bars += [(s, "return") for s in a] + [(s, "coda") for s in b[4:]]
    length = int(tick * beats * rate * len(bars))
    mix = np.zeros((length, 2), dtype="f")

    @lru_cache(None)
    def sample(note, inst, variant):
        if inst == "piano":
            return piano(directory, note, mode)
        return synth(note, inst, variant)

    def play(inst, key, when, duration, gain, pan=0):
        wind = inst in ("xiao", "dizi")
        bow = inst in ("strings", "cello")
        dry = sample(key, inst, 0 if inst == "piano" or bow else int(rng.integers(0, 2)))
        attack = 0.38 if bow else 0.093 if wind else 0.0025 if inst == "piano" else 0.006
        release = 0.87 if bow else 0.23 if wind else 0.49 if inst == "piano" else 0.40
        idx = round((when + rng.normal(0, 0.010)) * rate) % length
        length_note = min(len(dry), int((duration + release) * rate))
        fade = np.ones(length_note, dtype="f")
        up = min(int(rate * attack), length_note)
        down = min(int(rate * release), length_note)
        fade[:up] *= np.sin(np.linspace(0, np.pi / 2, up)) ** 2
        fade[-down:] *= np.cos(np.linspace(0, np.pi / 2, down)) ** 2
        if bow:
            fade *= 0.86 + 0.14 * np.sin(np.linspace(0, np.pi, length_note))
        pan = np.clip(pan + (key - 57) * 0.009, -0.62, 0.62)
        soft = np.clip(1 - (key - 60) * 0.009, 0.68, 1.25)
        volume = gain * rng.uniform(0.928, 1.053) * soft
        value = dry[:length_note] * fade[:, None] * np.array([1 - pan, 1 + pan], dtype="f") ** 0.5 * volume
        first = min(length - idx, length_note)
        mix[idx : idx + first] += value[:first]
        mix[: length_note - first] += value[first:]

    def pitch(num):
        return score.tonic + scale[(num - 1) % 7] + 12 * ((num - 1) // 7)

    for i, (bar, section) in enumerate(bars):
        root = int(bar[0])
        tune = bar[1:]
        start = i * tick * beats
        size = tick * beats
        dynamics = {
            "prelude": 0.85,
            "theme": 0.94,
            "bridge": 1.02,
            "answer": 0.93,
            "return": 0.98,
            "coda": 0.84,
        }[section]
        dynamics *= 1 + 0.08 * np.sin((i + 0.45) * np.pi / 4)
        final = i == len(bars) - 1
        pattern = score.bass.split()[(i + (section == "return")) % 2]
        fundamental = pitch(root)
        while fundamental > (52 if guitar else 50):
            fundamental -= 12
        if guitar and fundamental < 40:
            fundamental += 12
        third = 3 if root in (2, 3, 6) else 4
        offsets = [0, 7, 12, 12 + third, 19, 24]
        if eastern:
            offsets = [0, 7, 12, 14 if root in (1, 4, 5) else 12 + third, 19, 24]
        if mode == "jazz" or mode == "bossa":
            offsets = [0, 7, 10 if root in (2, 3, 5, 6) else 11, 12 + third, 19, 26]
        chord = [fundamental + j for j in offsets]
        # Spread the picked voices across four courses. Stagger chord
        # onsets slightly, and let upper notes ring to the pedal change.
        for slot, num in enumerate(pattern):
            if num == "." or (final and slot >= beats * 0.5):
                continue
            notes = {"r": [0, 1], "t": [1, 2, 3], "u": [3, 4]}.get(num)
            if not notes:
                notes = [int(num) - 1]
            pos = slot + (0.15 if mode in ("jazz", "bossa") and slot % 2 else 0)
            amp = 0.53 if slot == 0 else 0.38 if len(notes) == 1 else 0.29
            if section == "prelude":
                amp *= 1.14
            for j, note in enumerate(notes):
                length_note = (beats - pos) * tick * 0.94
                if bass in ("pizz", "pipa") or mode in ("bossa", "jazz"):
                    length_note = min(length_note, tick * (2.35 if note == 0 else 1.47))
                play(
                    bass,
                    chord[note],
                    start + tick * pos + j * 0.028,
                    length_note,
                    dynamics * amp,
                    -0.22 if guitar or eastern else -0.12,
                )
        # Counterpoint is thinner on first presentation; rise to full
        # ensemble in the B section, with the cello below the melody.
        if strings or mode == "xiao":
            if section != "prelude" or i >= 2:
                amp = 0.29 if mode == "cello" else 0.18
                play("cello", fundamental, start + 0.034, size - 0.16, amp * dynamics, -0.29)
                if section in ("bridge", "return", "answer") and not final:
                    for j in (1, 3):
                        play("strings", chord[j], start + 0.09, size - 0.32, 0.126 * dynamics, 0.17)
                if mode == "cello" and i % 2:
                    play("cello", chord[1], start + size * 0.53, size * 0.39, 0.19 * dynamics, -0.12)
        if section == "prelude":
            # Quiet foreshadowing of the first line.
            if i % 2 == 0:
                play(
                    lead,
                    pitch(int(tune.strip(".")[0], 16)),
                    start + tick * 0.5,
                    size * 0.52,
                    dynamics * 0.56,
                    0.1,
                )
            else:
                play(lead, chord[4], start + size * 0.51, size * 0.47, dynamics * 0.57, 0.15)
            continue
        for j, d in enumerate(tune):
            if d in ".-":
                continue
            degree = int(d, 16)
            key = pitch(degree)
            count = 1
            while j + count < beats and tune[j + count] == "-":
                count += 1
            offset = 0.15 if mode in ("jazz", "bossa") and j % 2 else 0.022
            pos = start + (j + offset) * tick
            inst = lead
            if mode == "duet" and section in ("bridge", "answer"):
                inst = "nylon"
            elif mode == "silk" and section == "bridge":
                inst = "zheng"
            elif mode == "pizz" and section == "answer":
                inst = "harp"
            if section == "return" and i % 4 >= 2:
                if key <= 69 and not eastern and not guitar:
                    play("piano", key + 12, pos + 0.029, tick * count * 0.85, 0.22 * dynamics, 0.05)
                elif count >= 3:
                    play(bass, chord[4], pos + tick * 1.3, tick * 0.84, 0.26 * dynamics, -0.14)
            if eastern and count >= 3 and i % 3 == 1 and degree in (2, 3, 6, 9, 10):
                play(inst, pitch(degree - 1), pos - 0.103, 0.09, 0.29 * dynamics, 0.2)
            if section == "answer" and key <= 72:
                key += 12
            duration = tick * (count - 0.12)
            if inst == "piano":
                duration = min(tick * (beats - j), duration + 0.36)
            amp = 0.84 if j == 0 else 0.71
            if inst in ("xiao", "dizi"):
                amp *= 0.76
            if count == 1:
                amp *= 0.9
            play(inst, key, pos, duration, amp * dynamics, 0.20 if guitar or eastern else 0.08)
    send = 0.18 if guitar else 0.31 if strings or eastern else 0.225
    mix = room(mix, 2.8 if eastern or strings else 2.05, send, rng)
    mix = filtered(mix, 37, "highpass")
    return mix * (0.78 / np.max(np.abs(mix)))
