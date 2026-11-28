// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HealthMdJavaScriptHost",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "HealthMdJavaScriptHost", targets: ["HealthMdJavaScriptHost"])
    ],
    targets: [
        .target(name: "HealthMdJavaScriptHost", resources: [
            .copy("Resources/registry-host.js"),
            .copy("Resources/apple-v7-maintained-steps-json-plan-host.js"),
            .copy("Resources/apple-v7-maintained-steps-json-range-plan-host.js"),
            .copy("Resources/apple-v8-steps-json-plan-host.js"),
            .copy("Resources/apple-v8-steps-json-markdown-plan-host.js"),
            .copy("Resources/apple-v8-saved-bases-overwrite-plan-host.js"),
            .copy("Resources/apple-v8-native-csv-overwrite-plan-host.js"),
            .copy("Resources/apple-v8-saved-all-four-overwrite-plan-host.js"),
            .copy("Resources/apple-v8-saved-all-four-utc-date-overwrite-host.js"),
            .copy("Resources/apple-v11-sleep-range-session-callable-host.js"),
            .copy("Resources/apple-v11-sleep-range-combined-plan-host.js"),
            .copy("Resources/apple-v11-daily-json-plan-host.js"),
            .copy("Resources/apple-v11-mixed-plan-host.js"),
            .copy("Resources/apple-file-backed-append-swift-host.js"),
            .copy("Resources/apple-inline-append-host.js"),
            .copy("Resources/apple-markdown-update-host.js"),
            .copy("Resources/apple-drive-final-bytes-swift-host.js"),
            .copy("Resources/apple-scoped-note-patch-host.js"),
            .copy("Resources/apple-scoped-note-merge-host.js"),
            .copy("Resources/apple-v11-f-full-json-shadow-host.js"),
            .copy("Resources/apple-v11-workout-range-semantics-host.js"),
        ]),
        .testTarget(
            name: "HealthMdJavaScriptHostTests",
            dependencies: ["HealthMdJavaScriptHost"],
            resources: [.copy("Fixtures")]
        )
    ]
)
