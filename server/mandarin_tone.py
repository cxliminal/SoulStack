"""Corroborate the two decoded readings 是 / 十 with a short pitch contour.

No speaker profile or text sent out of the isolated process. A noisy,
unvoiced, short or ambiguous syllable yields no preference.
"""
import numpy as np


def _pitch(samples, low):
    # 5 ms hop. Extend the window from 45 to 60 ms for lower pitches
    # so we still have several periods to estimate the contour.
    length, nfft, lag, threshold = (960, 1920, 340, 0.43) if low else (720, 1536, 240, 0.53)
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(samples, length // 2), length)[::80]
    centered = frames - frames.mean(axis=1, keepdims=True)
    rms = np.sqrt(np.mean(centered ** 2, axis=1))
    window = np.hanning(length)
    autocorr = np.fft.irfft(np.abs(np.fft.rfft(centered * window, nfft)) ** 2, nfft)[:, :lag + 2]
    weights = np.fft.irfft(np.abs(np.fft.rfft(window, nfft)) ** 2, nfft)[:lag + 2]
    autocorr *= weights[0] / weights
    autocorr /= np.maximum(autocorr[:, :1], 1e-6)
    peaks = (autocorr[:, 1:-1] > autocorr[:, :-2]) & (autocorr[:, 1:-1] >= autocorr[:, 2:])
    hz = 16000 / np.arange(1, lag + 1)
    scores = np.where(peaks & (hz <= 440), autocorr[:, 1:-1] + 0.05 * np.log2(hz / 400), -1)
    best = scores.argmax(axis=-1)
    confidence = autocorr[np.arange(len(best)), best + 1]
    return np.where((rms >= max(5, rms.max() * 0.04)) & (confidence >= threshold) & (hz[best] <= 440), hz[best], 0)


def _voicing(samples, center):
    # Find the trailing edge of sustained unvoiced frication near the
    # attention peak. The vowel can be much shorter than the consonant.
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(samples, 128), 256)[::80]
    spectra = np.abs(np.fft.rfft(frames * np.hanning(256))) ** 2
    high = spectra[:, 30:93].sum(axis=-1)
    low = spectra[:, 1:28].sum(axis=-1)
    noise = (high > high.max() * 0.035) & (low < high * 1.45)
    hiss = np.convolve(noise, np.ones(5), 'same') >= 3
    ends = []
    for i in np.flatnonzero(hiss[:-1] & ~hiss[1:]):
        if abs(i - center) > 21:
            continue
        start = i
        while start > 0 and hiss[start - 1]:
            start -= 1
        if i - start >= 6:
            ends.append((abs(i - center) - 0.6 * min(i - start, 16), i))
    if len(ends) > 1 and sorted(ends)[1][0] - min(ends)[0] < 5:
        return None
    return min(ends)[1] if ends else None


def pitch_change(pcm, frame):
    # Analyze at most 640 ms. One encoder frame is 40 ms.
    start = max(0, frame - 9)
    samples = pcm[640 * start:640 * (frame + 7)].astype(float)
    if len(samples) < 2400:
        return None
    onset = _voicing(samples, (frame - start) * 8)
    if onset is None:
        return None
    change = _contour(_pitch(samples, False), onset, False)
    if change is not None and abs(change) > 0.65:
        return change
    return _contour(_pitch(samples, True), onset, True)


def _contour(pitch, onset, low):
    i = onset
    while i < len(pitch) and not pitch[i]:
        i += 1
    if i >= onset + (9 if low else 12):
        return None
    contour = []
    gaps = 0
    for hz in pitch[i:i + 11]:
        if not hz:
            gaps += 1
            if low and gaps <= 2:
                continue
            break
        if contour and abs(np.log2(hz / contour[-1])) > 0.23:
            break
        contour.append(hz)
    if len(contour) < (6 if low else 5) or (low and np.median(contour) > 125):
        return None
    width = max(2, len(contour) // 3)
    return float(12 * np.log2(np.mean(contour[-width:]) / np.mean(contour[:width])))
