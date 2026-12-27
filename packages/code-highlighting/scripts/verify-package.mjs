import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const maxNativeBytes = 10 * 1024 * 1024;
const nativeArchives = [
    'rust/ios/NativeEditorHighlighting.xcframework.tar.xz',
    ...['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'].map(
        (abi) => `rust/android/${abi}/libnative_editor_highlighting.so.xz`
    ),
];
const required = [
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'RUST-STANDARD-LIBRARY-NOTICES.html',
    'dist/index.js', 'dist/index.d.ts',
    'NativeEditorCodeHighlighting.podspec', 'Package.swift', 'swiftpm.plugin.js', 'react-native.config.js',
    'ios/Generated_highlighting.swift', 'ios/native_editor_highlightingFFI/native_editor_highlightingFFI.h',
    'ios/native_editor_highlightingFFI/module.modulemap',
    'android/build.gradle', 'android/consumer-rules.pro', 'android/src/main/AndroidManifest.xml',
    'android/src/main/java/uniffi/native_editor_highlighting/native_editor_highlighting.kt',
    ...nativeArchives,
];
const missing = required.filter((path) => {
    const file = statSync(`${root}/${path}`, { throwIfNoEntry: false });
    return !file?.isFile() || !file.size;
});
if (missing.length) throw new Error(`Build the package before packing. Missing: ${missing.join(', ')}`);
const nativeBytes = nativeArchives.reduce((sum, path) => sum + statSync(`${root}/${path}`).size, 0);
if (nativeBytes > maxNativeBytes) {
    throw new Error(`Highlighting native payload exceeds ${maxNativeBytes} bytes (found ${nativeBytes}).`);
}
