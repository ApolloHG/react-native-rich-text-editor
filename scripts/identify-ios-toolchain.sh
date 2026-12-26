#!/usr/bin/env bash
set -euo pipefail

xcode_hash="$(xcodebuild -version | shasum -a 256 | cut -d ' ' -f 1)"
echo "xcode=$xcode_hash" >> "$GITHUB_OUTPUT"
