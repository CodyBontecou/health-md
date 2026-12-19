// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HealthMdWatchSync",
    platforms: [
        .iOS(.v17),
        .watchOS(.v10),
        .macOS(.v14)
    ],
    products: [
        .library(name: "HealthMdWatchSync", targets: ["HealthMdWatchSync"])
    ],
    targets: [
        .target(name: "HealthMdWatchSync"),
        .testTarget(
            name: "HealthMdWatchSyncTests",
            dependencies: ["HealthMdWatchSync"],
            resources: [.copy("Fixtures/watch-api-export-v1.json")]
        )
    ]
)
