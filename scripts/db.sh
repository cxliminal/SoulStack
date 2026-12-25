#!/bin/bash
set -eu
umask 077
export PATH="/Applications/Postgres.app/Contents/Versions/latest/bin:/opt/homebrew/opt/postgresql@17/bin:$PATH"
if [[ -n "${SOULSTACK_PG_BIN:-}" ]]; then
  export PATH="$SOULSTACK_PG_BIN:$PATH"
fi
root="${SOUL_HOME:-$HOME/.local/share/soulstack}"
mkdir -p "$root"
export PGHOST="$root" PGPORT=54836 PGUSER=soulstack
if [[ ! -f "$root/pg/PG_VERSION" ]]; then
  initdb -D "$root/pg" --username=soulstack --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C --no-instructions
  cat >> "$root/pg/postgresql.conf" <<END
listen_addresses = ''
unix_socket_directories = '$root'
unix_socket_permissions = 0700
port = 54836
shared_buffers = 32MB
max_connections = 30
END
fi
if [[ ${1:-} == stop ]]; then
  exec pg_ctl -D "$root/pg" -m fast stop
fi
if ! pg_ctl -D "$root/pg" status >/dev/null; then
  pg_ctl -D "$root/pg" -l "$root/postgres.log" -w start
fi
if ! psql -X -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='soul_stack'" | grep -q 1; then
  createdb soul_stack
fi
