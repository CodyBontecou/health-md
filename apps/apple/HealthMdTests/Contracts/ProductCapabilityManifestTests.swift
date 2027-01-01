import Foundation
import XCTest

/// Keeps Apple product capability decisions aligned with the language-neutral
/// Apple/Android parity inventory. The inventory is product governance rather
/// than a runtime resource and must never contain health data.
final class ProductCapabilityManifestTests: XCTestCase {
    func testAppleAccountsForEveryProductCapability() throws {
        let inventory = try Self.loadInventory()

        XCTAssertEqual(inventory.schema, "healthmd.product_capabilities")
        XCTAssertEqual(inventory.schemaVersion, 1)
        XCTAssertEqual(
            Set(inventory.outputProfiles.map(\.id)),
            ["apple-v8", "apple-v13", "android-frozen-v4", "android-analytical-v5", "apple-v12", "android-analytical-v7"]
        )

        let states = Dictionary(uniqueKeysWithValues: inventory.capabilities.map {
            ($0.id, $0.platforms.apple.state)
        })
        XCTAssertEqual(states.count, inventory.capabilities.count, "Capability IDs must be unique")

        XCTAssertEqual(
            Self.ids(with: .available, in: states),
            Self.sharedCapabilities.union(Self.appleCapabilities)
        )
        XCTAssertEqual(
            Self.ids(with: .unavailable, in: states),
            Self.androidCapabilities.union(["source.private-platform-database", "apple.ads-purchase-attribution", "account.clinic-background-refresh"])
        )
        XCTAssertEqual(
            Self.ids(with: .planned, in: states),
            [
                "account.clinic-sync-requests",
                "account.clinic-invitation-links", "account.clinic-signed-policy", "account.clinic-daily-connection",
                "account.clinic-data-requests",
                "export.scheduled-receiver-coverage",
                "core.shared-rust-profile-engine",
                "setup.share-portable-configuration", "destination.google-drive",
                "automation.watch-direct-api-sync",
            ]
        )
        XCTAssertEqual(Set(states.keys), Self.allCapabilities)
        XCTAssertEqual(
            inventory.capabilities.first { $0.id == "automation.cancel-active-export" }?.classification,
            "shared"
        )
        XCTAssertEqual(
            inventory.capabilities.first { $0.id == "direct.cli_agent_push_wake" }?.classification,
            "planned"
        )

        XCTAssertEqual(
            inventory.capabilities.first { $0.id == "account.myself_lifetime_claim" }?.classification,
            "shared"
        )

        let sleepAttributionCapability = inventory.capabilities.first { $0.id == "settings.sleep-attribution" }
        XCTAssertEqual(sleepAttributionCapability?.classification, "shared")
        XCTAssertEqual(sleepAttributionCapability?.profiles, [])
        XCTAssertEqual(
            inventory.capabilities.first { $0.id == "direct.full_public_authorized_corpus" }?.classification,
            "shared"
        )

        for capability in inventory.capabilities {
            let availability = capability.platforms.apple
            if availability.state == .unavailable {
                XCTAssertFalse(
                    availability.reason?.isEmpty ?? true,
                    "Unavailable Apple capability \(capability.id) must include a reason"
                )
            }
            if availability.state == .planned {
                XCTAssertFalse(
                    availability.target?.isEmpty ?? true,
                    "Planned Apple capability \(capability.id) must include a target"
                )
            }
        }
    }

    private static func ids(
        with state: CapabilityInventory.Availability.State,
        in states: [String: CapabilityInventory.Availability.State]
    ) -> Set<String> {
        Set(states.compactMap { $0.value == state ? $0.key : nil })
    }

    private static func loadInventory() throws -> CapabilityInventory {
        let data = try Data(contentsOf: try manifestURL())
        return try JSONDecoder().decode(CapabilityInventory.self, from: data)
    }

    private static func manifestURL() throws -> URL {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while directory.path != "/" {
            let candidate = directory.appendingPathComponent("packages/contracts/product-capabilities.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return candidate
            }
            directory.deleteLastPathComponent()
        }
        throw ManifestError.notFound
    }

    // Capability ids expected to be `shared` in the manifest. This is a `Set<String>`,
    // so list each capability id only once; repeated entries add nothing.
    private static let sharedCapabilities: Set<String> = [
        "analytics.app-milestones",
        "support.native-review-introduction",
        "support.local-reporting-fallback",
        "account.clinic-sponsored-access",
        "export.coverage-calendar",
        "account.myself_lifetime_claim",
        "purchase.free-export-journey",
        "export.daily-files",
        "export.iso-week-paths",
        "export.sleep-summary",
        "export.activity-basics",
        "export.cardiorespiratory-summary",
        "export.vitals-and-body",
        "export.nutrient-totals",
        "export.mindfulness-sessions",
        "export.selected-time-series-detail",
        "export.filename-prefix",
        "export.data-dictionary",
        "export.scheduled-incremental-days",
        "export.range-summary-file",
        "export.zip-archive",
        "export.per-group-detail-selection",
        "export.compatibility-detail-expansion",
        "export.completed-workouts",
        "export.mobility-and-performance",
        "export.profiles",
        "export.agent-data-gateway",
        "export.scheduled-today-refresh",
        "core.shared-rust-metric-registry",
        "automation.cancel-active-export",
        "automation.discard-pending-recovery",
        "automation.composer-field-checks",
        "direct.full_public_authorized_corpus",
        "direct-cli.shared-qr-pairing",
        "direct.cli_agent_wake",
        "diagnostics.local_bundle",
        "settings.sleep-attribution",
    ]

    private static let appleCapabilities: Set<String> = [
        "purchase.family-sharing",
        "apple.lossless-healthkit-archive",
        "apple.medication-dose-events",
        "apple.state-of-mind",
        "apple.workout-effort-score",
        "apple.wrist-temperature",
        "apple.hearing-and-symptoms",
        "apple.typed-whoop-provider-section",
        "authorization.history-window-detection",
        "automation.api-recovery-authority",
        "automation.include-today",
        "automation.run-overlap-policy",
        "direct.cli_agent_push_wake",
        "export.range-summary",
        "export.custom-date-property-pattern",
        "viewer.obsidian-plugin-preview",
    ]

    private static let androidCapabilities: Set<String> = [
        "android.activity-intensity",
        "android.planned-workouts",
        "android.menstruation-periods",
        "android.personal-health-records",
        "android.nutrition-meals",
        "android.contextual-source-fields",
        "android.skin-temperature",
        "export.sleep-session-detail",
    ]

    private static var allCapabilities: Set<String> {
        sharedCapabilities
            .union(appleCapabilities)
            .union(androidCapabilities)
            .union(["source.private-platform-database", "apple.ads-purchase-attribution", "core.shared-rust-profile-engine", "setup.share-portable-configuration", "destination.google-drive", "account.clinic-sync-requests", "export.scheduled-receiver-coverage", "automation.watch-direct-api-sync", "account.clinic-invitation-links", "account.clinic-signed-policy", "account.clinic-daily-connection", "account.clinic-data-requests", "account.clinic-background-refresh"])
    }

    private enum ManifestError: Error {
        case notFound
    }
}

private struct CapabilityInventory: Decodable {
    let schema: String
    let schemaVersion: Int
    let outputProfiles: [OutputProfile]
    let capabilities: [Capability]

    enum CodingKeys: String, CodingKey {
        case schema
        case schemaVersion = "schema_version"
        case outputProfiles = "output_profiles"
        case capabilities
    }

    struct OutputProfile: Decodable {
        let id: String
    }

    struct Capability: Decodable {
        let id: String
        let classification: String
        let profiles: [String]
        let platforms: Platforms
    }

    struct Platforms: Decodable {
        let apple: Availability
    }

    struct Availability: Decodable {
        let state: State
        let reason: String?
        let target: String?

        enum State: String, Decodable {
            case available
            case unavailable
            case planned
        }
    }
}
