import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import XCTest

final class AppleScopedNotePatchHostTests: XCTestCase {
    private struct Witness: Decodable {
        let name: String
        let input: HealthMdAppleScopedNotePatchHost.Input
        let expected: String
    }

    func testPreservesAllNativeScopedPatchBytes() throws {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: "apple-scoped-note-patch-native-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(digest, "50bf98926c0e42504651eb2841bee8ced5c0f44dddd31b72b2b1d52ab1f50e16")
        let witnesses = try JSONDecoder().decode([Witness].self, from: bytes)
        XCTAssertEqual(witnesses.count, 20)
        for witness in witnesses {
            let result = try HealthMdAppleScopedNotePatchHost.prepare(witness.input)
            XCTAssertTrue(result.utf8.elementsEqual(witness.expected.utf8), witness.name)
        }
    }
}
