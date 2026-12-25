#!/bin/bash
# Build privately. Never clean or replace dist/ under a running web server.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo '需要 macOS。' >&2; exit 1; }
[[ -x node_modules/.bin/vite ]] || { echo '请先在项目目录运行 npm ci。' >&2; exit 1; }
output="$PWD/.local/desktop"
mkdir -p "$output"
stage="$(mktemp -d "$output/.build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
app="$stage/SoulStack.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources"
cp native/desktop/Info.plist "$contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$(node -p "require('./package.json').version")" "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
cp docs/mac-app.md "$resources/SoulStack.txt"
xcrun swiftc -O -parse-as-library -target "$(uname -m)-apple-macosx14.5" -framework WebKit -framework AppKit \
  native/DesktopLinks.swift native/desktop/*.swift -o "$contents/MacOS/SoulStack"

# Compile private copies of the helpers, allowing a running menu to keep
# its original binary and any unsaved quick capture.
mkdir -p "$stage/native/desktop/Tools"
cp native/desktop/Tools/Icon.swift "$stage/native/desktop/Tools/"
cp native/*.swift native/*.plist native/build*.sh native/build-sounds.mjs "$stage/native/"
cp -R shared "$stage/shared"
for helper in build build-menubar build-voice-asr build-extract; do
  bash "$stage/native/$helper.sh"
done
# Generate the icon once for the main app and the independently signed notifier.
cp "$stage/native/build/Soul Stack.app/Contents/Resources/SoulStack.icns" "$resources/SoulStack.icns"
node_modules/.bin/vite build --outDir "$stage/web" >"$stage/vite.log" 2>&1 || { tail -20 "$stage/vite.log"; exit 1; }
node scripts/package-desktop.mjs "$resources/runtime" "$stage/web" "$stage/native/build"
chmod -R go+rX "$app"
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"

# Replace only our own previous build. The installer is a separate step.
target="$output/SoulStack.app"
if [[ -e "$target" || -L "$target" ]]; then
  [[ ! -L "$target" && "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" == local.soulstack.desktop ]] || { echo '已存在其他应用，未覆盖。' >&2; exit 1; }
  mv "$target" "$stage/SoulStack.old"
fi
if ! mv "$app" "$target"; then
  [[ ! -d "$stage/SoulStack.old" ]] || mv "$stage/SoulStack.old" "$target"
  exit 1
fi
echo "$target"
