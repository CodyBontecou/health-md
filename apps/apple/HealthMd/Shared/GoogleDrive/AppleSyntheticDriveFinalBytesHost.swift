#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON
import Foundation

nonisolated enum AppleSyntheticDriveFinalBytesHost {
    enum Decision: Equatable, Sendable {
        case merged(Data)
        case remoteConflict
        case scopedPolicyFailed
    }

    struct ScopedPolicy: Sendable {
        let profile: String
        /// Native scoped-note output. A missing value represents a native policy failure.
        let result: String?
    }

    struct Observation: Sendable {
        let decision: Decision
        /// Exact UTF-8 of the planner's scoped callback input, including empty text.
        let scopedBaseline: Data?
    }

    enum Failure: Error, Sendable {
        case unavailable
        case invalidDecision
    }

    private static let maximumMessageBytes = 4 * 1024 * 1024

    static func plan(
        intent: GoogleDriveArtifactWriteIntent, baseline: Data?, fragment: Data, policy: ScopedPolicy? = nil
    ) async throws -> Observation {
        try Task.checkCancellation()
        let baselineCount = baseline?.count ?? 0
        guard baselineCount <= maximumMessageBytes, fragment.count <= maximumMessageBytes - baselineCount,
              (policy?.result?.utf8.prefix(maximumMessageBytes + 1).count ?? 0)
                <= maximumMessageBytes - baselineCount - fragment.count else {
            throw Failure.unavailable
        }
        let prior: Any = baseline.map(encodeBytes) as Any? ?? NSNull()
        let scoped: Any = policy.map { [$0.profile, $0.result as Any? ?? NSNull()] as [Any] } as Any? ?? NSNull()
        let encoded = try JSONSerialization.data(withJSONObject: [intent.rawValue, prior, encodeBytes(fragment), scoped])
        guard encoded.count <= maximumMessageBytes, let request = String(data: encoded, encoding: .utf8),
              let host = HMDTypeScriptRegistryHost.syntheticAppleDriveFinalBytesHost() else {
            throw Failure.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        let bytes = try await operation.execute(request)
        guard bytes.count <= maximumMessageBytes, let frame = try? JSONDecoder().decode([String?].self, from: bytes),
              frame.count == 3 else { throw Failure.invalidDecision }
        let observation = frame[2].map { Data($0.utf8) }
        if let observation {
            guard intent == .dailyNoteMerge, policy != nil,
                  let priorText = String(data: baseline ?? Data(), encoding: .utf8),
                  observation.elementsEqual(priorText.utf8) else { throw Failure.invalidDecision }
        }
        switch frame[0] {
        case "merged":
            guard let encoded = frame[1], let content = decodeBytes(encoded),
                  observation == nil || policy?.result != nil else { throw Failure.invalidDecision }
            return Observation(decision: .merged(content), scopedBaseline: observation)
        case "remote_conflict" where frame[1] == nil && (observation == nil || policy?.result != nil):
            return Observation(decision: .remoteConflict, scopedBaseline: observation)
        case "scope_failed" where frame[1] == nil && observation != nil && policy?.result == nil:
            return Observation(decision: .scopedPolicyFailed, scopedBaseline: observation)
        default:
            throw Failure.invalidDecision
        }
    }

    private static func encodeBytes(_ bytes: Data) -> String {
        bytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func decodeBytes(_ encoded: String) -> Data? {
        let standard = encoded.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - standard.utf8.count % 4) % 4)
        guard let bytes = Data(base64Encoded: standard + padding), encodeBytes(bytes) == encoded else { return nil }
        return bytes
    }
}
#endif
