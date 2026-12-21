#!/bin/bash
# Install only the standalone desktop application. No change to launchd,
# existing data or the running web, menu or notification helpers.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
src="$PWD/.local/desktop/SoulStack.app"
id=local.soulstack.desktop
[[ -d "$src" && ! -L "$src" && "$(plutil -extract CFBundleIdentifier raw "$src/Contents/Info.plist")" == "$id" ]] ||
  { echo '请先运行 npm run mac:build。' >&2; exit 1; }
codesign --verify --strict --deep "$src"
parent=/Applications
if [[ ! -w "$parent" || ( -d "$HOME/Applications/SoulStack.app" && ! -e "$parent/SoulStack.app" ) ]]; then
  parent="$HOME/Applications"
  mkdir -p "$parent"
fi
target="$parent/SoulStack.app"
if [[ -e "$target" || -L "$target" ]]; then
  [[ ! -L "$target" && -O "$target" && "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" == "$id" ]] ||
    { echo '有其他同名应用，已保留。' >&2; exit 1; }
  if /usr/bin/pgrep -f "^$target/Contents/MacOS/SoulStack( |$)" >/dev/null; then
    echo '请先保存修改并退出正在运行的 SoulStack。' >&2
    exit 1
  fi
fi
stage="$(mktemp -d "$parent/.SoulStack.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
ditto "$src" "$stage/SoulStack.app"
codesign --verify --strict --deep "$stage/SoulStack.app"
if [[ -d "$target" ]]; then mv "$target" "$stage/Previous.app"; fi
if ! mv "$stage/SoulStack.app" "$target" || ! codesign --verify --strict --deep "$target"; then
  [[ ! -d "$target" ]] || mv "$target" "$stage/Failed.app"
  [[ ! -d "$stage/Previous.app" ]] || mv "$stage/Previous.app" "$target"
  exit 1
fi
echo "已安装到 $target"
