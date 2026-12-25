#!/bin/bash
set -eu
cd "$(dirname "$0")"
app="build/Soul Stack.app"
binary="$app/Contents/MacOS/Reminders"
if [[ -x "$binary" && "$binary" -nt DesktopLinks.swift && "$binary" -nt Notifications.swift && "$binary" -nt Info.plist &&
      -s "$app/Contents/Resources/SoulStack.icns" && "$binary" -nt desktop/Tools/Icon.swift &&
      "$binary" -nt build.sh && "$binary" -nt build-sounds.mjs && "$binary" -nt ../shared/sounds.mjs ]] &&
  /usr/bin/codesign --verify --strict "$app"; then
  exit 0
fi
# Leave the installed notifier available while compiling and signing.
mkdir -p build
stage="$(mktemp -d "build/.notifications.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="$stage/Soul Stack.app"
mkdir -p "$bundle/Contents/MacOS"
cp Info.plist "$bundle/Contents/"
node build-sounds.mjs "$bundle/Contents/Resources"
# Notification Center identifies the sender by this helper's own bundle.
/usr/bin/xcrun swift desktop/Tools/Icon.swift "$stage/SoulStack.iconset"
/usr/bin/iconutil -c icns "$stage/SoulStack.iconset" -o "$bundle/Contents/Resources/SoulStack.icns"
/usr/bin/xcrun swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.0" DesktopLinks.swift Notifications.swift -o "$bundle/Contents/MacOS/Reminders"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --strict "$bundle"
mkdir -p "$app/Contents/MacOS" "$app/Contents/_CodeSignature" "$app/Contents/Resources"
mv "$bundle/Contents/Resources/"*.wav "$bundle/Contents/Resources/SoulStack.icns" "$app/Contents/Resources/"
mv "$bundle/Contents/Info.plist" "$app/Contents/"
mv "$bundle/Contents/_CodeSignature/CodeResources" "$app/Contents/_CodeSignature/"
mv "$bundle/Contents/MacOS/Reminders" "$binary"
/usr/bin/codesign --verify --strict "$app"
touch "$app"
