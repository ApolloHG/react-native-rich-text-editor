#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -eq 0 || ( "$#" -eq 3 && "$2" =~ ^[A-Za-z0-9_]+$ && "$3" =~ ^[a-z0-9_]+$ ) ]] || {
    echo "usage: $0 [PACKAGE_ROOT FRAMEWORK_NAME LIBRARY_NAME]" >&2
    exit 1
}
package_root="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)}"
framework_name="${2:-EditorCore}.xcframework"
library="lib${3:-editor_core}.a"
archive="$package_root/rust/ios/$framework_name.tar.xz"
framework="$package_root/ios/$framework_name"
digest_file_name="source-archive.sha256"

[[ -f "$archive" ]] || {
    build=build:rust:ios
    if [[ "$#" -gt 0 ]]; then build=build:native; fi
    echo "error: $archive is missing; in a source checkout run npm run $build in $package_root" >&2
    exit 1
}

archive_digest="$(shasum -a 256 "$archive" | cut -d ' ' -f 1)"
complete_framework() {
    [[ -s "$1/Info.plist" && -s "$1/ios-arm64/$library" && -s "$1/ios-arm64_x86_64-simulator/$library" ]]
}
if [[ -f "$framework/$digest_file_name" && "$(<"$framework/$digest_file_name")" == "$archive_digest" ]] && complete_framework "$framework"; then
    exit 0
fi

staging="$(mktemp -d "$package_root/ios/$framework_name.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
tar -xJf "$archive" -C "$staging"
complete_framework "$staging/$framework_name" || {
    echo "error: incomplete $framework_name in $archive" >&2
    exit 1
}
printf '%s\n' "$archive_digest" > "$staging/$framework_name/$digest_file_name"
rm -rf "$framework"
mv "$staging/$framework_name" "$framework"
