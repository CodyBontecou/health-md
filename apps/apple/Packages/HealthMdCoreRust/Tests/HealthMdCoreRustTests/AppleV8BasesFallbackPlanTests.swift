import CryptoKit
import Foundation
import XCTest
import HealthMdCoreRust

final class AppleV8BasesFallbackPlanTests: XCTestCase {
    func testCurrentV8BasesFallbackKeepsOriginalFourFormatArtifact() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { root.deleteLastPathComponent() }
        let fixture = root.appendingPathComponent("packages/contracts/render-input/v1/fixtures/differential-v1.json")
        let fixtureBytes = try Data(contentsOf: fixture)
        XCTAssertEqual(digest(fixtureBytes), "0938986585652b3df4734ed52b3e8b8be3e6122837fb947f83a764e8c56447a2")
        let archive = try XCTUnwrap(JSONSerialization.jsonObject(with: fixtureBytes) as? [String: Any])
        let cases = try XCTUnwrap(archive["cases"] as? [[String: Any]])
        let frozen = try XCTUnwrap(cases.first { $0["id"] as? String == "apple-health-data-v8" })
        XCTAssertEqual(frozen["profile"] as? String, "apple_health_data_v8")

        var config = try XCTUnwrap(frozen["configuration"] as? [String: Any])
        let semantic = try JSONSerialization.data(withJSONObject: XCTUnwrap(frozen["semantic_result"]))
        let batches = try XCTUnwrap(frozen["batches"] as? [[String: Any]])
        let days = try XCTUnwrap(batches.first?["days"] as? [[String: Any]])
        XCTAssertEqual(days.count, 1)
        XCTAssertNil(days.first?["profile_documents"])
        XCTAssertEqual(config["formats"] as? [String], ["markdown", "obsidian_bases", "json", "csv"])
        XCTAssertEqual(config["calendar_time_zone"] as? String, "Asia/Kathmandu")
        XCTAssertEqual(config["write_mode"] as? String, "update")
        let expected = try XCTUnwrap(frozen["expected_plan"] as? [String: Any])
        let items = try XCTUnwrap(expected["items"] as? [[String: Any]])
        XCTAssertEqual(items.count, 4)
        let bases = try XCTUnwrap(items.first { $0["relative_path"] as? String == "Health/Bases/2026-07-25.md" })

        let service = HealthMdCoreService()
        let registry = try service.metricRegistry(profile: .appleHealthDataV8, expectedRegistryVersion: 1)
        XCTAssertEqual(registry.profileId, config["profile"] as? String)
        XCTAssertEqual(registry.publicProfileId, "apple-v8")
        XCTAssertEqual(registry.registrySha256, config["registry_sha256"] as? String)
        let full = try buildPlan(service, config: config, semantic: semantic, batches: batches)
        XCTAssertEqual(full.totalByteCount, (expected["total_byte_count"] as? NSNumber)?.uint64Value)
        try assertPlan(full, header: expected, items: items)

        // In this archive Bases and Markdown use different directories. A narrowed
        // format list leaves the selected path, write mode and identity unchanged.
        config["formats"] = ["obsidian_bases"]
        let singleton = try buildPlan(service, config: config, semantic: semantic, batches: batches)
        try assertPlan(singleton, header: expected, items: [bases])
        XCTAssertEqual(singleton.totalByteCount, 488)
        let item = try XCTUnwrap(singleton.items.first)
        XCTAssertEqual(item.sha256, "0294e8bee6157d6f5a0e430285765dc0c1a66d1e17947cf6aac02a23364d74b9")
        XCTAssertEqual(item.artifactId, "51c22ccbe7fd4793bf24df0ecc45c753e40c2dda2027e4340fd975f77c4e5b75")
    }

    private func buildPlan(
        _ service: HealthMdCoreService, config: [String: Any], semantic: Data, batches: [[String: Any]]
    ) throws -> CoreArtifactPlan {
        let session = try service.renderSession(
            configuration: JSONSerialization.data(withJSONObject: config), semanticResult: semantic
        )
        for batch in batches {
            _ = try session.process(batch: JSONSerialization.data(withJSONObject: batch))
        }
        return try session.finish()
    }

    private func assertPlan(_ plan: CoreArtifactPlan, header: [String: Any], items: [[String: Any]]) throws {
        XCTAssertEqual(plan.schema, header["schema"] as? String)
        XCTAssertEqual(plan.requestId, header["request_id"] as? String)
        XCTAssertEqual(plan.sessionId, header["session_id"] as? String)
        XCTAssertEqual(plan.artifactPlanVersion, (header["artifact_plan_version"] as? NSNumber)?.uint32Value)
        XCTAssertEqual(plan.profile, .appleHealthDataV8)
        XCTAssertEqual(plan.items.count, items.count)
        for (actual, expected) in zip(plan.items, items) {
            XCTAssertEqual(actual.artifactId, expected["artifact_id"] as? String)
            XCTAssertEqual(actual.relativePath, expected["relative_path"] as? String)
            XCTAssertEqual(actual.mediaType, expected["media_type"] as? String)
            XCTAssertEqual(actual.sha256, expected["sha256"] as? String)
            XCTAssertEqual(actual.byteCount, (expected["byte_count"] as? NSNumber)?.uint64Value)
            switch expected["write_mode"] as? String {
            case "overwrite": XCTAssertEqual(actual.writeMode, .overwrite)
            case "markdown_merge": XCTAssertEqual(actual.writeMode, .markdownMerge)
            default: XCTFail("Unexpected frozen write mode")
            }
            let encoded = try XCTUnwrap(expected["content_base64"] as? String)
            let bytes = try XCTUnwrap(Data(base64Encoded: encoded))
            XCTAssertEqual(actual.content, bytes)
            XCTAssertEqual(digest(actual.content), actual.sha256)
        }
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}
