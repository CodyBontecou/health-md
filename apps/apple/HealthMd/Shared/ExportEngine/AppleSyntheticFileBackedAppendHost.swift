#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
import Foundation
import os

nonisolated enum AppleSyntheticFileBackedAppendHost {
    enum Decision: Equatable, Sendable {
        case create(bytes: UInt64)
        case keep(bytes: UInt64)
        case append(bytes: UInt64)

        var outputBytes: UInt64 {
            switch self {
            case .create(let bytes), .keep(let bytes), .append(let bytes): bytes
            }
        }
    }

    enum Failure: Error, Sendable {
        case unavailable
        case invalidDecision
    }

    typealias Read = @Sendable (UInt64, Int) throws -> Data

    /// Keeps the pre-write descriptor open across the synthetic writer's atomic replacement.
    final class OpenedFile: Sendable {
        private let handle: OSAllocatedUnfairLock<FileHandle>
        let bytes: UInt64

        init(_ url: URL) throws {
            let file = try FileHandle(forReadingFrom: url)
            do {
                bytes = try file.seekToEnd()
                handle = OSAllocatedUnfairLock(initialState: file)
            } catch {
                try? file.close()
                throw error
            }
        }

        deinit { handle.withLock { try? $0.close() } }

        func read(_ offset: UInt64, _ length: Int) throws -> Data {
            try handle.withLock {
                try $0.seek(toOffset: offset)
                return try $0.read(upToCount: length) ?? Data()
            }
        }
    }

    enum Snapshot: Sendable {
        case data(Data)
        case file(OpenedFile)

        var bytes: UInt64 {
            switch self {
            case .data(let data): UInt64(data.count)
            case .file(let file): file.bytes
            }
        }

        func read(_ offset: UInt64, _ length: Int) throws -> Data {
            switch self {
            case .data(let data):
                guard let start = Int(exactly: offset), start <= data.count,
                      length > 0, length <= data.count - start else { throw CocoaError(.fileReadCorruptFile) }
                return data.subdata(in: start..<(start + length))
            case .file(let file):
                return try file.read(offset, length)
            }
        }
    }

    struct Observation: Sendable {
        let destination: Snapshot?
        let source: Snapshot
        let native: Decision

        func plan() async throws -> Decision {
            try await AppleSyntheticFileBackedAppendHost.plan(
                destinationBytes: destination?.bytes, sourceBytes: source.bytes,
                readDestination: { offset, length in
                    guard let destination else { throw CocoaError(.fileReadNoSuchFile) }
                    return try destination.read(offset, length)
                },
                readSource: { try source.read($0, $1) }
            )
        }
    }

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
