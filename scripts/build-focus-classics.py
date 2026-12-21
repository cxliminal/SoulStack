"""Rebuild the CC0 piano album with python3 scripts/build-focus-classics.py [cache-dir].

Free Music Archive's original MP3s are archived at
https://archive.org/details/The_Open_Goldberg_Variations-11823
Only the encoded M4As are needed at runtime.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote


ITEM = 'The_Open_Goldberg_Variations-11823'
ARTIST = 'Kimiko Ishizaka'
ALBUM = 'The Open Goldberg Variations'
ENCODER = Path(__file__).resolve().with_name('encode-focus.mjs')


def fetch(url, dest):
    subprocess.run([
        'curl', '-fsSL', '--retry', '3', '--connect-timeout', '20',
        '--max-time', '180', '--proto', '=https', url, '-o', dest,
    ], check=True)


def tracks(manifest):
    info = manifest['metadata']
    if (info['identifier'] != ITEM or info['creator'] != ARTIST or info['title'] != ALBUM
            or info['licenseurl'].replace('http://', 'https://') !=
            'https://creativecommons.org/publicdomain/zero/1.0/'):
        raise ValueError('Unexpected recording or license, please check the source')
    files = [f for f in manifest['files'] if f['source'] == 'original' and f['name'].endswith('.mp3')]
    files.sort(key=lambda f: int(f['track']))
    if len(files) != 32:
        raise ValueError('Expected Aria, thirty variations and Aria da Capo')
    for number, f in enumerate(files, 1):
        if (int(f['track']) != number or f['creator'] != ARTIST or f['album'] != ALBUM
                or not f['name'].startswith(f'Kimiko_Ishizaka_-_{number:02d}_-_')):
            raise ValueError(f'Unexpected recording for track {number}')
    return files


def build(cache):
    cache.mkdir(parents=True, exist_ok=True)
    manifest = cache / 'archive-meta.json'
    fetch(f'https://archive.org/metadata/{ITEM}', manifest)
    files = tracks(json.loads(manifest.read_text(encoding='utf-8')))

    def encode(f):
        number = f"{int(f['track']):02d}"
        audio = cache / f'{number}.mp3'

        # Compare against the archive's own checksum, including on cache hits.
        def matches(path):
            return (path.exists() and path.stat().st_size == int(f['size'])
                    and hashlib.sha1(path.read_bytes()).hexdigest() == f['sha1'])

        if not matches(audio):
            pending = audio.with_suffix('.mp3.part')
            fetch(f"https://archive.org/download/{ITEM}/{quote(f['name'], safe='')}", pending)
            if not matches(pending):
                raise ValueError(f'Incomplete or invalid download for track {number}')
            pending.replace(audio)
        subprocess.run(['node', ENCODER, audio, f'bach-{number}'], check=True)

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(encode, files))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cache', type=Path, nargs='?', help='dedicated directory for source files')
    args = parser.parse_args()
    with TemporaryDirectory() as scratch:
        build(args.cache or Path(scratch))
