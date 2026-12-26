#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../ios/SoulStackMobile"

if ! xcodebuild -version >/dev/null 2>&1; then
  echo '需要完整版 Xcode。当前开发者目录只有 Command Line Tools，无法使用 iOS SDK。' >&2
  exit 2
fi
if ! command -v xcodegen >/dev/null 2>&1; then
  echo '需要 XcodeGen。安装后重新运行 npm run ios:build。' >&2
  exit 2
fi

xcodegen generate
xcodebuild -project SoulStackMobile.xcodeproj -scheme SoulStackMobile \
  -destination 'generic/platform=iOS' -sdk iphoneos "$@" build
