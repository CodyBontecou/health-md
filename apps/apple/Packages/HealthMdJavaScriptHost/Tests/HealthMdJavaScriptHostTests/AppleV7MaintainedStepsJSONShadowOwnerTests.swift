import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import os
import Testing

private struct MaintainedStepsOracle: Decodable {
    let request_utf8: String
    let expected_plan_utf8: String

    static func load() throws -> Self {
        let url = try #require(Bundle.module.url(
            forResource: "apple-v7-maintained-steps-json-plan-oracle-v1",
            withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        try #require(digest == "9e0524f58240170d5472b39bcfdeb2ae21c0286c161dde24f4cc2e55dbb074ca")
        return try JSONDecoder().decode(Self.self, from: bytes)
    }
}

@Test func packagedAppleV7MaintainedStepsOwnerMatchesNativeSingleton() throws {
    let oracle = try MaintainedStepsOracle.load()
    let first = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
    let second = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
    defer { first.close(); second.close() }
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 953)
    for owner in [first, second] {
        #expect(try owner.plan(requestJSON: oracle.request_utf8) == expected)
    }

    first.close()
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.closed) {
        try first.plan(requestJSON: oracle.request_utf8)
    }
    #expect(try second.plan(requestJSON: oracle.request_utf8) == expected)
}

@Test func packagedAppleV7MaintainedStepsOwnerKeepsRouteAndInputBounds() throws {
    let oracle = try MaintainedStepsOracle.load()
    let maintained = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
    let v8 = try HealthMdAppleV8StepsJSONShadowHost()
    defer { maintained.close(); v8.close() }

    let crossed = oracle.request_utf8.replacingOccurrences(
        of: "healthmd.private_apple_v7_maintained_steps_json",
        with: "healthmd.private_apple_v7_maintained_steps_json_range"
    )
    try #require(crossed != oracle.request_utf8)
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestRejected) {
        try maintained.plan(requestJSON: crossed)
    }
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestTooLarge) {
        try maintained.plan(requestJSON: String(repeating: "é", count: 4_097))
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try v8.plan(requestJSON: oracle.request_utf8)
    }
    #expect(try maintained.plan(requestJSON: oracle.request_utf8) == Data(oracle.expected_plan_utf8.utf8))
}

private struct MaintainedStepsRangeOracle: Decodable {
    struct Row: Decodable {
        let request_utf8: String
        let expected_plan_utf8: String
    }
    let `case`: Row

    static func load() throws -> Row {
        let url = try #require(Bundle.module.url(
            forResource: "apple-v7-maintained-steps-json-range-oracle-v1",
            withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        try #require(digest == "a09c399a932326b38b6aee5e84825334ec6d4614255323fb5af6f09722171448")
        return try JSONDecoder().decode(Self.self, from: bytes).`case`
    }
}

@Test(arguments: [1, 2, 3]) func packagedAppleV7MaintainedStepsOwnerCancelsAndRetries(
    cancelAtCheck: Int
) throws {
    let oracle = try MaintainedStepsOracle.load()
    let owner = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
    defer { owner.close() }
    try assertCancellationThenRetry(
        oracle.request_utf8, expected: oracle.expected_plan_utf8,
        cancelAtCheck: cancelAtCheck, plan: owner.plan(requestJSON:checkingCancellation:)
    )
}

@Test(arguments: [2, 3, 4, 5]) func packagedAppleV7MaintainedStepsRangeOwnerCancelsAndRetries(
    cancelAtCheck: Int
) throws {
    let oracle = try MaintainedStepsRangeOracle.load()
    let owner = try HealthMdAppleV7MaintainedStepsJSONRangeShadowHost()
    defer { owner.close() }
    try assertCancellationThenRetry(
        oracle.request_utf8, expected: oracle.expected_plan_utf8,
        cancelAtCheck: cancelAtCheck, plan: owner.plan(requestJSON:checkingCancellation:)
    )
}

private func assertCancellationThenRetry(
    _ request: String,
    expected: String,
    cancelAtCheck: Int,
    plan: (String, @Sendable () -> Bool) throws -> Data
) throws {
    // Check 1 is preflight. Subsequent checks deliver cancellation at each hash offer.
    let checks = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try plan(request, {
            checks.withLock { count in
                count += 1
                return count >= cancelAtCheck
            }
        })
    }
    #expect(checks.withLock { $0 } == cancelAtCheck)
    #expect(try plan(request, { false }) == Data(expected.utf8))
}

@Test func packagedAppleV7MaintainedStepsRangeOwnerMatchesLockedRust() throws {
    let rangeOracle = try MaintainedStepsRangeOracle.load()
    let singletonOracle = try MaintainedStepsOracle.load()
    let first = try HealthMdAppleV7MaintainedStepsJSONRangeShadowHost()
    let second = try HealthMdAppleV7MaintainedStepsJSONRangeShadowHost()
    let singleton = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
    defer {
        first.close()
        second.close()
        singleton.close()
    }
    let expected = Data(rangeOracle.expected_plan_utf8.utf8)
    try #require(expected.count == 1_723)
    for owner in [first, second] {
        #expect(try owner.plan(requestJSON: rangeOracle.request_utf8) == expected)
    }

    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestRejected) {
        try first.plan(requestJSON: singletonOracle.request_utf8)
    }
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestRejected) {
        try singleton.plan(requestJSON: rangeOracle.request_utf8)
    }
    let duplicateDay = rangeOracle.request_utf8.replacingOccurrences(of: "2026-03-16", with: "2026-03-15")
    try #require(duplicateDay != rangeOracle.request_utf8)
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestRejected) {
        try first.plan(requestJSON: duplicateDay)
    }
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.requestTooLarge) {
        try first.plan(requestJSON: String(repeating: "é", count: 4_097))
    }
    #expect(try first.plan(requestJSON: rangeOracle.request_utf8) == expected)
    #expect(try singleton.plan(requestJSON: singletonOracle.request_utf8) == Data(singletonOracle.expected_plan_utf8.utf8))
    first.close()
    #expect(throws: HealthMdAppleV7MaintainedStepsJSONShadowHostError.closed) {
        try first.plan(requestJSON: rangeOracle.request_utf8)
    }
    #expect(try second.plan(requestJSON: rangeOracle.request_utf8) == expected)
}
