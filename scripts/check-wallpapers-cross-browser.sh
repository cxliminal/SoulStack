#!/bin/bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Let the installed playwright-core resolve its own matching runtime.
for engine in chrome webkit firefox; do
  WALLPAPER_ENGINE="$engine" node scripts/check-wallpapers.mjs
done
node scripts/summarize-wallpapers.mjs chrome webkit firefox
