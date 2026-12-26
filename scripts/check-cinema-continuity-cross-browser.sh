#!/bin/bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

for engine in chrome webkit firefox; do
  WALLPAPER_ENGINE="$engine" node scripts/check-cinema-continuity.mjs
  WALLPAPER_ENGINE="$engine" node scripts/check-lake-continuity.mjs
done
