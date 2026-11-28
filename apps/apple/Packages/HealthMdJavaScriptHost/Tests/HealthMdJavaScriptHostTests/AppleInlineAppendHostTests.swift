import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import XCTest

final class AppleInlineAppendHostTests: XCTestCase {
    private struct Oracle: Decodable {
        struct Witness: Decodable {
            let name: String
            let existing: String?
            let incoming: String
            let action: String
            let output: String
            let outputBytes: Int
            let outputSha256: String
        }
        let cases: [Witness]
    }

    func testRoundTripsPinnedNativeUTF8Witness() throws {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: "apple-inline-append-native-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let fixture = try Data(contentsOf: url)
        XCTAssertEqual(digest(fixture), "3772bc91ac89dcca74cb5c53e0c14d622675a66212a8811cb9eda6f0cec7c69f")
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let oracle = try decoder.decode(Oracle.self, from: fixture)
        XCTAssertEqual(oracle.cases.count, 24)
        for witness in oracle.cases {
            let result = try HealthMdAppleInlineAppendHost.plan(existing: witness.existing, incoming: witness.incoming)
            let output = Data(result.content.utf8)
            XCTAssertEqual(result.action.rawValue, witness.action, witness.name)
            XCTAssertEqual(output, Data(witness.output.utf8), witness.name)
            XCTAssertEqual(output.count, witness.outputBytes, witness.name)
            XCTAssertEqual(digest(output), witness.outputSha256, witness.name)
        }
    }

    private func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
