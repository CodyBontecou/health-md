import CryptoKit
import Foundation
import Testing
@testable import HealthMdJavaScriptHost

@Test func mixedPlanHostMatchesRustAcrossDailyAndRangeAndRefusesCrossedInput() throws {
    func fixture(_ filename: String, digest expected: String) throws -> [[String: Any]] {
        let url = try #require(Bundle.module.url(forResource: filename, withExtension: "json", subdirectory: "Fixtures"))
        let bytes = try Data(contentsOf: url)
        #expect(digest(bytes) == expected)
        let root = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        return try #require(root["cases"] as? [[String: Any]])
    }
    func parse(_ row: [String: Any]) throws -> [String: Any] {
        let string = try #require(row["request_utf8"] as? String)
        return try #require(JSONSerialization.jsonObject(with: Data(string.utf8)) as? [String: Any])
    }
    func json(_ object: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object, options: .withoutEscapingSlashes), as: UTF8.self)
    }
    func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    let days = try fixture("apple-v11-daily-formats-oracle-v1",
        digest: "87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2")
    let ranges = try fixture("apple-v11-complete-range-render-oracle-v1",
        digest: "02f65df934f3d5fcc6f67e48a3f5c077d59897ff93a750cdc86153169194d79c")
    var daily = try parse(#require(days.first { $0["name"] as? String == "daily-fold-organized" }))
    let parsedRanges = try ranges.map(parse)
    var range = try #require(parsedRanges.first { $0["calendar_timezone"] as? String == "America/New_York" })
    daily["request_id"] = range["request_id"]
    daily["session_id"] = range["session_id"]
    range["base_directory"] = "Health/Été"
    range["output"] = ["formats": ["csv", "json", "markdown", "obsidian_bases"], "organize_formats_into_folders": false]
    let dailyJSON = try json(daily)
    let rangeJSON = try json(range)
    let result = try HealthMdAppleV11MixedPlanHost.plan(dailyJSON: dailyJSON, rangeJSON: rangeJSON)
    let plan = try #require(JSONSerialization.jsonObject(with: result) as? [String: Any])
    let items = try #require(plan["items"] as? [[String: Any]])
    #expect(items.count == 16)
    #expect(plan["total_byte_count"] as? Int == 125_356)
    let keys = ["artifact_id", "relative_path", "sha256", "byte_count", "media_type", "write_mode"]
    let transcript = try items.map { item in
        let encoded = try #require(item["content_base64"] as? String)
        let content = try #require(Data(base64Encoded: encoded))
        #expect(digest(content) == item["sha256"] as? String)
        return try keys.map { key in try #require(item[key]) }
    }
    let transcriptBytes = try JSONSerialization.data(withJSONObject: transcript, options: .withoutEscapingSlashes)
    #expect(digest(transcriptBytes) == "22762c0b9de75fc9a79c3b7be2e0301e292d5b92837d8c519894df372455dd46")

    range["session_id"] = "crossed-session"
    let crossed = try json(range)
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try HealthMdAppleV11MixedPlanHost.plan(dailyJSON: dailyJSON, rangeJSON: crossed)
    }
    #expect(throws: CancellationError.self) {
        try HealthMdAppleV11MixedPlanHost.plan(dailyJSON: dailyJSON, rangeJSON: rangeJSON, checkingCancellation: { true })
    }
}
