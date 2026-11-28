#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT
import Foundation

nonisolated enum AppleSyntheticDestinationTextHost {
    enum Mode: Sendable {
        case inlineAppend
        case markdownUpdate(preservePreamble: Bool)
    }

    enum Decision: Sendable {
        case create(String)
        case keep(String)
        case append(String)
        case merged(String)
        case rejected

        func matches(_ other: Self) -> Bool {
            switch (self, other) {
            case (.create(let a), .create(let b)), (.keep(let a), .keep(let b)),
                 (.append(let a), .append(let b)), (.merged(let a), .merged(let b)):
                return a.utf8.elementsEqual(b.utf8)
            case (.rejected, .rejected):
                return true
            default:
                return false
            }
        }
    }

    struct Observation: Sendable {
        let mode: Mode
        let existing: String?
        let incoming: String
        let native: Decision
    }

    enum Failure: Error, Sendable {
        case unavailable
        case invalidDecision
    }

    private static let maximumMessageBytes = 4 * 1024 * 1024

    static func plan(mode: Mode, existing: String?, incoming: String) async throws -> Decision {
        try Task.checkCancellation()
        let incomingBytes = incoming.utf8.prefix(maximumMessageBytes + 1).count
        guard incomingBytes <= maximumMessageBytes,
              (existing?.utf8.prefix(maximumMessageBytes - incomingBytes + 1).count ?? 0)
                <= maximumMessageBytes - incomingBytes else {
            throw Failure.unavailable
        }
        let requestMode: String
        let preservePreamble: Bool
        switch mode {
        case .inlineAppend: (requestMode, preservePreamble) = ("inline_append", false)
        case .markdownUpdate(let preserve): (requestMode, preservePreamble) = ("markdown_update", preserve)
        }
        let destination: Any = existing as Any? ?? NSNull()
        let requestBytes = try JSONSerialization.data(withJSONObject: [requestMode, destination, incoming, preservePreamble])
        guard requestBytes.count <= maximumMessageBytes, let request = String(data: requestBytes, encoding: .utf8),
              let host = HMDTypeScriptRegistryHost.syntheticAppleDestinationTextHost() else {
            throw Failure.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        let bytes = try await operation.execute(request)
        guard bytes.count <= maximumMessageBytes,
              let response = try? JSONDecoder().decode([String].self, from: bytes) else {
            throw Failure.invalidDecision
        }
        return try decode(response, mode: mode, existing: existing, incoming: incoming)
    }

    private static func decode(_ response: [String], mode: Mode, existing: String?, incoming: String) throws -> Decision {
        if case .markdownUpdate = mode, existing != nil, response == ["rejected"] { return .rejected }
        guard response.count == 2 else { throw Failure.invalidDecision }
        let content = response[1]
        switch (mode, response[0], existing) {
        case (.inlineAppend, "create", nil) where content.utf8.elementsEqual(incoming.utf8):
            return .create(content)
        case (.inlineAppend, "keep", let prior?) where content.utf8.elementsEqual(prior.utf8):
            return .keep(content)
        case (.inlineAppend, "append", let prior?) where content.utf8.elementsEqual((prior + "\n\n" + incoming).utf8):
            return .append(content)
        case (.markdownUpdate, "merged", _) where existing != nil || content.utf8.elementsEqual(incoming.utf8):
            return .merged(content)
        default:
            throw Failure.invalidDecision
        }
    }
}
#endif
