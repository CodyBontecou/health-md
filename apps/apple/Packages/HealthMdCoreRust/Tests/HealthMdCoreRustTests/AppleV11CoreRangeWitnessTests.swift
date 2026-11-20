import CryptoKit
import Foundation
import XCTest
import HealthMdCoreRust

final class AppleV11CoreRangeWitnessTests: XCTestCase {
    func testPackagedCoreMatchesOriginalV11RangeArtifacts() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { root.deleteLastPathComponent() }
        let donor = root.appendingPathComponent("packages/contracts/render-input/v2/fixtures/native-android-v6-handoff.json")
        let source = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: donor)) as? [String: Any])

        // Exact existing core-only synthetic transposition from sleep_range_summary.rs.
        // No Apple app producer, captured SDK object or selected native engine pin exists here.
        var config = try XCTUnwrap(source["semantic_configuration"] as? [String: Any])
        config["profile"] = "apple_health_data_v11"
        config["profile_revision"] = 2
        config["calendar_time_zone"] = "America/New_York"
        config["selected_selection_ids"] = ["sleep_total"]
        config["rollup_periods"] = ["range"]
        config["rollup_range"] = ["start_date": "2026-10-31", "end_date": "2026-11-03"]
        let ownerDates = ["2026-11-01", "2026-11-02"]
        var batch = try firstObject(source["semantic_batches"])
        batch["owner_dates"] = ownerDates
        var fact = try firstObject(batch["records"])
        fact["owner_date"] = ownerDates[0]
        batch["records"] = [fact]

        let service = HealthMdCoreService()
        let registry = try service.metricRegistry(profile: .appleHealthDataV11, expectedRegistryVersion: 2)
        XCTAssertEqual(registry.registryVersion, 2)
        XCTAssertEqual(registry.publicProfileId, "apple-v11")
        XCTAssertEqual(registry.registrySha256, config["registry_sha256"] as? String)
        let reducer = try service.semanticSession(configuration: json(config))
        let semantic = try reducer.process(batch: json(batch))
        let result = try XCTUnwrap(JSONSerialization.jsonObject(with: semantic) as? [String: Any])
        XCTAssertEqual(result["state"] as? String, "completed")
        let range = try firstObject(result["rollups"])
        XCTAssertEqual(range["start_date"] as? String, "2026-10-31")
        XCTAssertEqual(range["end_date"] as? String, "2026-11-03")
        XCTAssertEqual(range["source_dates"] as? [String], ownerDates)

        var renderConfig = try XCTUnwrap(source["render_configuration"] as? [String: Any])
        renderConfig["profile"] = config["profile"]
        renderConfig["profile_revision"] = 2
        renderConfig["registry_sha256"] = registry.registrySha256
        renderConfig["calendar_time_zone"] = config["calendar_time_zone"]
        let metric: [String: Any] = [
            "key": "sleep_total_hours", "canonical_key": "sleep_total_hours",
            "display_name": "Total Sleep", "category": "Sleep", "unit": "hours",
            "statistic_order": ["daily_average", "minimum", "maximum"], "notes": NSNull(),
        ]
        renderConfig["rollups"] = [
            "generated_at": "2026-11-04T12:00:00Z", "metrics": ["sleep_total_hours": metric],
        ]
        var renderBatch = try firstObject(source["render_batches"])
        var day = try firstObject(renderBatch["days"])
        day["owner_date"] = ownerDates[0]
        day["title"] = ownerDates[0]
        day["metrics"] = [try firstObject(day["metrics"])]
        var empty = day
        empty["owner_date"] = ownerDates[1]
        empty["title"] = ownerDates[1]
        empty["metrics"] = []
        renderBatch["days"] = [day, empty]

        let renderer = try service.renderSession(configuration: json(renderConfig), semanticResult: semantic)
        _ = try renderer.process(batch: json(renderBatch))
        let plan = try renderer.finish()
        XCTAssertEqual(plan.schema, "healthmd.artifact_plan")
        XCTAssertEqual(plan.artifactPlanVersion, 2)
        XCTAssertEqual(plan.profile, .appleHealthDataV11)
        XCTAssertEqual(plan.requestId, renderConfig["request_id"] as? String)
        XCTAssertEqual(plan.sessionId, renderConfig["session_id"] as? String)
        XCTAssertEqual(plan.totalByteCount, plan.items.reduce(0) { $0 + $1.byteCount })

        let suffixes = [".csv", ".json", ".md", "-bases.md"]
        let media = ["text/csv; charset=utf-8", "application/json", "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"]
        let dailyPaths = ownerDates.flatMap { ownerDate in suffixes.map { "health/" + ownerDate + $0 } }
        let rangePrefix = "health/rollups/Range/2026-10-31_to_2026-11-03"
        XCTAssertEqual(plan.items.map(\.relativePath), dailyPaths + suffixes.map { rangePrefix + $0 })
        XCTAssertEqual(plan.items.map(\.mediaType), media + media + media)
        guard plan.items.count == 12 else { return XCTFail("The complete known path order is required") }
        for item in plan.items {
            XCTAssertEqual(item.writeMode, .overwrite)
            XCTAssertEqual(item.byteCount, UInt64(item.content.count))
            XCTAssertEqual(item.sha256, digest(item.content))
            XCTAssertEqual(item.artifactId, expectedID(item, plan: plan))
        }
        for (item, suffix) in zip(plan.items.suffix(4), suffixes) {
            let expected = root.appendingPathComponent("packages/contracts/rollup-summary/v11/fixtures/range-v11" + suffix)
            XCTAssertEqual(item.content, try Data(contentsOf: expected), item.relativePath)
        }

        // Capture the full actual ordered core plan only for the named synthetic gate.
        // The eight daily bodies have no archived expectations and remain characterization.
        if let witnessPath = ProcessInfo.processInfo.environment["HEALTHMD_V11_CORE_RANGE_WITNESS_FILE"] {
            let planJSON: [String: Any] = [
                "schema": plan.schema, "artifact_plan_version": plan.artifactPlanVersion,
                "profile": "apple_health_data_v11", "request_id": plan.requestId, "session_id": plan.sessionId,
                "total_byte_count": plan.totalByteCount,
                "items": plan.items.map { item -> [String: Any] in [
                    "artifact_id": item.artifactId, "relative_path": item.relativePath, "media_type": item.mediaType,
                    "write_mode": "overwrite", "byte_count": item.byteCount, "sha256": item.sha256,
                    "content_base64": item.content.base64EncodedString(),
                ] },
            ]
            try json(planJSON).write(to: URL(fileURLWithPath: witnessPath), options: .withoutOverwriting)
        }
    }

    private func firstObject(_ value: Any?) throws -> [String: Any] {
        try XCTUnwrap((value as? [[String: Any]])?.first)
    }

    private func json(_ value: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private func expectedID(_ item: CoreArtifactPlanItem, plan: CoreArtifactPlan) -> String {
        var preimage = Data("healthmd.artifact_id.v1\0".utf8)
        for text in [plan.requestId, plan.sessionId, "apple_health_data_v11", item.relativePath,
                     item.mediaType, "overwrite", item.sha256] {
            let bytes = Data(text.utf8)
            var count = UInt64(bytes.count).bigEndian
            Swift.withUnsafeBytes(of: &count) { preimage.append(contentsOf: $0) }
            preimage.append(bytes)
        }
        return digest(preimage)
    }
}
