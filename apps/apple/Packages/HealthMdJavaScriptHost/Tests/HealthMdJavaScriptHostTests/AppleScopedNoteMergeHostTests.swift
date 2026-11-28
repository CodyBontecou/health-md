import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import XCTest

final class AppleScopedNoteMergeHostTests: XCTestCase {
    private struct Witness: Decodable {
        let name: String
        let input: HealthMdAppleScopedNoteMergeHost.Input
        let expected: String
    }

    func testMatchesFrozenAppleScopedMergeBytes() throws {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: "apple-scoped-note-merge-native-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(digest, "6f7bdfd4d6ed5701dfbbe9e0f0738f563a8f0d9ba993625cdd94bfa41d09ad49")
        let witnesses = try JSONDecoder().decode([Witness].self, from: bytes)
        XCTAssertEqual(witnesses.count, 32)
        for witness in witnesses {
            let merged = try HealthMdAppleScopedNoteMergeHost.merge(witness.input)
            XCTAssertTrue(merged.utf8.elementsEqual(witness.expected.utf8), witness.name)
        }
    }
}
