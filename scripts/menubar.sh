#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
project="$(pwd -P)"
domain="gui/$(id -u)"
label=local.soulstack.menubar
target="$domain/$label"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
data="${SOUL_HOME:-$HOME/.local/share/soulstack}"
app="$project/native/build/Soul Stack Bar.app"
binary="$app/Contents/MacOS/SoulStackBar"

fail() { echo "$*" >&2; exit 1; }
loaded() { /bin/launchctl print "$target" >/dev/null 2>&1; }
running() { /usr/bin/pgrep -x SoulStackBar >/dev/null 2>&1; }

stop_menubar() {
  if loaded; then
    /bin/launchctl bootout "$target" || true
  fi
  if running; then
    /usr/bin/pkill -x SoulStackBar || true
  fi
}

write_plist() {
  node - "$label" "$project" "$data" "$binary" <<'NODE' | /usr/bin/plutil -convert xml1 -o "$1" -
const [Label, WorkingDirectory, SOUL_HOME, Binary] = process.argv.slice(2)
const HOME = process.env.HOME
console.log(JSON.stringify({
  Label, WorkingDirectory,
  ProgramArguments: [Binary],
  EnvironmentVariables: { HOME, SOUL_HOME, SOUL_STACK_URL: 'http://127.0.0.1:4761' },
  RunAtLoad: true, KeepAlive: false, Umask: 0o077,
}))
NODE
  /usr/bin/plutil -lint "$1" >/dev/null
  chmod 600 "$1"
}

[[ "$(uname -s)" == Darwin && "$EUID" != 0 ]] || fail '菜单栏助手仅支持本机 macOS 用户会话。'

case "${1:-status}" in
  build)
    bash native/build-menubar.sh
    echo "菜单栏助手编译完成：$app"
    ;;
  install)
    bash native/build-menubar.sh
    mkdir -p "$agents" "$data"
    stop_menubar
    tmp="$(mktemp "$agents/.$label.XXXXXX")"
    trap 'if [[ -f "$tmp" ]]; then unlink "$tmp"; fi' EXIT
    write_plist "$tmp"
    mv -f "$tmp" "$plist"
    /bin/launchctl bootstrap "$domain" "$plist"
    echo "Soul Stack 菜单栏助手已安装并启动（默认快捷键 ⌥⇧ Space）"
    ;;
  start)
    bash native/build-menubar.sh
    if running; then echo "Soul Stack 菜单栏助手已在运行"; exit 0; fi
    /usr/bin/open -g "$app"
    echo "Soul Stack 菜单栏助手已启动（默认快捷键 ⌥⇧ Space）"
    ;;
  stop)
    stop_menubar
    echo "Soul Stack 菜单栏助手已停止"
    ;;
  restart)
    bash native/build-menubar.sh
    stop_menubar
    if [[ -f "$plist" ]]; then
      /bin/launchctl bootstrap "$domain" "$plist"
    else
      /usr/bin/open -g "$app"
    fi
    echo "Soul Stack 菜单栏助手已重启"
    ;;
  uninstall)
    stop_menubar
    if [[ -f "$plist" ]]; then unlink "$plist"; fi
    echo "Soul Stack 菜单栏助手登录项已卸载"
    ;;
  status)
    if running; then echo "Soul Stack 菜单栏助手正在运行（⌥⇧ Space 快速录入）"
    elif [[ -x "$binary" ]]; then echo "Soul Stack 菜单栏助手已编译，未运行"
    else echo "Soul Stack 菜单栏助手尚未编译"; fi
    ;;
  *)
    fail '用法  npm run menubar -- install | start | stop | restart | status | uninstall'
    ;;
esac
