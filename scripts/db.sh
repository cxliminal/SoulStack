#!/bin/bash
set -eu
umask 077
# Resolve one toolchain for setup, launchd and backup. Postgres.app's
# "latest" symlink can switch major versions independently of our cluster.
fail() { echo "$*" >&2; exit 1; }
root="${SOUL_HOME:-$HOME/.local/share/soulstack}"
if [[ -f "$root/pg/PG_VERSION" && "$(cat "$root/pg/PG_VERSION")" != 17 ]]; then
  fail '已有数据目录使用其他 PostgreSQL 版本。请使用原服务备份并迁移至 PostgreSQL 17，未修改原数据。'
fi
if [[ -n "${SOULSTACK_PG_BIN:-}" ]]; then
  candidates=("$SOULSTACK_PG_BIN")
else
  candidates=(
    /Applications/Postgres.app/Contents/Versions/17/bin
    /opt/homebrew/opt/postgresql@17/bin
    /usr/local/opt/postgresql@17/bin
  )
  fallback="$(command -v postgres || true)"
  if [[ "$fallback" == /* ]]; then candidates+=("${fallback%/*}"); fi
fi
pg_bin=''
for dir in "${candidates[@]}"; do
  [[ "$dir" == /* ]] || continue
  for tool in postgres initdb pg_ctl psql createdb pg_dump pg_restore; do
    [[ -x "$dir/$tool" ]] || continue 2
  done
  version="$("$dir/postgres" --version)" || continue
  if [[ "$version" == *" 17."* ]]; then
    pg_bin="$dir"
    break
  fi
done
[[ -n "$pg_bin" ]] || fail '未找到完整的 PostgreSQL 17。请安装 Postgres.app 17 或 brew install postgresql@17，也可将 SOULSTACK_PG_BIN 设为 17 版 bin 目录的绝对路径。'
case "${1:-}" in
  --print-bin) printf '%s\n' "$pg_bin"; exit 0 ;;
  stop) exec "$pg_bin/pg_ctl" -D "$root/pg" -m fast stop ;;
esac

# Only npm's source checkout needs scratch folders. Keep the signed app read-only.
if [[ "${npm_lifecycle_event:-}" == db && -f vite.config.mjs ]]; then
  mkdir -p tmp .local
fi
mkdir -p "$root"
export PGHOST="$root" PGPORT=54836 PGUSER=soulstack
if [[ ! -f "$root/pg/PG_VERSION" ]]; then
  "$pg_bin/initdb" -D "$root/pg" --username=soulstack --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C --no-instructions
  cat >> "$root/pg/postgresql.conf" <<END
listen_addresses = ''
unix_socket_directories = '$root'
unix_socket_permissions = 0700
port = 54836
shared_buffers = 32MB
max_connections = 30
END
fi
if ! "$pg_bin/pg_ctl" -D "$root/pg" status >/dev/null; then
  "$pg_bin/pg_ctl" -D "$root/pg" -l "$root/postgres.log" -w start
fi
exists="$("$pg_bin/psql" -X -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='soul_stack'")"
if [[ "$exists" != 1 ]]; then
  "$pg_bin/createdb" soul_stack
fi
