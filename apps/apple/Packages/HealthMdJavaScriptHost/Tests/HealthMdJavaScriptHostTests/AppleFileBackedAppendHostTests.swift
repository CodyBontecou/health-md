import CryptoKit
import Foundation
import XCTest
import HealthMdJavaScriptHost

final class AppleFileBackedAppendHostTests: XCTestCase {
    private typealias Host = HealthMdAppleFileBackedAppendHost

    private struct Oracle: Decodable {
        struct Witness: Decodable {
            let name: String
            let action: String
            let existingBase64: String?
            let incomingBase64: String
            let outputBytes: UInt64
            let outputSha256: String
        }
        let cases: [Witness]
    }

    func testMatchesPinnedNativeWitness() throws {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: "apple-file-backed-append-native-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        XCTAssertEqual(digest(bytes), "2027ace6e6e607cc1b2c0df9b65f544fc9862bef7c0ff71a98137c8f804f3cb9")
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let oracle = try decoder.decode(Oracle.self, from: bytes)
        XCTAssertEqual(oracle.cases.count, 15)
        for witness in oracle.cases {
            let destination = try witness.existingBase64.map { try XCTUnwrap(Data(base64Encoded: $0)) }
            let source = try XCTUnwrap(Data(base64Encoded: witness.incomingBase64))
            let result = try Host.plan(
                destinationBytes: destination.map { UInt64($0.count) },
                sourceBytes: UInt64(source.count),
                readDestination: { offset, length in
                    let existing = try XCTUnwrap(destination)
                    return existing.subdata(in: Int(offset)..<(Int(offset) + length))
                },
                readSource: { offset, length in source.subdata(in: Int(offset)..<(Int(offset) + length)) }
            )
            let projected: Data
            switch result {
            case let .create(bytes):
                XCTAssertEqual(witness.action, "create", witness.name)
                XCTAssertEqual(bytes, witness.outputBytes, witness.name)
                projected = source
            case let .keep(bytes):
                XCTAssertEqual(witness.action, "keep", witness.name)
                XCTAssertEqual(bytes, witness.outputBytes, witness.name)
                projected = try XCTUnwrap(destination)
            case let .append(bytes):
                XCTAssertEqual(witness.action, "append", witness.name)
                XCTAssertEqual(bytes, witness.outputBytes, witness.name)
                projected = try XCTUnwrap(destination) + Data([10, 10]) + source
            }
            XCTAssertEqual(digest(projected), witness.outputSha256, witness.name)
        }
    }

    func testPreservesOffsetsBeyondTheJavaScriptSafeIntegerAndBoundsChunks() throws {
        let limit = 128 * 1024
        let sourceBytes = UInt64(2 * limit + 1)
        let start = UInt64.max - sourceBytes - 2
        var offsets: [UInt64] = []
        var lengths: [Int] = []
        let result = try Host.plan(
            destinationBytes: .max, sourceBytes: sourceBytes,
            readDestination: { offset, length in
                offsets.append(offset)
                lengths.append(length)
                return offset == start ? Data([10, 10]) : Data(repeating: 0xa5, count: length)
            },
            readSource: { _, length in Data(repeating: 0xa5, count: length) }
        )
        XCTAssertEqual(result, .keep(bytes: .max))
        XCTAssertEqual(offsets, [start, start + 2, start + 2 + UInt64(limit), UInt64.max - 1])
        XCTAssertEqual(lengths, [2, limit, limit, 1])
    }

    func testRejectsShortReadAndOutputOverflow() {
        XCTAssertThrowsError(try Host.plan(
            destinationBytes: 5, sourceBytes: 5, readDestination: { _, _ in Data() },
            readSource: { _, _ in XCTFail("Unexpected source read"); return Data() }
        )) { XCTAssertEqual($0 as? Host.Failure, .invalidRead) }
        XCTAssertThrowsError(try Host.plan(
            destinationBytes: .max, sourceBytes: 1, readDestination: { _, _ in Data([0, 0]) },
            readSource: { _, _ in XCTFail("Unexpected source read"); return Data() }
        )) { XCTAssertEqual($0 as? Host.Failure, .invalidDecision) }
    }

    func testCancelsAfterReadBeforeUsingSource() {
        var cancelled = false
        XCTAssertThrowsError(try Host.plan(
            destinationBytes: 2, sourceBytes: 2,
            readDestination: { _, _ in cancelled = true; return Data([1, 2]) },
            readSource: { _, _ in XCTFail("Unexpected source read"); return Data() },
            checkingCancellation: { cancelled }
        )) { XCTAssertTrue($0 is CancellationError) }
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}
