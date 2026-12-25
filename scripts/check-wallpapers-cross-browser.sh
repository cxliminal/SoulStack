#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
CACHE=${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}
FIREFOX_REV=$(node -p "JSON.parse(require('fs').readFileSync('node_modules/playwright-core/browsers.json')).browsers.find((b) => b.name === 'firefox').revision")
WEBKIT_REV=$(node -p "JSON.parse(require('fs').readFileSync('node_modules/playwright-core/browsers.json')).browsers.find((b) => b.name === 'webkit').revision")
WEBKIT=$(find "$CACHE/webkit-$WEBKIT_REV" -type f -name pw_run.sh 2>/dev/null | head -1 || true)
[[ -x "$WEBKIT" ]] || WEBKIT=$(find "$CACHE" -type f -path '*/webkit-*/pw_run.sh' | sort | tail -1)
FIREFOX="$CACHE/firefox-$FIREFOX_REV/firefox/Nightly.app/Contents/MacOS/firefox"

[[ -x "$WEBKIT" ]] || { echo 'WebKit runtime not found. Run npx -p playwright@1.66.0 playwright install webkit.' >&2; exit 1; }
[[ -x "$FIREFOX" ]] || { echo 'Firefox runtime not found. Run npx -p playwright@1.66.0 playwright install firefox.' >&2; exit 1; }

WALLPAPER_ENGINE=chrome node scripts/check-wallpapers.mjs
WALLPAPER_ENGINE=webkit UI_EXECUTABLE="$WEBKIT" node scripts/check-wallpapers.mjs
WALLPAPER_ENGINE=firefox UI_EXECUTABLE="$FIREFOX" node scripts/check-wallpapers.mjs
