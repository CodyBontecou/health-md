import CryptoKit
import Foundation
import XCTest
import HealthMdJavaScriptHost

final class AppleDriveFinalBytesHostTests: XCTestCase {
    private typealias Host = HealthMdAppleDriveFinalBytesHost

    private final class ChecksumMismatch: Error {}

    private struct Witness: Decodable {
        struct Expected: Decodable {
            let outcome: String
            let bytesBase64: String?
            let sha256: String?
        }

        let name: String
        let intent: String
        let baselineBase64: String?
        let fragmentBase64: String
        let scopeBaselinesBase64: [String]
        let scopeFailure: String?
        let scopeProfile: String?
        let scopeResult: String
        let expected: Expected
    }

    func testNativeFinalByteWitnessesAndScopedPolicy() throws {
        let url = try XCTUnwrap(Bundle.module.url(
            forResource: "apple-drive-final-bytes-native-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let fixture = try Data(contentsOf: url)
        XCTAssertEqual(digest(fixture), "3d48d836a87d3a9638b51d0abf0fc4cad6d671f9ad1fb16d8fad084573fbe7b2")
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let witnesses = try decoder.decode([Witness].self, from: fixture)
        XCTAssertEqual(witnesses.count, 37)

        for witness in witnesses {
            let intent = try XCTUnwrap(Host.Intent(rawValue: witness.intent))
            let baseline = try witness.baselineBase64.map { try XCTUnwrap(Data(base64Encoded: $0)) }
            let fragment = try XCTUnwrap(Data(base64Encoded: witness.fragmentBase64))
            var policyBaselines: [String] = []
            let checksumMismatch = ChecksumMismatch()
            let policy = try witness.scopeProfile.map { profile in
                Host.ScopedPolicy(profile: try XCTUnwrap(Host.RecordProfile(rawValue: profile))) { existing in
                    policyBaselines.append(Data(existing.utf8).base64EncodedString())
                    if witness.scopeFailure == "checksumMismatch" { throw checksumMismatch }
                    return witness.scopeResult
                }
            }

            switch witness.expected.outcome {
            case "merged":
                let expected = try XCTUnwrap(witness.expected.bytesBase64.flatMap { Data(base64Encoded: $0) })
                let decision = try Host.plan(intent: intent, baseline: baseline, fragment: fragment, scopedPolicy: policy)
                XCTAssertEqual(decision, .merged(expected), witness.name)
                XCTAssertEqual(digest(expected), witness.expected.sha256, witness.name)
            case "remoteConflict":
                let decision = try Host.plan(intent: intent, baseline: baseline, fragment: fragment, scopedPolicy: policy)
                XCTAssertEqual(decision, .remoteConflict, witness.name)
            case "checksumMismatch":
                XCTAssertThrowsError(
                    try Host.plan(intent: intent, baseline: baseline, fragment: fragment, scopedPolicy: policy),
                    witness.name
                ) { error in
                    XCTAssertTrue((error as? ChecksumMismatch) === checksumMismatch, witness.name)
                }
            default:
                XCTFail("Unexpected outcome for \(witness.name)")
            }
            XCTAssertEqual(policyBaselines, witness.scopeBaselinesBase64, witness.name)
        }
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}
