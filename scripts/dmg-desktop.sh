#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
out="$PWD/.local/desktop"
app="$out/SoulStack.app"
[[ -d "$app" && ! -L "$app" && "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == local.soulstack.desktop ]] ||
  { echo '请先运行 npm run mac:build。' >&2; exit 1; }
codesign --verify --deep --strict "$app"
stage="$(mktemp -d "$out/.disk.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/image"
ditto "$app" "$stage/image/SoulStack.app"
ln -s /Applications "$stage/image/Applications"
hdiutil create -quiet -format UDZO -fs HFS+ -volname SoulStack -srcfolder "$stage/image" "$stage/SoulStack.dmg"
hdiutil verify -quiet "$stage/SoulStack.dmg"
dest="$out/SoulStack-macOS-$(uname -m).dmg"
[[ ! -d "$dest" && ! -L "$dest" ]]
mv -f "$stage/SoulStack.dmg" "$dest"
echo "$dest"
