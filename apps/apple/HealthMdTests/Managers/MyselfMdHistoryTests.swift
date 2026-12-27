import XCTest
@testable import HealthMd

/// "Also send history" planning: which past days a myself.md connection sends,
/// newest first, matching the Output footnote.
final class MyselfMdHistoryTests: XCTestCase {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    private func date(_ ownerDate: String) -> Date {
        MyselfMdHistory.date(ownerDate, calendar: calendar)!.addingTimeInterval(12 * 3600)
    }

    func testRangesEndYesterdayAndCoverTheirDays() {
        let today = date("2026-03-01")
        XCTAssertNil(MyselfMdHistory.plan(range: .none, today: today, firstRecordDate: nil, serverEarliestDate: nil, calendar: calendar))
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .month, today: today, firstRecordDate: nil, serverEarliestDate: nil, calendar: calendar),
            .init(from: "2026-01-30", next: "2026-02-28")
        )
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .year, today: today, firstRecordDate: nil, serverEarliestDate: nil, calendar: calendar),
            .init(from: "2025-03-01", next: "2026-02-28")
        )
    }

    func testEverythingStartsAtTheFirstHealthRecordAndNeedsOne() {
        let today = date("2026-03-01")
        XCTAssertNil(MyselfMdHistory.plan(range: .everything, today: today, firstRecordDate: nil, serverEarliestDate: nil, calendar: calendar))
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .everything, today: today, firstRecordDate: date("2019-07-04"),
                                 serverEarliestDate: nil, calendar: calendar),
            .init(from: "2019-07-04", next: "2026-02-28")
        )
    }

    func testPlanIsClippedToTheFirstRecordAndThePlansEarliestDate() {
        let today = date("2026-03-01")
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .year, today: today, firstRecordDate: date("2026-02-20"),
                                 serverEarliestDate: nil, calendar: calendar)?.from,
            "2026-02-20"
        )
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .everything, today: today, firstRecordDate: date("2019-07-04"),
                                 serverEarliestDate: "2025-01-01", calendar: calendar)?.from,
            "2025-01-01"
        )
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .month, today: today, firstRecordDate: nil,
                                 serverEarliestDate: "not-a-date", calendar: calendar)?.from,
            "2026-01-30", "an unreadable earliest date is ignored"
        )
        XCTAssertEqual(
            MyselfMdHistory.plan(range: .month, today: today, firstRecordDate: date("2026-03-01"),
                                 serverEarliestDate: nil, calendar: calendar),
            .init(from: "2026-03-01", next: nil), "nothing before today to send"
        )
    }

    func testDaysGoNewestFirstWithinTheLimitAcrossMonthAndYearEnds() {
        XCTAssertEqual(
            MyselfMdHistory.days(next: "2026-01-02", from: "2025-12-30", limit: 10, calendar: calendar),
            ["2026-01-02", "2026-01-01", "2025-12-31", "2025-12-30"]
        )
        XCTAssertEqual(
            MyselfMdHistory.days(next: "2024-03-01", from: "2024-01-01", limit: 2, calendar: calendar),
            ["2024-03-01", "2024-02-29"]
        )
        XCTAssertEqual(MyselfMdHistory.next(after: "2026-01-01", from: "2025-12-30", calendar: calendar), "2025-12-31")
        XCTAssertNil(MyselfMdHistory.next(after: "2025-12-30", from: "2025-12-30", calendar: calendar))
        XCTAssertEqual(MyselfMdHistory.remainingDayCount(next: "2026-02-28", from: "2026-01-31", calendar: calendar), 29)
    }

    func testBackgroundRunsSendLessHistoryThanRunsFromTheApp() {
        XCTAssertEqual(MyselfMdHistory.daysPerRun(for: .scheduled), 31)
        XCTAssertEqual(MyselfMdHistory.daysPerRun(for: .automationApp), 31)
        XCTAssertEqual(MyselfMdHistory.daysPerRun(for: .manual), 366)
    }
}
