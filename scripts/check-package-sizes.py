"""Compare the shipped npm files and individual native inputs to separate budgets."""

import json
from pathlib import Path
import sys
import tarfile

KIB = 1024
CORE = "@apollohg/react-native-rich-text-editor"
HIGHLIGHTING = CORE + "-code-highlighting"
ANDROID_ABIS = ("arm64-v8a", "armeabi-v7a", "x86", "x86_64")
BUDGETS_KIB = {
    CORE: {
        "npm packed": 20_000,
        "npm unpacked": 29_000,
        "Android arm64-v8a": 8_200,
        "Android armeabi-v7a": 6_000,
        "Android x86": 10_000,
        "Android x86_64": 10_000,
        "iOS arm64": 11_000,
        "Full toolbar": 1_500,
        "Default toolbar": 5,
    },
    HIGHLIGHTING: {
        "npm packed": 10_240,
        "npm unpacked": 11_500,
        "Android arm64-v8a": 3_150,
        "Android armeabi-v7a": 2_450,
        "Android x86": 3_350,
        "Android x86_64": 3_450,
        "iOS arm64": 6_400,
    },
}


def measure(tarball, expanded):
    with tarfile.open(tarball, "r:gz") as archive:
        files = {entry.name: entry.size for entry in archive if entry.isfile()}
        package = json.load(archive.extractfile("package/package.json"))["name"]
    sizes = {"npm packed": tarball.stat().st_size, "npm unpacked": sum(files.values())}
    if package == CORE:
        for label, folder in (("Full toolbar", "assets"), ("Default toolbar", "default-icons")):
            prefix = f"package/android/src/main/{folder}/editor-icons/MaterialDesignIcons"
            sizes[label] = sum(files[f"{prefix}.{suffix}"] for suffix in ("json", "ttf"))
        library, framework = "libeditor_core", "EditorCore"
    elif package == HIGHLIGHTING:
        library, framework = "libnative_editor_highlighting", "NativeEditorHighlighting"
    else:
        raise ValueError(f"Unrecognized package {package}")

    for abi in ANDROID_ABIS:
        binary = expanded / "rust" / "android" / abi / f"{library}.so"
        sizes[f"Android {abi}"] = binary.stat().st_size
    device = expanded / "ios" / f"{framework}.xcframework" / "ios-arm64" / f"{library}.a"
    sizes["iOS arm64"] = device.stat().st_size
    return package, sizes


if __name__ == "__main__":
    name, measurements = measure(Path(sys.argv[1]), Path(sys.argv[2]))
    print(f"{name} (bytes)")
    failures = []
    for component, kib in BUDGETS_KIB[name].items():
        size = measurements[component]
        limit = kib * KIB
        print(f"{component:<24} {size:>12,}   limit {limit:>12,}")
        if not 0 < size <= limit:
            failures.append(component)
    if failures:
        sys.exit("Size checks failed for " + ", ".join(failures))
