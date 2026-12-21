"""Rebuild the acoustic focus recordings with python3, numpy, scipy, soundfile and ffmpeg."""

from pathlib import Path
import json
import sys
import tempfile
from subprocess import run
from scores import scores
from concurrent.futures import ProcessPoolExecutor

root = Path(__file__).resolve().parents[2]


def render(score):
    import soundfile as sf
    from studio import perform, rate

    music = perform(score, Path(sys.argv[1]))
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "mix.wav"
        sf.write(path, music, rate, subtype="PCM_24")
        run(["node", "scripts/encode-focus.mjs", path, "ac-" + score.slug], cwd=root, check=True)


if __name__ == "__main__":
    values = [
        dict(
            id="ac-" + s.slug,
            title=s.title,
            category=s.family,
            description=s.colour,
            kind="music",
            bpm=s.bpm,
        )
        for s in scores
    ]
    meta = root / "shared/focus-acoustic.mjs"
    meta.write_text(
        "// Generated from scripts/focus-acoustic/scores.py\nexport const acoustic = [\n"
        + "".join("  " + json.dumps(value, ensure_ascii=False) + ",\n" for value in values)
        + "]\n"
    )
    if len(sys.argv) > 1:
        selected = [s for s in scores if not sys.argv[2:] or s.slug in sys.argv[2:]]
        with ProcessPoolExecutor(max_workers=2) as workers:
            list(workers.map(render, selected))
