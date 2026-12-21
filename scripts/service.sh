#!/bin/bash
# User LaunchAgent only. The database cluster is deliberately independent.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
project="$(pwd -P)"
domain="gui/$(id -u)"
label=local.soulstack.web
target="$domain/$label"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
data="${SOUL_HOME:-$HOME/.local/share/soulstack}"
logs="$data/logs"
url=http://127.0.0.1:4761

fail() { echo "$*" >&2; exit 1; }
loaded() { /bin/launchctl print "$target" >/dev/null 2>&1; }
ready() { /usr/bin/curl -q -fs --max-time 2 --noproxy '*' "$url/api/state" -o /dev/null; }
wait_ready() {
  for ((i=0; i<60; i++)); do
    if loaded && ready; then echo "Soul Stack 已启动  $url"; return; fi
    sleep 0.25
  done
  fail "尚未确认服务就绪。请查看 $logs/error.log"
}
stop_agent() {
  if loaded; then
    /bin/launchctl bootout "$target"
    for ((i=0; i<100; i++)); do
      if ! loaded; then return; fi
      sleep 0.25
    done
    fail '正在等待服务停止，请稍后再试。'
  fi
}
require_free_port() {
  if /usr/sbin/lsof -nP -iTCP:4761 -sTCP:LISTEN >/dev/null 2>&1; then
    fail '端口 4761 正在使用。请先关闭占用该端口的前台服务。'
  fi
}
write_agent() {
  # JSON → plist handles XML metacharacters. The shell command is constant,
  # and the absolute Node executable is passed as a separate argument.
  local pg_bin
  pg_bin="$(/bin/bash scripts/db.sh --print-bin)"
  node - "$label" "$project" "$data" "$pg_bin" <<'NODE' | /usr/bin/plutil -convert xml1 -o "$1" -
const {dirname} = require('node:path')
const [Label, WorkingDirectory, SOUL_HOME, SOULSTACK_PG_BIN] = process.argv.slice(2)
const HOME = process.env.HOME
const PATH = [dirname(process.execPath), HOME+'/.local/bin', '/opt/homebrew/bin',
  '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
console.log(JSON.stringify({
  Label, WorkingDirectory,
  ProgramArguments: ['/bin/bash', '-c', '/bin/bash scripts/db.sh && exec "$1" server/index.mjs',
    'soul-stack', process.execPath],
  EnvironmentVariables: {HOME, PATH, SOUL_HOME, SOULSTACK_PG_BIN},
  RunAtLoad: true, KeepAlive: true, ThrottleInterval: 10, ExitTimeOut: 20,
  AbandonProcessGroup: true, Umask: 0o077,
  StandardOutPath: SOUL_HOME+'/logs/server.log',
  StandardErrorPath: SOUL_HOME+'/logs/error.log'
}))
NODE
  /usr/bin/plutil -lint "$1" >/dev/null
  chmod 600 "$1"
}

[[ "$(uname -s)" == Darwin && "$EUID" != 0 ]] || fail '请在本机 macOS 用户会话中运行，无需 sudo。'
[[ "$data" == /* && "$HOME" == /* ]] || fail 'HOME 和 SOUL_HOME 需要绝对路径。'
[[ ! -L "$plist" ]] || fail "拒绝改动符号链接 $plist"
if [[ -e "$plist" ]]; then
  [[ -f "$plist" && -O "$plist" &&
     "$(/usr/bin/plutil -extract Label raw "$plist")" == "$label" &&
     "$(/usr/bin/plutil -extract WorkingDirectory raw "$plist")" == "$project" ]] ||
    fail "已有同名配置不属于本项目，未改动 $plist"
  if [[ "${1:-status}" != install ]]; then
    logs="$(/usr/bin/plutil -extract EnvironmentVariables.SOUL_HOME raw "$plist")/logs"
  fi
elif loaded; then
  fail '检测到来源不明的同名服务，未做更改。'
fi

case "${1:-status}" in
  install)
    [[ ! -L "$logs" ]] || fail "日志目录不能为符号链接 $logs"
    mkdir -p "$agents" "$logs"
    chmod 700 "$logs"
    for file in "$logs/server.log" "$logs/error.log"; do
      [[ ! -L "$file" && ( ! -e "$file" || -f "$file" ) ]] || fail "日志路径无效 $file"
      touch "$file"
      chmod 600 "$file"
    done
    tmp="$(mktemp "$agents/.$label.XXXXXX")"
    trap 'if [[ -f "$tmp" ]]; then unlink "$tmp"; fi' EXIT
    write_agent "$tmp"
    if loaded && cmp -s "$plist" "$tmp"; then
      wait_ready
      exit 0
    fi
    stop_agent
    require_free_port
    mv -f "$tmp" "$plist"
    /bin/launchctl bootstrap "$domain" "$plist"
    wait_ready
    ;;
  restart)
    [[ -f "$plist" ]] || fail '请先运行 npm run service -- install'
    stop_agent
    require_free_port
    /bin/launchctl bootstrap "$domain" "$plist"
    wait_ready
    ;;
  uninstall)
    stop_agent
    if [[ -f "$plist" ]]; then unlink "$plist"; fi
    echo 'Soul Stack 后台服务已卸载。保留独立运行的 PostgreSQL、数据及日志。'
    ;;
  status)
    if loaded; then
      echo "日志目录  $logs"
      ready && echo "Soul Stack 正在运行  $url" || fail '服务已加载，接口暂未就绪。'
    elif [[ -f "$plist" ]]; then echo 'Soul Stack 已安装，未运行。'
    else echo 'Soul Stack 后台服务尚未安装。'; fi
    ;;
  *) fail '用法  npm run service -- install | uninstall | status | restart' ;;
esac
