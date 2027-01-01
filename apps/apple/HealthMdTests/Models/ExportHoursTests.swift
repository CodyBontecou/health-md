import XCTest
@testable import HealthMd

final class ExportHoursTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Hours: Decodable { let start_minute: Int; let end_minute: Int; let dated_by: String }
        struct Window: Decodable {
            let id: String; let hours: Hours; let file_date: String; let time_zone: String
            let start: String; let end: String; let duration_seconds: Int
        }
        struct Completeness: Decodable { let window: String; let now: String; let complete: Bool }
        struct Consecutive: Decodable {
            let id: String; let hours: Hours; let time_zone: String
            let first_file_date: String; let days: Int
        }
        let windows: [Window]
        let completeness: [Completeness]
        let consecutive: [Consecutive]
    }

    private func loadFixture() throws -> Fixture {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while directory.path != "/" {
            let candidate = directory.appendingPathComponent("packages/contracts/export-hours/v1/fixtures/windows.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: candidate))
            }
            directory.deleteLastPathComponent()
        }
        throw XCTSkip("packages/contracts not found")
    }

    private func hours(_ h: Fixture.Hours) throws -> ExportHours {
        try XCTUnwrap(ExportHours(startMinute: h.start_minute, endMinute: h.end_minute,
                                  datedBy: try XCTUnwrap(ExportHours.DatedBy(rawValue: h.dated_by))))
    }

    private func date(_ iso: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        return try XCTUnwrap(formatter.date(from: iso), iso)
    }

    func testSharedFixtureWindows() throws {
        let fixture = try loadFixture()
        XCTAssertGreaterThanOrEqual(fixture.windows.count, 25)
        for item in fixture.windows {
            let zone = try XCTUnwrap(TimeZone(identifier: item.time_zone))
            let day = try XCTUnwrap(ExportHoursDay(isoString: item.file_date), item.id)
            let window = try hours(item.hours).window(fileDay: day, timeZone: zone)
            XCTAssertEqual(window.start, try date(item.start), "\(item.id) start")
            XCTAssertEqual(window.end, try date(item.end), "\(item.id) end")
            XCTAssertEqual(Int(window.duration), item.duration_seconds, item.id)
        }
    }

    func testSharedFixtureCompleteness() throws {
        let fixture = try loadFixture()
        for item in fixture.completeness {
            let source = try XCTUnwrap(fixture.windows.first { $0.id == item.window })
            let zone = try XCTUnwrap(TimeZone(identifier: source.time_zone))
            let window = try hours(source.hours).window(
                fileDay: try XCTUnwrap(ExportHoursDay(isoString: source.file_date)), timeZone: zone)
            XCTAssertEqual(window.isFinished(at: try date(item.now)), item.complete, item.window)
        }
    }

    func testConsecutiveWindowsNeitherOverlapNorLeaveAGap() throws {
        for item in try loadFixture().consecutive {
            let zone = try XCTUnwrap(TimeZone(identifier: item.time_zone))
            let model = try hours(item.hours)
            var day = try XCTUnwrap(ExportHoursDay(isoString: item.first_file_date))
            var previousEnd: Date?
            for _ in 0..<item.days {
                let window = model.window(fileDay: day, timeZone: zone)
                if let previousEnd { XCTAssertEqual(window.start, previousEnd, "\(item.id) \(day.isoString)") }
                previousEnd = window.end
                day = day.adding(days: 1)
            }
        }
    }

    func testRulesAndValidation() {
        XCTAssertNil(ExportHours(startMinute: -1, endMinute: 0))
        XCTAssertNil(ExportHours(startMinute: 0, endMinute: 1440))
        XCTAssertTrue(ExportHours(startMinute: 480, endMinute: 480)!.crossesMidnight)
        XCTAssertTrue(ExportHours(startMinute: 1320, endMinute: 360)!.crossesMidnight)
        XCTAssertFalse(ExportHours(startMinute: 360, endMinute: 1080)!.crossesMidnight)
        XCTAssertEqual(ExportHoursDay(isoString: "2024-02-29")?.adding(days: 1).isoString, "2024-03-01")
        XCTAssertNil(ExportHoursDay(isoString: "2026-02-30"))
        XCTAssertEqual(ExportHoursDay(year: 1970, month: 1, day: 1).epochDay, 0)
    }

    func testRejectsOutOfRangeStoredHours() {
        let json = #"{"startMinute":0,"endMinute":1500,"datedBy":"start"}"#.data(using: .utf8)!
        XCTAssertThrowsError(try JSONDecoder().decode(ExportHours.self, from: json))
    }

    func testAutomationWithoutHoursLoadsAndEncodesUnchanged() throws {
        var entry = ScheduledExportEntry(profileID: UUID())
        XCTAssertNil(entry.hours)
        let before = try JSONEncoder().encode(entry)
        XCTAssertFalse(String(decoding: before, as: UTF8.self).contains("hours"))
        // Saved by the current release: no `hours` key at all.
        let decoded = try JSONDecoder().decode(ScheduledExportEntry.self, from: before)
        XCTAssertNil(decoded.hours)
        XCTAssertEqual(decoded, entry)

        entry.hours = ExportHours(startMinute: 1320, endMinute: 360, datedBy: .end)
        let roundTrip = try JSONDecoder().decode(ScheduledExportEntry.self, from: JSONEncoder().encode(entry))
        XCTAssertEqual(roundTrip.hours, entry.hours)
    }
}
