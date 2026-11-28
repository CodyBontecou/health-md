#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
import Foundation

nonisolated enum AppleSyntheticFileBackedAppendHost {
    enum Decision: Equatable, Sendable {
        case create(bytes: UInt64)
        case keep(bytes: UInt64)
        case append(bytes: UInt64)
    }

    enum Failure: Error, Sendable {
        case unavailable
        case invalidDecision
    }

    typealias Read = @Sendable (UInt64, Int) throws -> Data

    static func plan(
        destinationBytes: UInt64?, sourceBytes: UInt64, readDestination: @escaping Read, readSource: @escaping Read
    ) async throws -> Decision {
        try Task.checkCancellation()
        guard let host = HMDTypeScriptRegistryHost.syntheticAppleFileBackedAppendHost() else {
            throw Failure.unavailable
        }
        let request: [Any] = [destinationBytes.map { String($0) } as Any? ?? NSNull(), String(sourceBytes)]
        let frame = String(decoding: try JSONSerialization.data(withJSONObject: request), as: UTF8.self)
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        let bytes = try await operation.execute(frame) { destination, start, length in
            let size = destination ? destinationBytes : sourceBytes
            guard let size, start <= size, (1...128 * 1024).contains(length), UInt64(length) <= size - start,
                  let data = try? (destination ? readDestination : readSource)(start, length),
                  data.count == length else { return nil }
            return data
        }
        guard let response = try? JSONDecoder().decode([String].self, from: bytes), response.count == 2,
              let output = UInt64(response[1]), String(output) == response[1] else {
            throw Failure.invalidDecision
        }
        switch (response[0], destinationBytes) {
        case ("create", nil) where output == sourceBytes:
            return .create(bytes: output)
        case ("keep", let size?) where output == size && (size == sourceBytes || (size >= sourceBytes && size - sourceBytes >= 2)):
            return .keep(bytes: output)
        case ("append", let size?) where output >= size && output - size >= 2 && output - size - 2 == sourceBytes:
            return .append(bytes: output)
        default:
            throw Failure.invalidDecision
        }
    }
}
#endif
