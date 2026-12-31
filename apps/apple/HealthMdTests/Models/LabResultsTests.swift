import XCTest
@testable import HealthMd

/// The phone's parser against the contract's cases (packages/contracts/clinic-sponsorship/v1/lab-results.mjs).
final class LabResultsTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/contracts/clinic-sponsorship/v1/lab-results-fixtures.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    func testEveryContractCase() throws {
        let file = try fixture()
        let context = try XCTUnwrap(file["context"] as? [String: String])
        let today = try XCTUnwrap(context["today"])
        let zone = try XCTUnwrap(TimeZone(identifier: XCTUnwrap(context["timeZone"])))
        XCTAssertEqual(file["message_type"] as? String, LabResults.messageType)
        XCTAssertEqual(file["window_days"] as? Int, LabResults.windowDays)
        XCTAssertEqual(file["max_results"] as? Int, LabResults.maxResults)
        let cases = try XCTUnwrap(file["cases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for testCase in cases {
            let name = try XCTUnwrap(testCase["name"] as? String)
            let records = try XCTUnwrap(testCase["records"] as? [[String: Any]]).map {
                LabResults.Record(source: try XCTUnwrap($0["source"] as? String),
                    json: try JSONSerialization.data(withJSONObject: XCTUnwrap($0["resource"]), options: .fragmentsAllowed))
            }
            let normalized = LabResults.normalize(records, today: today, timeZone: zone)
            let sent = try JSONSerialization.jsonObject(
                with: LabResults.Message(normalized, exportedAt: Date(timeIntervalSince1970: 0)).encoded())
            var message = try XCTUnwrap(sent as? [String: Any])
            XCTAssertEqual(message.removeValue(forKey: "type") as? String, "healthmd.clinic_lab_results")
            XCTAssertEqual(message.removeValue(forKey: "version") as? Int, 1)
            XCTAssertEqual(message.removeValue(forKey: "source") as? String, "ios")
            XCTAssertEqual(message.removeValue(forKey: "exported_at") as? String, "1970-01-01T00:00:00Z")
            XCTAssertEqual(message as NSDictionary, try XCTUnwrap(testCase["expected"] as? NSDictionary), name)
        }
    }

    func testTheNewestResultsAreKeptAndDatesParseLikeTheReference() {
        func record(_ id: String, _ collected: String) -> LabResults.Record {
            LabResults.Record(source: "", json: Data("""
                {"resourceType":"Observation","id":"\(id)","status":"final","effectiveDateTime":"\(collected)",
                 "code":{"text":"TSH"},"valueInteger":1}
                """.utf8))
        }
        let window = LabResults.Window(start: "2026-12-01", end: "2026-12-30")
        let utc = TimeZone(identifier: "UTC")!
        let kept = LabResults.normalize([record("old", "2026-12-02"), record("new", "2026-12-20"),
                                         record("mid", "2026-12-10T24:00:00Z")], window: window, timeZone: utc, limit: 2)
        XCTAssertEqual(kept.results.map(\.collected), ["2026-12-20", "2026-12-10T24:00:00Z"])
        XCTAssertTrue(kept.truncated)
        for impossible in ["2026-13-01", "2026-12-32", "2026-12-10T24:00:01Z", "2026-12-10T10:60:00Z",
                           "2026-12-10T10:00:00+24:00", "2026-12-10T10:00", "2026-12-10\\n"] {
            XCTAssertTrue(LabResults.normalize([record("x", impossible)], window: window, timeZone: utc).results.isEmpty, impossible)
        }
        XCTAssertTrue(LabResults.normalize([LabResults.Record(source: "", json: Data("not json".utf8))],
                                           window: window, timeZone: utc).results.isEmpty)
    }
}
