import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import os
import Testing

private struct NativeCsvOverwriteOracle: Decodable {
    let schema: String
    let version: Int
    let formal_receipt_sha256: String
    let request_utf8: String
    let expected_plan_utf8: String
}

private func loadNativeCsvOverwriteOracle() throws -> NativeCsvOverwriteOracle {
    let fixture = try #require(Bundle.module.url(
        forResource: "apple-v8-native-csv-overwrite-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let bytes = try Data(contentsOf: fixture)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    try #require(digest == "5a1453565b3fa79a2a03a059efa99945d7dff6fd64d9296b6b90c648ca9d8905")
    let oracle = try JSONDecoder().decode(NativeCsvOverwriteOracle.self, from: bytes)
    try #require(oracle.schema == "healthmd.migration_apple_v8_native_csv_overwrite_oracle" && oracle.version == 1)
    try #require(oracle.formal_receipt_sha256 == "93a833cf6512608b03d4f505d441278b5ce163197d965d8ecbe6b8d35d901244")
    try #require(oracle.expected_plan_utf8.utf8.count == 999)
    return oracle
}

@Test func packagedAppleV8NativeCsvMatchesTheCapturedOverwritePlan() throws {
    let oracle = try loadNativeCsvOverwriteOracle()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    let host = try HealthMdAppleV8NativeCsvOverwriteShadowHost()
    let independent = try HealthMdAppleV8NativeCsvOverwriteShadowHost()
    defer {
        host.close()
        independent.close()
    }
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)

    let crossed = oracle.request_utf8.replacingOccurrences(of: #""session_id":"m6-session""#, with: #""session_id":"crossed""#)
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
    #expect(try independent.plan(requestJSON: oracle.request_utf8) == expected)
}

@Test(arguments: [2, 3]) func packagedAppleV8NativeCsvCancelsOutstandingHashAndReusesHost(
    cancelAtCheck: Int
) throws {
    let oracle = try loadNativeCsvOverwriteOracle()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    let host = try HealthMdAppleV8NativeCsvOverwriteShadowHost()
    defer { host.close() }
    // The first check runs before execute. The second and third happen at the two offers.
    let checks = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: oracle.request_utf8, checkingCancellation: {
            checks.withLock { count in
                count += 1
                return count >= cancelAtCheck
            }
        })
    }
    #expect(checks.withLock { $0 } == cancelAtCheck)
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    host.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try host.plan(requestJSON: oracle.request_utf8, checkingCancellation: { false })
    }
}
