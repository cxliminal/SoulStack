#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
if [[ ! -x build/Extract || Extract.swift -nt build/Extract ]]; then
  /usr/bin/xcrun swiftc -target "$(uname -m)-apple-macosx13.0" Extract.swift -o build/Extract
fi
