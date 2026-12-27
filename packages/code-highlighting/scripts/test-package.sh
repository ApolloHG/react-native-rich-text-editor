#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
source "$repo_root/rust/llvm-tools.sh"
llvm_nm="$(llvm_tool llvm-nm)"
work="$(mktemp -d "${TMPDIR:-/tmp}/highlighting-consumer.XXXXXX")"
trap 'rm -rf "$work"' EXIT
peer="$work/node_modules/@apollohg/react-native-rich-text-editor"
addon="$peer-code-highlighting"
mkdir -p "$addon"
ln -s "$repo_root" "$peer"
tarball="$(cd "$(dirname "${1:?Pass the packed highlighting tarball}")" && pwd)/$(basename "$1")"
tar -xzf "$tarball" --strip-components=1 -C "$addon"

fail() {
    echo "ERROR: $*" >&2
    exit 1
}

raw="$(find "$addon" -type f \( -name '*.a' -o -name '*.so' \))"
[[ -z "$raw" ]] || fail "uncompressed libraries in npm tarball: $raw"
node "$addon/scripts/verify-package.mjs"
header="$addon/ios/native_editor_highlightingFFI/native_editor_highlightingFFI.h"
grep -Eo '(uniffi|ffi)_native_editor_highlighting_[a-z0-9_]+\(' "$header" | tr -d '(' | sort -u > "$work/required"
check_exports() {
    awk '{ print $NF }' "$work/symbols" | sed 's/^_//' | grep -E '^(uniffi|ffi)_native_editor_highlighting_' | sort > "$work/actual"
    diff -u "$work/required" "$work/actual" || fail "highlighting exports differ from the generated header for $1"
}

for abi in arm64-v8a armeabi-v7a x86 x86_64; do
    library=libnative_editor_highlighting.so
    mkdir -p "$work/rust/android/$abi"
    python3 "$repo_root/rust/xz-native-library.py" expand \
        "$addon/rust/android/$abi/$library.xz" "$work/rust/android/$abi/$library"
    "$llvm_nm" --dynamic --defined-only "$work/rust/android/$abi/$library" > "$work/symbols"
    check_exports "$abi"
done

cd "$addon"
framework=ios/NativeEditorHighlighting.xcframework
device="$framework/ios-arm64/libnative_editor_highlighting.a"
simulator="$framework/ios-arm64_x86_64-simulator/libnative_editor_highlighting.a"
run_plugin() {
    node -e 'require(require("./package.json").swiftpmConfig.autolinkingPlugin)()'
}
run_plugin
ln -s "$addon/ios" "$work/ios"
python3 "$repo_root/scripts/check-package-sizes.py" "$tarball" "$work"
for slice in "$device arm64" "$simulator arm64" "$simulator x86_64"; do
    nm -gUm -arch "${slice##* }" "${slice% *}" > "$work/symbols"
    check_exports "$slice"
    grep -Fq 'weak external _rust_eh_personality' "$work/symbols" \
        || fail "incompatible Rust personality for $slice"
done

touch "$framework/cache-probe"
run_plugin
[[ -f "$framework/cache-probe" ]] || fail 'warm expansion rewrote a complete XCFramework'
mv "$device" "$work/original.a"
run_plugin
cmp "$device" "$work/original.a" || fail 'expansion did not recover a missing device library'
archive=rust/ios/NativeEditorHighlighting.xcframework.tar.xz
dd if=/dev/zero bs=1048576 count=16 >> "$archive" 2>/dev/null
if node scripts/verify-package.mjs > "$work/budget.log" 2>&1; then
    fail 'oversized native payload passed prepack'
fi
grep -q 'native payload exceeds' "$work/budget.log" || fail 'missing payload diagnostic'
echo "Highlighting package contains four Android ABIs and three cacheable Apple slices."
