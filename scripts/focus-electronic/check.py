"""Validate the encoded pieces against the score, including actual decoded audio."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

from build import ROOT, TRACKS, catalog

local = Path.home() / '.local/share/soulstack/media-tools/bin'
ffmpeg = os.getenv('FFMPEG') or shutil.which('ffmpeg') or str(local / 'ffmpeg')
ffprobe = os.getenv('FFPROBE') or shutil.which('ffprobe') or str(Path(ffmpeg).with_name('ffprobe'))


def check(piece):
    path = ROOT / 'public/focus-audio' / ('el-' + piece.id + '.m4a')
    raw = subprocess.check_output([
        ffprobe, '-v', 'error', '-of', 'json', '-show_streams', str(path)
    ])
    stream, = json.loads(raw)['streams']
    assert stream['codec_name'] == 'aac' and stream['channels'] == 2, path
    assert stream['sample_rate'] == '44100', path
    length = float(stream['duration'])
    bars = length * piece.bpm / (piece.meter * 60)
    assert 95 <= length <= 165 and abs(bars - round(bars)) < .025, (path, length)
    output = subprocess.run([
        ffmpeg, '-nostdin', '-nostats', '-hide_banner', '-i', str(path),
        '-af', 'ebur128=peak=true:framelog=verbose,silencedetect=n=-50dB:d=0.75',
        '-f', 'null', '-'
    ], check=True, capture_output=True, text=True).stderr
    assert 'silence_start' not in output, path
    level, spread, peak = (float(re.search(key + r':\s+(-?[\d.]+)', output).group(1))
                           for key in ('I', 'LRA', 'Peak'))
    assert abs(level + 20) < .6 and peak < -1 and spread < 12, (path, level, peak, spread)
    digest = hashlib.sha256(path.read_bytes()).digest()
    return digest, length, level, peak, spread, path.stat().st_size


if __name__ == '__main__':
    module = ROOT / 'shared' / 'focus-electronic.mjs'
    exported = subprocess.check_output([
        'node', '--input-type=module', '-e',
        'import { electronic } from ' + json.dumps(module.as_uri()) +
        '; console.log(JSON.stringify(electronic))'
    ])
    assert json.loads(exported) == catalog()
    with ThreadPoolExecutor(2) as executor:
        checks = list(executor.map(check, (piece for _, piece in TRACKS)))
    hashes, lengths, levels, peaks, spreads, sizes = zip(*checks)
    assert len(set(hashes)) == len(TRACKS)
    print(f'{len(checks)} unique stereo files, {sum(sizes)/1024**2:.2f} MiB, '
          f'{sum(lengths):.1f}s total ({min(lengths):.1f} to {max(lengths):.1f}s)')
    print(f'Loudness {min(levels):.1f} to {max(levels):.1f} LUFS. Max peak {max(peaks):.1f} dBTP. '
          f'LRA {min(spreads):.1f} to {max(spreads):.1f} LU.')
