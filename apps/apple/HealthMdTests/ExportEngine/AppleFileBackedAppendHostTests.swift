#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
import Foundation
import XCTest
import os
@testable import HealthMd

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
            let prior = existing == nil ? nil : try Host.OpenedFile(destination)
            let generated = try Host.OpenedFile(source)
            let result = try await Host.plan(
                destinationBytes: existing.map { UInt64($0.count) }, sourceBytes: UInt64(incoming.count),
                readDestination: { offset, length in
                    guard let prior else { throw CocoaError(.fileReadNoSuchFile) }
                    return try prior.read(offset, length)
                },
                readSource: { try generated.read($0, $1) }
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

    func testSyntheticAppleFileBackedAppendHermesComparesNativeWriters() async throws {
        let payload = Data([0xff, 0x00, 0xfe])
        let separator = Data([10, 10])
        let prior = Data([0x5a, 0x13])
        let larger = Data(repeating: 0x6a, count: 128 * 1024 + 1)
        let suffixed = prior + separator + larger
        for secure in [false, true] {
            let cases: [(Data?, Data, String, Data)] = [
                (nil, payload, "Exported to", payload),
                (Data(), payload, "Appended to", separator + payload),
                (payload, payload, "Already present in", payload),
                (prior, payload, "Appended to", prior + separator + payload),
                (suffixed, larger, "Already present in", suffixed),
                (prior, larger, "Appended to", suffixed),
            ]
            for (existing, incoming, action, bytes) in cases {
                let result = try await VaultManager.compareSyntheticFileBackedAppend(
                    existing: existing, incoming: incoming, secure: secure
                )
                XCTAssertEqual(result.comparison, .matched)
                XCTAssertEqual(result.action, action)
                XCTAssertEqual(result.output, bytes)
            }
            let mismatch = try await VaultManager.compareSyntheticFileBackedAppend(
                existing: payload, incoming: payload, secure: secure
            ) { observation in
                .append(bytes: observation.native.outputBytes)
            }
            XCTAssertEqual(mismatch.comparison, .different)
            XCTAssertEqual(mismatch.action, "Already present in")
            XCTAssertEqual(mismatch.output, payload)

            let unavailable = try await VaultManager.compareSyntheticFileBackedAppend(
                existing: prior, incoming: payload, secure: secure
            ) { _ in throw AppleSyntheticFileBackedAppendHost.Failure.unavailable }
            XCTAssertEqual(unavailable.comparison, .unavailable)
            XCTAssertEqual(unavailable.action, "Appended to")
            XCTAssertEqual(unavailable.output, prior + separator + payload)
        }
    }

    func testSyntheticFileAppendSnapshotKeepsPreReplacementDescriptor() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: folder) }
        let destination = folder.appendingPathComponent("destination")
        let prior = Data([0xff, 0x00, 0xfe])
        let replacement = Data([0x0a, 0x0a, 0xff, 0x00, 0xfe])
        try prior.write(to: destination)
        let snapshot = try AppleSyntheticFileBackedAppendHost.OpenedFile(destination)
        try replacement.write(to: destination, options: .atomic)
        XCTAssertEqual(snapshot.bytes, UInt64(prior.count))
        XCTAssertEqual(try snapshot.read(0, prior.count), prior)
        XCTAssertEqual(try Data(contentsOf: destination), replacement)
    }
}
#endif
