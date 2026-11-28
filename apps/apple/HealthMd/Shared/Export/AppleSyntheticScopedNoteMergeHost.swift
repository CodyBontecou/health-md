#if DEBUG && os(iOS) && targetEnvironment(simulator) && (HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON)
import Foundation

nonisolated enum AppleSyntheticScopedNoteMergeHost {
    enum Failure: Error, Sendable {
        case unavailable
        case invalidResponse
    }

    private struct Input: Encodable {
        let profile: String
        let existing: String
        let patch: String
        let injectSections: Bool
    }

    private static let maximumTextBytes = 8 * 1024 * 1024
    private static let maximumRequestBytes = 16 * 1024 * 1024

    static func merge(profile: String, existing: String, patch: String, injectSections: Bool) async throws -> String {
        try Task.checkCancellation()
        guard existing.utf8.prefix(maximumTextBytes + 1).count <= maximumTextBytes,
              patch.utf8.prefix(maximumTextBytes + 1).count <= maximumTextBytes else { throw Failure.unavailable }
        let data = try JSONEncoder().encode(Input(
            profile: profile, existing: existing, patch: patch, injectSections: injectSections
        ))
        guard data.count <= maximumRequestBytes, let request = String(data: data, encoding: .utf8),
              let host = HMDTypeScriptRegistryHost.syntheticAppleScopedNoteMergeHost() else {
            throw Failure.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        let answer = try await operation.execute(request)
        guard answer.count <= maximumTextBytes, let merged = String(data: answer, encoding: .utf8) else {
            throw Failure.invalidResponse
        }
        return merged
    }
}
#endif
