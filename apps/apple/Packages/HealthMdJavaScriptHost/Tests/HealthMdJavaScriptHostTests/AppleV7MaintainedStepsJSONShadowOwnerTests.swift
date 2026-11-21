import CryptoKit
import Foundation
import HealthMdJavaScriptHost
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
