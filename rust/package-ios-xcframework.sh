#!/usr/bin/env bash
set -euo pipefail

directory="${1:?Missing iOS output directory}"
framework="${2:?Missing XCFramework name}"
library="${3:?Missing library filename}"
xz_level=9
[[ "$framework" =~ ^[A-Za-z0-9_]+\.xcframework$ && "$library" =~ ^lib[a-z0-9_]+\.a$ ]] || {
    echo "error: expected an XCFramework name and a static library filename" >&2
    exit 1
}

mkdir -p "$directory/sim-fat"
lipo -create \
    "$directory/aarch64-apple-ios-sim/$library" \
    "$directory/x86_64-apple-ios/$library" \
    -output "$directory/sim-fat/$library"

work="$(mktemp -d "$directory/xcframework.XXXXXX")"
trap 'rm -rf "$work"' EXIT
xcodebuild -create-xcframework \
    -library "$directory/aarch64-apple-ios/$library" \
    -library "$directory/sim-fat/$library" \
    -output "$work/$framework"
COPYFILE_DISABLE=1 tar --options "xz:compression-level=$xz_level" \
    -cJf "$work/$framework.tar.xz" -C "$work" "$framework"
rm -rf "$directory/$framework"
mv "$work/$framework" "$directory/"
mv "$work/$framework.tar.xz" "$directory/"
