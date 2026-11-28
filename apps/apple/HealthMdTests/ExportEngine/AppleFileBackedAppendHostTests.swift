#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
import Foundation
import XCTest
import os
@testable import HealthMd

private nonisolated final class AppleAppendReadSnapshot: @unchecked Sendable {
    private let handles: OSAllocatedUnfairLock<(destination: FileHandle?, source: FileHandle)>

    init(destination: URL?, source: URL) throws {
        let incoming = try FileHandle(forReadingFrom: source)
        do {
            let existing = try destination.map { try FileHandle(forReadingFrom: $0) }
            handles = OSAllocatedUnfairLock(initialState: (existing, incoming))
        } catch {
            try? incoming.close()
            throw error
        }
    }

    deinit {
        handles.withLock {
            try? $0.destination?.close()
            try? $0.source.close()
        }
    }

    func read(destination: Bool, offset: UInt64, length: Int) throws -> Data {
        try handles.withLock {
            guard let reader = destination ? $0.destination : $0.source else {
                throw CocoaError(.fileReadNoSuchFile)
            }
            try reader.seek(toOffset: offset)
            return try reader.read(upToCount: length) ?? Data()
        }
    }
}

@MainActor
final class AppleFileBackedAppendHostTests: XCTestCase {
    func testSyntheticAppleFileBackedAppendHermesRoundTrips() async throws {
        typealias Host = AppleSyntheticFileBackedAppendHost
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: folder) }
        let destination = folder.appendingPathComponent("destination")
        let source = folder.appendingPathComponent("source")
        let payload = Data([0xff, 0x00, 0xfe])
        let larger = Data(repeating: 0xa5, count: 128 * 1024 + 1)
        for (existing, incoming, action) in [
            (nil, payload, Host.Decision.create(bytes: 3)),
            (Data(), payload, .append(bytes: 5)),
            (payload, payload, .keep(bytes: 3)),
            (Data([1, 2, 10, 10]) + larger, larger, .keep(bytes: UInt64(larger.count + 4))),
            (Data([1, 2, 10, 11]) + larger, larger, .append(bytes: UInt64(2 * larger.count + 6))),
        ] as [(Data?, Data, Host.Decision)] {
            if let existing { try existing.write(to: destination) }
            try incoming.write(to: source)
            let snapshot = try AppleAppendReadSnapshot(destination: existing == nil ? nil : destination, source: source)
            let result = try await Host.plan(
                destinationBytes: existing.map { UInt64($0.count) }, sourceBytes: UInt64(incoming.count),
                readDestination: { try snapshot.read(destination: true, offset: $0, length: $1) },
                readSource: { try snapshot.read(destination: false, offset: $0, length: $1) }
            )
            XCTAssertEqual(result, action)
        }

        let offsets = OSAllocatedUnfairLock(initialState: [UInt64]())
        let maximum = UInt64.max
        let result = try await Host.plan(destinationBytes: maximum, sourceBytes: 1, readDestination: { offset, length in
            offsets.withLock { $0.append(offset) }
            return length == 2 ? Data([10, 10]) : Data([0xff])
        }, readSource: { _, _ in Data([0xff]) })
        XCTAssertEqual(result, .keep(bytes: maximum))
        XCTAssertEqual(offsets.withLock { $0 }, [maximum - 3, maximum - 1])

        do {
            _ = try await Host.plan(destinationBytes: 4, sourceBytes: 4, readDestination: { _, _ in Data() },
                                    readSource: { _, _ in Data(repeating: 0, count: 4) })
            XCTFail("Expected a short read to withhold the plan")
        } catch {
            XCTAssertEqual((error as NSError).domain, HMDRegistryHostErrorDomain)
        }
    }
}
#endif
