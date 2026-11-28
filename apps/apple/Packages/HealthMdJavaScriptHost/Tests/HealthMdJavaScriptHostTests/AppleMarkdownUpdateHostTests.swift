import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import XCTest

final class AppleMarkdownUpdateHostTests: XCTestCase {
    private struct Witness: Decodable {
        struct Result: Decodable {
            let outcome: String
            let content: String?
        }
        let name: String
        let existing: String
        let generated: String
        let preservePreamble: Bool
        let result: Result
    }

    private struct UpdateFixture: Decodable {
        let cases: [Witness]
    }

    func testRoundTripsAppleMarkdownUpdateNativeFixtures() throws {
        let documentFixture = try fixture("apple-markdown-document-native-v1",
            sha256: "339c4c879ab473fd55d4ed3c57a68e071415da82c4c1ba1917e2b0cee79170e1")
        let updateFixture = try fixture("apple-markdown-update-native-v1",
            sha256: "60b1d4191941f24d8d8ab7e14e295d961e7c9920a9994f78b01552a9a2ac68f5")
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let witnesses = try decoder.decode([Witness].self, from: documentFixture)
            + decoder.decode(UpdateFixture.self, from: updateFixture).cases
        XCTAssertEqual(witnesses.count, 34)
        for witness in witnesses {
            let decision = try HealthMdAppleMarkdownUpdateHost.plan(
                existing: witness.existing, incoming: witness.generated, preservePreamble: witness.preservePreamble
            )
            switch decision {
            case .merged(let content):
                XCTAssertEqual(witness.result.outcome, "merged", witness.name)
                XCTAssertEqual(Data(content.utf8), witness.result.content.map { Data($0.utf8) }, witness.name)
            case .rejected:
                XCTAssertEqual(witness.result.outcome, "rejected", witness.name)
                XCTAssertNil(witness.result.content, witness.name)
            }
        }
    }

    func testMissingDestinationReturnsExactIncomingText() throws {
        let incoming = "---\r\n? [a, b]\r\n: x\r\n---\r\ncafe\u{0301}\u{0000}"
        let decision = try HealthMdAppleMarkdownUpdateHost.plan(existing: nil, incoming: incoming, preservePreamble: true)
        guard case .merged(let content) = decision else { return XCTFail("Expected create bytes") }
        XCTAssertEqual(Data(content.utf8), Data(incoming.utf8))
    }

    private func fixture(_ name: String, sha256: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
        let bytes = try Data(contentsOf: url)
        XCTAssertEqual(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined(), sha256)
        return bytes
    }
}
