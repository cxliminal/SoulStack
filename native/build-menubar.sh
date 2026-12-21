#!/bin/bash
set -eu
cd "$(dirname "$0")"
app="build/Soul Stack Bar.app"
binary="$app/Contents/MacOS/SoulStackBar"
if [[ -x "$binary" && "$binary" -nt DesktopLinks.swift && "$binary" -nt QuickClient.swift && "$binary" -nt MenuBar.swift &&
      "$binary" -nt MenuBarInfo.plist && "$binary" -nt build-menubar.sh &&
      "$binary" -nt build-sounds.mjs && "$binary" -nt ../shared/sounds.mjs ]] &&
  /usr/bin/codesign --verify --strict "$app" >/dev/null 2>&1; then
  exit 0
fi
mkdir -p build
stage="$(mktemp -d "build/.menubar.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="$stage/Soul Stack Bar.app"
mkdir -p "$bundle/Contents/MacOS"
cp MenuBarInfo.plist "$bundle/Contents/Info.plist"
node build-sounds.mjs "$bundle/Contents/Resources" --menubar
/usr/bin/xcrun swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.0" \
  -framework AppKit -framework Carbon DesktopLinks.swift QuickClient.swift MenuBar.swift -o "$bundle/Contents/MacOS/SoulStackBar"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --strict "$bundle"
# Publish the signed executable by rename so an open menu can finish its requests.
mkdir -p "$app/Contents/MacOS" "$app/Contents/_CodeSignature" "$app/Contents/Resources"
mv "$bundle/Contents/Info.plist" "$app/Contents/"
mv "$bundle/Contents/Resources/"*.wav "$app/Contents/Resources/"
mv "$bundle/Contents/_CodeSignature/CodeResources" "$app/Contents/_CodeSignature/"
mv "$bundle/Contents/MacOS/SoulStackBar" "$binary"
/usr/bin/codesign --verify --strict "$app"
