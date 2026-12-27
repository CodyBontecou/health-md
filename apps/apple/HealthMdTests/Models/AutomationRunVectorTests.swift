import Foundation
import XCTest
@testable import HealthMd

/// Runs the shared automation-runs-v1 vectors (also used by Android) against
/// the Swift model and store.
final class AutomationRunVectorTests: XCTestCase {
    private func vectors() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Models
            .deletingLastPathComponent() // HealthMdTests
            .deletingLastPathComponent() // apps/apple
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repository
            .appendingPathComponent("packages/contracts/proposals/automation-runs-v1/vectors/automation-runs-v1.json")
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
        return try XCTUnwrap(object as? [String: Any])
    }

    private func cases(_ key: String) throws -> [[String: Any]] {
        try XCTUnwrap(vectors()[key] as? [[String: Any]])
    }

    func testClassify() throws {
        for vector in try cases("classify") {
            let name = vector["name"] as? String ?? "?"
            let artifacts = try XCTUnwrap(vector["artifacts"] as? [[String: String]]).map {
                AutomationRunArtifact(
                    ownerDate: $0["owner_date"]!,
                    result: AutomationRunArtifactResult(rawValue: $0["result"]!)!
                )
            }
            let expected = try XCTUnwrap(vector["expected"] as? [String: Any])
            let summary = try AutomationRunSummary.classify(artifacts)
            XCTAssertEqual(summary.outcome.rawValue, expected["outcome"] as? String, name)
            XCTAssertEqual(summary.fix.rawValue, expected["fix"] as? String, name)
            XCTAssertEqual(summary.sentDayCount, expected["sent_day_count"] as? Int, name)
            XCTAssertEqual(summary.firstSentDate, expected["first_sent_date"] as? String, name)
            XCTAssertEqual(summary.lastSentDate, expected["last_sent_date"] as? String, name)
            XCTAssertEqual(summary.unsentDates, expected["unsent_dates"] as? [String], name)
            XCTAssertEqual(summary.unsentDayCount, expected["unsent_day_count"] as? Int, name)
        }
    }

    func testRecordValidation() throws {
        for vector in try cases("records") {
            let name = vector["name"] as? String ?? "?"
            let record = try XCTUnwrap(vector["record"])
            if vector["valid"] as? Bool == true {
                let parsed = try AutomationRunRecord(jsonObject: record)
                // Round trip keeps every contract field.
                let reparsed = try AutomationRunRecord(jsonObject: parsed.jsonObject)
                XCTAssertEqual(parsed, reparsed, name)
            } else {
                XCTAssertThrowsError(try AutomationRunRecord(jsonObject: record), name)
            }
        }
    }

    func testStore() throws {
        for vector in try cases("store") {
            let name = vector["name"] as? String ?? "?"
            var store: [String: [AutomationRunRecord]] = [:]
            for step in try XCTUnwrap(vector["steps"] as? [[String: Any]]) {
                if step["op"] as? String == "put" {
                    store = AutomationRunStore.putting(try AutomationRunRecord(jsonObject: step["record"]!), into: store)
                } else {
                    store.removeValue(forKey: try XCTUnwrap(step["automation_id"] as? String))
                }
            }
            let ids = store.mapValues { $0.map(\.runID) }
            XCTAssertEqual(ids, try XCTUnwrap(vector["expected"] as? [String: [String]]), name)
        }
    }

    func testTitles() throws {
        for vector in try cases("titles") {
            let record = try AutomationRunRecord(jsonObject: vector["record"]!)
            XCTAssertEqual(AutomationRunTitle(record).englishReference, vector["title"] as? String, vector["name"] as? String ?? "?")
        }
    }

    @MainActor
    func testStorePersistsAndDropsInvalidRecords() throws {
        let suite = "AutomationRunVectorTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let store = AutomationRunStore(userDefaults: defaults)
        let record = try AutomationRunRecord(
            runID: "run-1", automationID: "auto-1", trigger: .scheduled, destination: .myselfMd,
            finishedAt: Date(timeIntervalSince1970: 1_798_000_000.7), metricCount: 168,
            artifacts: [AutomationRunArtifact(ownerDate: "2026-12-20", result: .unauthorized)]
        )
        store.put(record)
        XCTAssertEqual(AutomationRunStore(userDefaults: defaults).runs(for: "auto-1"), [record])

        var objects = try XCTUnwrap(JSONSerialization.jsonObject(with: defaults.data(forKey: AutomationRunStore.storageKey)!) as? [[String: Any]])
        var broken = objects[0]
        broken["run_id"] = "run-2"
        broken["fix"] = "retry"
        objects.append(broken)
        defaults.set(try JSONSerialization.data(withJSONObject: objects), forKey: AutomationRunStore.storageKey)
        XCTAssertEqual(AutomationRunStore(userDefaults: defaults).runs(for: "auto-1").map(\.runID), ["run-1"])

        store.deleteAutomation("auto-1")
        XCTAssertTrue(AutomationRunStore(userDefaults: defaults).runs(for: "auto-1").isEmpty)
    }
}
