#!/bin/bash
# Run from any working directory. Resolve local runtimes without changing
# how the user's relative input, output and YAML paths are interpreted.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd -P)"
media="${SOUL_HOME:-$HOME/.local/share/soulstack}/media-tools"
export PATH="${SOULSTACK_FFMPEG_DIR:-$media/bin}:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
for python in "${SOULSTACK_ENCODER_PYTHON:-}" "$repo/.local/video-encoder-env/bin/python3" "${SOULSTACK_MEDIA_PYTHON:-$media/venv/bin/python3}" "$(command -v python3 || true)"; do
  if [[ -x "$python" ]] && "$python" -I -B -c 'import sys; assert sys.version_info >= (3,10)' >/dev/null 2>&1; then
    exec "$python" -I -B "$repo/server/video_encoder/reencode.py" "$@"
  fi
done
echo '视频编码需要 Python 3.10 或更高版本。' >&2
exit 1
