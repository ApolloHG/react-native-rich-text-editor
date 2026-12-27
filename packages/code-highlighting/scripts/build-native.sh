#!/usr/bin/env bash
set -euo pipefail
package_dir="$(cd "$(dirname "$0")/.." && pwd)"
crate_dir="$package_dir/rust"
target_dir="${CARGO_TARGET_DIR:-$crate_dir/target}"
mode="${1:-all}"
tools="$package_dir/../../rust"
source "$tools/toolchain.sh"
export CARGO="$RUST_TOOLCHAIN_CARGO"
library_name=native_editor_highlighting
framework_name=NativeEditorHighlighting
min_sdk_version=24
cd "$crate_dir"

if [[ "$mode" == all || "$mode" == bindings ]]; then
    "$CARGO" build --release --locked --target-dir "$target_dir"
    "$CARGO" run --release --locked --features cli --bin uniffi-bindgen --target-dir "$target_dir" -- \
        generate --library "$target_dir/release/libnative_editor_highlighting.dylib" \
        --language swift --no-format --out-dir "$target_dir/bindings/swift"
    "$CARGO" run --release --locked --features cli --bin uniffi-bindgen --target-dir "$target_dir" -- \
        generate --library "$target_dir/release/libnative_editor_highlighting.dylib" \
        --language kotlin --no-format --out-dir "$package_dir/android/src/main/java"
    mkdir -p "$package_dir/ios/native_editor_highlightingFFI"
    cp "$target_dir/bindings/swift/native_editor_highlighting.swift" "$package_dir/ios/Generated_highlighting.swift"
    cp "$target_dir/bindings/swift/native_editor_highlightingFFI.h" "$package_dir/ios/native_editor_highlightingFFI/"
    cp "$target_dir/bindings/swift/native_editor_highlightingFFI.modulemap" "$package_dir/ios/native_editor_highlightingFFI/module.modulemap"
fi

if [[ "$mode" == all || "$mode" == ios ]]; then
    export IPHONEOS_DEPLOYMENT_TARGET=16.4
    library="lib$library_name.a"
    output="$crate_dir/ios"
    for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
        "$CARGO" rustc --release --locked --target "$target" --target-dir "$target_dir" --crate-type staticlib
        mkdir -p "$output/$target"
        bash "$tools/strip-native-library.sh" ios \
            "$target_dir/$target/release/$library" "$target_dir/$target/stripped.a"
        bash "$tools/prelink-ios-library.sh" "$target" "$target_dir/$target/stripped.a" \
            "$output/$target/$library" "$library_name"
    done
    bash "$tools/package-ios-xcframework.sh" "$output" "$framework_name.xcframework" "$library"
    bash "$tools/expand-ios-xcframework.sh" "$package_dir" "$framework_name" "$library_name"
fi

if [[ "$mode" == all || "$mode" == android ]]; then
    library="lib$library_name.so"
    for pair in 'aarch64-linux-android arm64-v8a' 'armv7-linux-androideabi armeabi-v7a' 'i686-linux-android x86' 'x86_64-linux-android x86_64'; do
        target="${pair%% *}"
        abi="${pair#* }"
        "$CARGO" ndk --target "$target" --platform "$min_sdk_version" build --release --locked --target-dir "$target_dir"
        output="$crate_dir/android/$abi"
        mkdir -p "$output"
        bash "$tools/strip-native-library.sh" android "$target_dir/$target/release/$library" "$output/$library"
        python3 "$tools/xz-native-library.py" compress "$output/$library" "$output/$library.xz"
    done
fi
if [[ "$mode" != all && "$mode" != bindings && "$mode" != ios && "$mode" != android ]]; then
    echo 'Expected all, bindings, ios, or android.' >&2
    exit 2
fi
