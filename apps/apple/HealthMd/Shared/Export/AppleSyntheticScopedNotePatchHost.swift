#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
import Foundation

nonisolated enum AppleSyntheticScopedNotePatchHost {
    enum Failure: Error, Sendable {
        case unavailable
        case invalidResponse
    }

    private static let maximumRequestBytes = 16 * 1024 * 1024
    private static let maximumResponseBytes = 8 * 1024 * 1024

    static func prepare(_ input: DailyNoteInjector.ScopedPatchComparison.Input) async throws -> String {
        try Task.checkCancellation()
        var remaining = maximumRequestBytes
        func count(_ text: String) throws {
            let size = text.utf8.prefix(remaining + 1).count
            guard size <= remaining else { throw Failure.unavailable }
            remaining -= size
        }
        try count(input.recordJson)
        try count(input.markdownBody)
        for key in input.selectedProperties { try count(key) }
        for property in input.properties {
            try count(property.key)
            try count(property.text)
        }
        let encoded = try JSONEncoder().encode(input)
        guard encoded.count <= maximumRequestBytes,
              let request = String(data: encoded, encoding: .utf8),
              let host = HMDTypeScriptRegistryHost.syntheticAppleScopedNotePatchHost() else {
            throw Failure.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        let answer = try await operation.execute(request)
        guard answer.count <= maximumResponseBytes, let patch = String(data: answer, encoding: .utf8) else {
            throw Failure.invalidResponse
        }
        return patch
    }
}
#endif
