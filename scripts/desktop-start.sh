#!/bin/bash
# Called by the macOS app only if the web service is offline.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
: "${SOUL_HOME:?Desktop data directory missing}"
export SOULSTACK_PG_BIN="$PWD/pg/bin"
export PATH="$PWD/bin:$SOULSTACK_PG_BIN:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
[[ -x bin/node && -x pg/bin/postgres && -f dist/index.html ]] || { echo '桌面运行文件不完整。' >&2; exit 1; }
# Keep command-line providers installed alongside the matching NVM Node
# visible when opened from Finder, without sourcing interactive shell files.
nvm_bin="$HOME/.nvm/versions/node/$("$PWD/bin/node" --version)/bin"
if [[ -d "$nvm_bin" ]]; then export PATH="$PATH:$nvm_bin"; fi
if [[ -f "$SOUL_HOME/pg/PG_VERSION" ]] && [[ "$(cat "$SOUL_HOME/pg/PG_VERSION")" != 17 ]]; then
  echo '已有数据目录需要匹配的 PostgreSQL 版本，请使用原本的本机服务。' >&2
  exit 1
fi
/bin/bash scripts/db.sh
exec "$PWD/bin/node" server/index.mjs
