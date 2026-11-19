import CryptoKit
import Foundation
import HealthMdJavaScriptHost
import Testing

private struct AppleJSONOwnerOracle: Decodable {
    let semantic_configuration_utf8: String
    let semantic_batch_utf8: String
    let request_id: String
    let folder: String
    let expected_plan_sha256: String
    let expected_plan_utf8: String

    static func load() throws -> Self {
        let url = try #require(Bundle.module.url(
            forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        try #require(digest(bytes) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
        return try JSONDecoder().decode(Self.self, from: bytes)
    }

    func request(folder override: String? = nil) throws -> String {
        let fields = ["config": semantic_configuration_utf8, "batch": semantic_batch_utf8,
                      "requestId": request_id, "folder": override ?? folder]
        return String(decoding: try JSONEncoder().encode(fields), as: UTF8.self)
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

@Test func packagedAppleJSONShadowOwnerUsesTwoFreshContextsAndExactRustBytes() throws {
    let oracle = try AppleJSONOwnerOracle.load()
    let request = try oracle.request()
    let first = try HealthMdAppleV8StepsJSONShadowHost()
    let second = try HealthMdAppleV8StepsJSONShadowHost()
    defer { first.close(); second.close() }
    for owner in [first, second] {
        let bytes = try owner.plan(requestJSON: request)
        #expect(bytes.count == 953)
        #expect(bytes == Data(oracle.expected_plan_utf8.utf8))
        #expect(AppleJSONOwnerOracle.digest(bytes) == oracle.expected_plan_sha256)
        let plan = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        let items = try #require(plan["items"] as? [[String: Any]])
        try #require(items.count == 1)
        let encoded = try #require(items[0]["content_base64"] as? String)
        let body = try #require(Data(base64Encoded: encoded))
        #expect(body.count == 358)
        #expect(AppleJSONOwnerOracle.digest(body) == "6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d")
    }
    first.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) { try first.plan(requestJSON: request) }
    #expect(try second.plan(requestJSON: request) == Data(oracle.expected_plan_utf8.utf8))
}

@Test func packagedAppleJSONShadowOwnerRefusesInvalidInputAndRecovers() throws {
    let oracle = try AppleJSONOwnerOracle.load()
    let owner = try HealthMdAppleV8StepsJSONShadowHost()
    defer { owner.close() }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try owner.plan(requestJSON: String(repeating: "é", count: 2_049))
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) { try owner.plan(requestJSON: "{") }
    let escapedFolder = try oracle.request(folder: "../Health")
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) { try owner.plan(requestJSON: escapedFolder) }
    #expect(try owner.plan(requestJSON: oracle.request()) == Data(oracle.expected_plan_utf8.utf8))
    owner.close()
    owner.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) { try owner.plan(requestJSON: "{") }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try owner.plan(requestJSON: String(repeating: "a", count: 4_097))
    }
}
