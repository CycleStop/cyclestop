// swift-tools-version: 6.0
import Foundation
import PackageDescription

let packageRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path
let macosLibsPath = "\(packageRoot)/Libs/macos"
let iosLibsPath = "\(packageRoot)/Libs/ios"

let cltFrameworksPath = "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"
let cltUsrLibPath = "/Library/Developer/CommandLineTools/Library/Developer/usr/lib"
let developerDir = ProcessInfo.processInfo.environment["DEVELOPER_DIR"] ?? ""
let hasFullXcode = FileManager.default.fileExists(atPath: "/Applications/Xcode.app/Contents/Developer")
let useCltTestingFramework =
    (!hasFullXcode || developerDir.hasPrefix("/Library/Developer/CommandLineTools"))
    && FileManager.default.fileExists(atPath: "\(cltFrameworksPath)/Testing.framework")

let testSwiftSettings: [SwiftSetting] = useCltTestingFramework
    ? [.unsafeFlags(["-F", cltFrameworksPath])]
    : []

let testLinkerSettings: [LinkerSetting] = useCltTestingFramework
    ? [.unsafeFlags([
        "-F", cltFrameworksPath,
        "-Xlinker", "-rpath", "-Xlinker", cltFrameworksPath,
        "-Xlinker", "-rpath", "-Xlinker", cltUsrLibPath,
    ])]
    : []

let package = Package(
    name: "rigsim-apple",
    platforms: [
        .macOS(.v13),
        .iOS(.v16),
    ],
    products: [
        .library(
            name: "RigSimCoreSwift",
            targets: ["RigSimCoreSwift"]
        ),
        .library(
            name: "RigSimAppleHost",
            targets: ["RigSimAppleHost"]
        ),
        .library(
            name: "RigSimSharedUI",
            targets: ["RigSimSharedUI"]
        ),
        .executable(
            name: "rigsim-macos-cli",
            targets: ["RigSimMacCli"]
        ),
        .executable(
            name: "rigsim-macos-app",
            targets: ["RigSimMacApp"]
        ),
    ],
    targets: [
        .target(
            name: "RigSimCoreFFI",
            path: "Sources/RigSimCoreFFI",
            publicHeadersPath: "include"
        ),
        .target(
            name: "RigSimCoreSwift",
            dependencies: ["RigSimCoreFFI"],
            path: "Sources/RigSimCoreSwift",
            swiftSettings: [
                .swiftLanguageMode(.v5),
            ],
            linkerSettings: [
                .unsafeFlags(["-L", macosLibsPath], .when(platforms: [.macOS])),
                .unsafeFlags(["-L", iosLibsPath], .when(platforms: [.iOS])),
                .linkedLibrary("rigsim_core"),
            ]
        ),
        .target(
            name: "RigSimAppleHost",
            dependencies: ["RigSimCoreSwift"],
            path: "Sources/RigSimAppleHost",
            linkerSettings: [
                .linkedFramework("CoreBluetooth"),
            ]
        ),
        .target(
            name: "RigSimSharedUI",
            dependencies: ["RigSimAppleHost", "RigSimCoreSwift"],
            path: "Sources/RigSimSharedUI"
        ),
        .executableTarget(
            name: "RigSimMacCli",
            dependencies: ["RigSimAppleHost", "RigSimCoreSwift"],
            path: "Sources/RigSimMacCli"
        ),
        .executableTarget(
            name: "RigSimMacApp",
            dependencies: ["RigSimSharedUI", "RigSimAppleHost", "RigSimCoreSwift"],
            path: "Sources/RigSimMacApp"
        ),
        .testTarget(
            name: "RigSimAppleHostTests",
            dependencies: ["RigSimAppleHost", "RigSimCoreSwift"],
            path: "Tests/RigSimAppleHostTests",
            swiftSettings: testSwiftSettings,
            linkerSettings: testLinkerSettings
        ),
    ]
)
