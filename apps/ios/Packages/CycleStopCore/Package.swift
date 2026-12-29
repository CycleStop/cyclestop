// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CycleStopCore",
    platforms: [
        .macOS(.v14),
        .iOS(.v17)
    ],
    products: [
        .library(
            name: "CycleStopCore",
            targets: ["CycleStopCore"]
        )
    ],
    targets: [
        .target(
            name: "CycleStopCore",
            path: "Sources/CycleStopCore"
        ),
        .testTarget(
            name: "CycleStopCoreTests",
            dependencies: ["CycleStopCore"],
            path: "Tests/CycleStopCoreTests"
        )
    ]
)
