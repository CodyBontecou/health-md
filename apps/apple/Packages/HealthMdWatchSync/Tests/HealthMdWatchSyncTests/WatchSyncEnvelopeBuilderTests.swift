import XCTest
@testable import HealthMdWatchSync

final class WatchSyncEnvelopeBuilderTests: XCTestCase {
    private func json(_ data: Data) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testEnvelopeMatchesGoldenFixture() throws {
        let outcome = try WatchSyncEnvelopeBuilder.build(
            days: [
                .summary(Synthetic.fullDay("2026-03-15")),
                .summary(WatchSyncDaySummary(
                    date: "2026-03-16", dayStart: Synthetic.dayStart("2026-03-16"),
                    calendarTimeZoneIdentifier: "UTC"
                ))
            ],
            exportedAt: Synthetic.exportedAt
        )
        guard case .envelope(let envelope) = outcome else { return XCTFail("expected an envelope") }
        let url = try XCTUnwrap(Bundle.module.url(forResource: "watch-api-export-v1", withExtension: "json"))
        // Compared as parsed JSON: Foundation's double formatting differs across OS versions.
        let expected = try json(try Data(contentsOf: url)) as NSDictionary
        XCTAssertEqual(try json(envelope.body) as NSDictionary, expected)
        XCTAssertTrue(String(decoding: envelope.body, as: UTF8.self).hasPrefix("{\"daily_record_schema\":"),
                      "Keys are sorted, like the iPhone envelope")
        XCTAssertEqual(envelope.recordCount, 1)
        XCTAssertEqual(envelope.failedDateCount, 1)
        XCTAssertEqual(envelope.dateRangeStart, "2026-03-15")
        XCTAssertEqual(envelope.dateRangeEnd, "2026-03-16")
    }

    func testEnvelopeUsesIPhoneWrapperWithWatchSource() throws {
        let outcome = try WatchSyncEnvelopeBuilder.build(
            days: [.summary(Synthetic.fullDay("2026-03-15"))], exportedAt: Synthetic.exportedAt
        )
        guard case .envelope(let envelope) = outcome else { return XCTFail("expected an envelope") }
        let object = try json(envelope.body)
        XCTAssertEqual(object["schema"] as? String, "healthmd.api_export")
        XCTAssertEqual(object["schema_version"] as? Int, 1)
        XCTAssertEqual(object["daily_record_schema"] as? String, "healthmd.health_data")
        XCTAssertEqual(object["daily_record_schema_version"] as? Int, 8)
        XCTAssertEqual(object["source"] as? String, "watchos")
        XCTAssertEqual(object["record_count"] as? Int, 1)
        XCTAssertNil(object["external_records"])
        XCTAssertNil(object["daily_record_schema_profile"])
        let record = try XCTUnwrap((object["records"] as? [[String: Any]])?.first)
        XCTAssertEqual(record["raw_capture_status"] as? String, "not_requested")
        XCTAssertNil(record["healthkit_record_archive"], "Watch sync never claims a record archive")
        XCTAssertNil(record["sleep"], "Sleep is outside the Watch sync scope")
        XCTAssertNil(record["workouts"], "Workouts are outside the Watch sync scope")
    }

    func testAbsentMetricsAreOmittedNotZeroed() throws {
        let summary = WatchSyncDaySummary(
            date: "2026-03-15", dayStart: Synthetic.dayStart("2026-03-15"),
            calendarTimeZoneIdentifier: "UTC", steps: 0, restingHeartRate: 60
        )
        let record = try WatchSyncEnvelopeBuilder.dailyRecord(summary)
        XCTAssertEqual((record["activity"] as? [String: Any])?.count, 1)
        XCTAssertEqual((record["activity"] as? [String: Any])?["steps"] as? Int, 0, "A real zero stays a value")
        XCTAssertEqual((record["heart"] as? [String: Any])?.keys.sorted(), ["restingHeartRate"])
        XCTAssertNil(record["vitals"])
        XCTAssertEqual((record["units"] as? [String: String]), ["steps": "steps", "resting_heart_rate": "bpm"])
    }

    func testNoDataAnywhereSendsNothing() throws {
        let empty = WatchSyncDaySummary(
            date: "2026-03-15", dayStart: Synthetic.dayStart("2026-03-15"), calendarTimeZoneIdentifier: "UTC"
        )
        let outcome = try WatchSyncEnvelopeBuilder.build(
            days: [
                .summary(empty),
                .failed(date: "2026-03-16", dayStart: Synthetic.dayStart("2026-03-16"),
                        reason: .healthKitError, details: "Synthetic failure")
            ],
            exportedAt: Synthetic.exportedAt
        )
        guard case .nothingToSend(let failures) = outcome else { return XCTFail("expected nothing to send") }
        XCTAssertEqual(failures.map(\.date), ["2026-03-15", "2026-03-16"])
    }

    func testFailedDatesUseIPhoneFailedDateDetailShape() throws {
        let outcome = try WatchSyncEnvelopeBuilder.build(
            days: [
                .failed(date: "2026-03-15", dayStart: Synthetic.dayStart("2026-03-15"),
                        reason: .deviceLocked, details: "Locked"),
                .summary(Synthetic.fullDay("2026-03-16"))
            ],
            exportedAt: Synthetic.exportedAt
        )
        guard case .envelope(let envelope) = outcome else { return XCTFail("expected an envelope") }
        let failures = try XCTUnwrap(try json(envelope.body)["failed_date_details"] as? [[String: String]])
        XCTAssertEqual(failures, [["date": "2026-03-15T00:00:00Z", "reason": "device_locked", "errorDetails": "Locked"]])
    }

    func testNonFiniteValuesAreRejected() {
        var summary = Synthetic.fullDay("2026-03-15")
        summary.hrv = .nan
        XCTAssertThrowsError(try WatchSyncEnvelopeBuilder.dailyRecord(summary))
    }

    func testEmptyDayListIsAnError() {
        XCTAssertThrowsError(try WatchSyncEnvelopeBuilder.build(days: [], exportedAt: Synthetic.exportedAt))
    }

    func testDayStringUsesCalendarTimeZone() {
        let instant = Date(timeIntervalSince1970: 1_773_619_200) // 2026-03-16T00:00:00Z
        XCTAssertEqual(WatchSyncEnvelopeBuilder.dayString(instant, timeZone: TimeZone(identifier: "UTC")!), "2026-03-16")
        XCTAssertEqual(
            WatchSyncEnvelopeBuilder.dayString(instant, timeZone: TimeZone(identifier: "America/Los_Angeles")!),
            "2026-03-15"
        )
    }
}
