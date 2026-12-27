// swift-tools-version: 6.2
import PackageDescription

let iconSet = Context.environment["NATIVE_EDITOR_TOOLBAR_ICONS"] ?? "full"
let iconRoots = ["full": "assets", "default": "default-icons", "custom": "custom-icons"]
guard let iconRoot = iconRoots[iconSet] else {
    fatalError("Unknown NATIVE_EDITOR_TOOLBAR_ICONS=\(iconSet)")
}

// Expo links scoped packages under expo/direct/@scope/name.
let expo: Target.Dependency = .product(name: "ExpoModulesCoreHeaders", package: "ExpoModulesCoreHeaders")
let package = Package(
    name: "react-native-rich-text-editor",
    platforms: [.iOS("16.4")],
    products: [
        .library(name: "ReactNativeProseEditor", targets: ["ReactNativeProseEditor", "NativeEditorFabric"])
    ],
    dependencies: [
        .package(path: "../../ExpoModulesCoreHeaders"),
        .package(path: "ios/SwiftPM/SVGgh")
    ],
    targets: [
        .binaryTarget(name: "EditorCore", path: "ios/EditorCore.xcframework"),
        .systemLibrary(name: "editor_coreFFI", path: "ios/editor_coreFFI"),
        .target(
            name: "NativeEditorSVG",
            dependencies: [.product(name: "SVGgh", package: "SVGgh")],
            path: "ios",
            sources: ["Viewer/NativeSVGImageDecoder.mm", "Viewer/NativeSVGPreflight.mm"],
            publicHeadersPath: "SwiftPM/include"
        ),
        .target(
            name: "ReactNativeProseEditor",
            dependencies: [expo, "EditorCore", "editor_coreFFI", "NativeEditorSVG"],
            path: "ios",
            exclude: [
                "Tests", "Fabric", "Viewer/Fabric", "SwiftPM", "editor_coreFFI", "EditorCore.xcframework",
                "Viewer/NativeSVGImageDecoder.mm", "Viewer/NativeSVGPreflight.mm"
            ],
            resources: ["ttf", "json"].map { .copy("../android/src/main/\(iconRoot)/editor-icons/MaterialDesignIcons.\($0)") }
        ),
        .target(
            name: "NativeEditorFabric",
            dependencies: [expo, "ReactNativeProseEditor"],
            path: ".",
            sources: ["ios/Fabric", "ios/Viewer/Fabric", "common/cpp"],
            publicHeadersPath: "ios/Fabric",
            cxxSettings: [
                .headerSearchPath("common/cpp"),
                // Xcode puts the Swift compatibility header here. Fabric requires textual imports.
                .unsafeFlags(["-I${OBJROOT}/GeneratedModuleMaps-${PLATFORM_NAME}"]),
                .define("DEBUG", .when(configuration: .debug)),
                .define("NDEBUG", .when(configuration: .release)),
                .define("RN_ALLOW_FRAMEWORKS")
            ]
        )
    ],
    swiftLanguageModes: [.v5],
    cxxLanguageStandard: .cxx20
)
