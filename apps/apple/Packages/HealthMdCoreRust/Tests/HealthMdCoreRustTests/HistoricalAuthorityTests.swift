import CryptoKit
import Foundation
import XCTest
@testable import HealthMdCoreRust

final class HistoricalAuthorityTests: XCTestCase {
    func testCurrentProfileFFIDiscriminantsRemainUnchanged() {
        for (profile, discriminant) in [(CoreMetricRegistryProfile.appleHealthDataV8, UInt8(1)), (.androidFrozenV4, UInt8(2)), (.androidAnalyticalV5, UInt8(3))] {
            var bytes: [UInt8] = []
            FfiConverterTypeCoreMetricRegistryProfile.write(profile, into: &bytes)
            XCTAssertEqual(bytes, [0, 0, 0, discriminant])
        }
    }

    func testHistoricalNativeClientsKeepExactAuthorityAndEveryResultAndArtifactByte() throws {
        let semantic = try fixture("semantic-input", "pre-v8-c77024b")
        let render = try fixture("render-input", "pre-v8-c77024b")
        let service = HealthMdCoreService()
        for item in try XCTUnwrap(semantic["cases"] as? [[String: Any]]) {
            let configuration = try XCTUnwrap(item["config"] as? [String: Any])
            let profile: CoreMetricRegistryProfile
            switch configuration["profile"] as? String {
            case "apple_health_data_v7": profile = .appleHealthDataV7
            case "android_frozen_v4": profile = .androidFrozenV4
            case "android_analytical_v5": profile = .androidAnalyticalV5
            default: return XCTFail("Unreviewed historical profile")
            }
            let hash = try XCTUnwrap(configuration["registry_sha256"] as? String)
            let snapshot = try service.metricRegistryAtAuthority(profile: profile, registrySHA256: hash)
            XCTAssertEqual(snapshot.registrySha256, hash)
            let session = try service.semanticSession(configuration: JSONSerialization.data(withJSONObject: configuration))
            var result = Data()
            for batch in try XCTUnwrap(item["batches"] as? [[String: Any]]) {
                result = try session.process(batch: JSONSerialization.data(withJSONObject: batch))
            }
            XCTAssertEqual(SHA256.hash(data: result).map { String(format: "%02x", $0) }.joined(), item["expected_result_sha256"] as? String)
            XCTAssertThrowsError(try service.metricRegistryAtAuthority(profile: profile, registrySHA256: String(repeating: "0", count: 64)))
        }
        for item in try XCTUnwrap(render["cases"] as? [[String: Any]]) {
            let config = try XCTUnwrap(item["configuration"] as? [String: Any])
            let plan = try renderPlan(service, config: config, input: item)
            let expectedPlan = try XCTUnwrap(item["expected_plan"] as? [String: Any])
            let expectedItems = try XCTUnwrap(expectedPlan["items"] as? [[String: Any]])
            XCTAssertEqual(plan.items.count, expectedItems.count)
            for (actual, expected) in zip(plan.items, expectedItems) {
                XCTAssertEqual(actual.content, Data(base64Encoded: try XCTUnwrap(expected["content_base64"] as? String)))
                XCTAssertEqual(actual.sha256, expected["sha256"] as? String)
                XCTAssertEqual(actual.relativePath, expected["relative_path"] as? String)
                XCTAssertEqual(actual.byteCount, (expected["byte_count"] as? NSNumber)?.uint64Value)
            }
        }
    }

    func testAppleV7JSONAndMarkdownKeepHistoricalOrderAndWriteModes() throws {
        let render = try fixture("render-input", "pre-v8-c77024b")
        let cases = try XCTUnwrap(render["cases"] as? [[String: Any]])
        let frozen = try XCTUnwrap(cases.first { $0["id"] as? String == "apple-health-data-v7" })
        var config = try XCTUnwrap(frozen["configuration"] as? [String: Any])
        let header = try XCTUnwrap(frozen["expected_plan"] as? [String: Any])
        let original = try XCTUnwrap(header["items"] as? [[String: Any]])
        let expectedPaths = ["Health/JSON/2026-07-25.json", "Health/Markdown/2026-07-25.md"]
        let expected = original.filter { ($0["relative_path"] as? String).map(expectedPaths.contains) == true }
        XCTAssertEqual(expected.count, 2)
        XCTAssertEqual(config["write_mode"] as? String, "update")

        let service = HealthMdCoreService()
        let digest = try XCTUnwrap(config["registry_sha256"] as? String)
        let registry = try service.metricRegistryAtAuthority(profile: .appleHealthDataV7, registrySHA256: digest)
        XCTAssertEqual(registry.registrySha256, digest)
        XCTAssertEqual(registry.publicProfileId, "apple-v7")

        // Narrow only the format mask, preserving the historical render settings and input.
        config["formats"] = ["markdown", "json"]
        let plan = try renderPlan(service, config: config, input: frozen)
        XCTAssertEqual(plan.schema, header["schema"] as? String)
        XCTAssertEqual(plan.profile, .appleHealthDataV7)
        XCTAssertEqual(plan.artifactPlanVersion, (header["artifact_plan_version"] as? NSNumber)?.uint32Value)
        XCTAssertEqual(plan.requestId, header["request_id"] as? String)
        XCTAssertEqual(plan.sessionId, header["session_id"] as? String)
        XCTAssertEqual(plan.items.map(\.relativePath), expectedPaths)
        XCTAssertEqual(plan.items.map(\.writeMode), [.overwrite, .markdownMerge])
        XCTAssertEqual(plan.totalByteCount, 1056)
        for (actual, archived) in zip(plan.items, expected) {
            let encoded = try XCTUnwrap(archived["content_base64"] as? String)
            XCTAssertEqual(actual.content, try XCTUnwrap(Data(base64Encoded: encoded)))
            XCTAssertEqual(actual.artifactId, archived["artifact_id"] as? String)
            XCTAssertEqual(actual.mediaType, archived["media_type"] as? String)
            XCTAssertEqual(actual.sha256, archived["sha256"] as? String)
            XCTAssertEqual(actual.byteCount, (archived["byte_count"] as? NSNumber)?.uint64Value)
        }
    }

    private func renderPlan(
        _ service: HealthMdCoreService, config: [String: Any], input: [String: Any]
    ) throws -> CoreArtifactPlan {
        let session = try service.renderSession(
            configuration: JSONSerialization.data(withJSONObject: config),
            semanticResult: JSONSerialization.data(withJSONObject: XCTUnwrap(input["semantic_result"]))
        )
        for batch in try XCTUnwrap(input["batches"] as? [[String: Any]]) {
            _ = try session.process(batch: JSONSerialization.data(withJSONObject: batch))
        }
        return try session.finish()
    }

    private func fixture(_ area: String, _ label: String) throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { root.deleteLastPathComponent() }
        let bytes = try Data(contentsOf: root.appendingPathComponent("packages/contracts/\(area)/v1/fixtures/historical-\(label).json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    }
}
