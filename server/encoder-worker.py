"""Single-file adapter. Stdin and stdout are reserved for the local API."""
import json
from pathlib import Path
import shlex
import signal
import sys


def stop(*_args):
    # Unwind TemporaryDirectory even on a user-initiated group termination.
    raise SystemExit(130)


signal.signal(signal.SIGTERM, stop)
sys.path.insert(0, str(Path(__file__).resolve().parent / 'video_encoder' / 'src'))
from reencoder import reencode_video

job = json.load(sys.stdin)
report = reencode_video(job['input'], job['output'], job['options'])
report['result'] = report.pop('output')
report.pop('input_path', None)
report.pop('output_path', None)
# Text for the clipboard only. The runner itself always uses an argv list.
report['command'] = shlex.join(report['command'])
json.dump(report, sys.stdout, allow_nan=False)
