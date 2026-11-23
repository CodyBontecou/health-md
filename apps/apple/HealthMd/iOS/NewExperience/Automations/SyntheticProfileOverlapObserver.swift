#if os(iOS) && HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_OBSERVER && targetEnvironment(simulator)
import Foundation
import OSLog

@MainActor
enum SyntheticProfileOverlapObserver {
    private static let enabled = TestMode.isUITesting
        && ProcessInfo.processInfo.environment["HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_SHADOW"] == "YES"
        && Bundle.main.url(forResource: "healthmd-profile-overlap.ios", withExtension: "js") != nil
    private static let log = Logger(subsystem: "com.healthmd", category: "ProfileOverlapShadow")
    private static let draftLog = Logger(subsystem: "com.healthmd", category: "ProfileOverlapDraftShadow")
    private struct Observation: Equatable {
        let request: String
        let expected: String
        let draftGeneration: UUID?
    }

    private static var isComparing = false
    private static var pending: [Bool: Observation] = [:]
    private static var lastDraft: Observation?
    private static var activeDraftSession: UUID?
    private static var draftGeneration: UUID?

    static func endDraft(session: UUID) {
        guard activeDraftSession == session else { return }
        activeDraftSession = nil
        draftGeneration = nil
        lastDraft = nil
        pending.removeValue(forKey: true)
    }

    static func observe(
        profileID: UUID,
        identities: [ExportProfileOverlapDetector.ProfilePathIdentity],
        draftSession: UUID? = nil
    ) {
        guard enabled else { return }
        if let draftSession, activeDraftSession != draftSession {
            activeDraftSession = draftSession
            draftGeneration = UUID()
            lastDraft = nil
            pending.removeValue(forKey: true)
        }
        let isDraft = draftSession != nil
        guard identities.count <= 16, identities.contains(where: { $0.profileID == profileID }) else {
            if isDraft {
                lastDraft = nil
                pending.removeValue(forKey: true)
            }
            return
        }
        let rows = ExportProfileOverlapDetector.comparisonRows(for: profileID, among: identities)
        let payload: [[String: Any]] = rows.map { row in
            [
                "profileKey": row.profileKey,
                "destinationKey": (row.destinationKey as Any?) ?? NSNull(),
                "formats": row.formats.map { ["formatKey": $0.formatKey, "pathKeys": $0.pathKeys] }
            ]
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: payload, options: .sortedKeys),
              bytes.count <= 1024 else {
            if isDraft {
                lastDraft = nil
                pending.removeValue(forKey: true)
            }
            return
        }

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
        let observation = Observation(
            request: String(decoding: bytes, as: UTF8.self),
            expected: "[" + indices.map(String.init).joined(separator: ",") + "]",
            draftGeneration: isDraft ? draftGeneration : nil
        )
        if isDraft {
            guard observation != lastDraft else { return }
            lastDraft = observation
        }
        pending[isDraft] = observation
        if !isComparing { compareNext() }
    }

    private static func compareNext() {
        guard let observation = pending.removeValue(forKey: true)
            ?? pending.removeValue(forKey: false) else { return }
        isComparing = true
        HMDTypeScriptRegistryHost.compareSyntheticProfileOverlap(observation.request, expected: observation.expected) { status in
            Task { @MainActor in
                isComparing = false
                if observation.draftGeneration == nil || observation.draftGeneration == draftGeneration {
                    let logger = observation.draftGeneration == nil ? log : draftLog
                    logger.debug("\(status, privacy: .public)")
                }
                compareNext()
            }
        }
    }
}
#endif
