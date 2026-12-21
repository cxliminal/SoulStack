#!/bin/bash
set -eu
cd "$(dirname "$0")"
app="build/Soul Stack Voice.app"
binary="$app/Contents/MacOS/VoiceASR"
if [[ -x "$binary" && "$binary" -nt VoiceASR.swift && "$binary" -nt VoiceASRInfo.plist ]] &&
  /usr/bin/codesign --verify --strict "$app" >/dev/null 2>&1; then
  exit 0
fi
mkdir -p "$app/Contents/MacOS"
cp VoiceASRInfo.plist "$app/Contents/Info.plist"
/usr/bin/xcrun swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.0" \
  -framework AppKit -framework Speech VoiceASR.swift -o "$binary"
/usr/bin/codesign --force --sign - "$app"
/usr/bin/codesign --verify --strict "$app"
