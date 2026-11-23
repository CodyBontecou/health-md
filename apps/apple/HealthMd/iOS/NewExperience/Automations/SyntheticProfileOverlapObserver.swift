#if os(iOS) && HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_OBSERVER && targetEnvironment(simulator)
import Foundation
import OSLog

@MainActor
enum SyntheticProfileOverlapObserver {
    private static let enabled = TestMode.isUITesting
        && ProcessInfo.processInfo.environment["HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_SHADOW"] == "YES"
        && Bundle.main.url(forResource: "healthmd-profile-overlap.ios", withExtension: "js") != nil
    private static let log = Logger(subsystem: "com.healthmd", category: "ProfileOverlapShadow")
    private static var isComparing = false

    static func observe(
        profileID: UUID,
        identities: [ExportProfileOverlapDetector.ProfilePathIdentity]
    ) {
        guard enabled, !isComparing, identities.count <= 16,
              identities.contains(where: { $0.profileID == profileID }) else { return }
        let rows = ExportProfileOverlapDetector.comparisonRows(for: profileID, among: identities)
        let payload: [[String: Any]] = rows.map { row in
            [
                "profileKey": row.profileKey,
                "destinationKey": (row.destinationKey as Any?) ?? NSNull(),
                "formats": row.formats.map { ["formatKey": $0.formatKey, "pathKeys": $0.pathKeys] }
            ]
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: payload),
              bytes.count <= 1024 else { return }

        // Use native membership even when multiple saved profiles share a display name.
        let labelled = identities.enumerated().map { index, identity in
            ExportProfileOverlapDetector.ProfilePathIdentity(
                profileID: identity.profileID,
                name: String(index),
                target: identity.target,
                settings: identity.settings,
                destinationRootKey: identity.destinationRootKey
            )
        }
        let indices = ExportProfileOverlapDetector.overlappingProfileNames(for: profileID, among: labelled)
            .compactMap(Int.init)
            .sorted()
        let expected = "[" + indices.map(String.init).joined(separator: ",") + "]"
        isComparing = true
        HMDTypeScriptRegistryHost.compareSyntheticProfileOverlap(
            String(decoding: bytes, as: UTF8.self),
            expected: expected
        ) { status in
            Task { @MainActor in
                isComparing = false
                log.debug("\(status, privacy: .public)")
            }
        }
    }
}
#endif
