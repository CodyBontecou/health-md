import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import Testing

private struct SavedAllFourOverwriteOracle: Decodable {
    let schema: String
    let version: Int
    let runtime_receipt_sha256: String
    let request_utf8: String
    let expected_plan_utf8: String
}

@Test func packagedAppleV8SavedAllFourMatchesCapturedNativeAndRustPlan() throws {
    let fixture = try #require(Bundle.module.url(
        forResource: "apple-v8-saved-all-four-overwrite-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let bytes = try Data(contentsOf: fixture)
    let fixtureHash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    try #require(fixtureHash == "41ebc66365b469fff35adb0271b2ae8a2120308dc3ffaba9f9e5ae2044f7024e")
    let oracle = try JSONDecoder().decode(SavedAllFourOverwriteOracle.self, from: bytes)
    try #require(oracle.schema == "healthmd.migration_apple_v8_saved_all_four_overwrite_oracle" && oracle.version == 1)
    try #require(oracle.runtime_receipt_sha256 == "058864d9ecd60ffb1b5532fa3bf91e6c5fd9bc341ce2726619dd20bde6ea70cd")
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 3_598)

    let host = try HealthMdAppleV8SavedAllFourOverwriteShadowHost()
    let separateHost = try HealthMdAppleV8SavedAllFourOverwriteShadowHost()
    defer {
        host.close()
        separateHost.close()
    }
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)

    let crossed = oracle.request_utf8.replacingOccurrences(of: #""session_id":"m6-v8-all-formats-session""#, with: #""session_id":"crossed""#)
    try #require(crossed != oracle.request_utf8)
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try host.plan(requestJSON: crossed)
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try host.plan(requestJSON: String(repeating: "é", count: 4_097))
    }
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    host.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try host.plan(requestJSON: oracle.request_utf8)
    }
    #expect(try separateHost.plan(requestJSON: oracle.request_utf8) == expected)
}
