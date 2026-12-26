import Foundation

/// "Also send history" (myself.md app API, History backfill): which past days
/// a connection still has to send, and in what order.
///
/// The plan is a contiguous range of owner dates kept on the connection record:
/// `from` (the oldest day the chosen history covers) and `next` (the newest day
/// still to send). Runs send newest first, one day at a time, and move `next`
/// back after each day, so recent data lands first, a run that stops (storage
/// full, signed out, out of background time) resumes where it stopped, and
/// nothing is sent twice on purpose.
nonisolated enum MyselfMdHistory {
    /// History days one run sends at most. Scheduled and automation-app runs
    /// usually run in the background, where iOS allows little time; a run
    /// started from the app sends more. Later runs continue.
    static let backgroundDaysPerRun = 31
    static let foregroundDaysPerRun = 366

    static func daysPerRun(for trigger: AutomationRunTrigger) -> Int {
        trigger == .manual ? foregroundDaysPerRun : backgroundDaysPerRun
    }

    struct Plan: Equatable, Sendable {
        /// Oldest owner date the chosen history covers.
        let from: String
        /// Newest owner date still to send; nil when nothing is left.
        let next: String?
    }

    /// The history the first run adds, matching the Output footnote: `range`
    /// days ending yesterday ("Everything": back to the first Health record).
    /// Never older than the first record of the selected metrics (older days
    /// are empty) or the plan's `backfill.earliest_date`. Nil when the range is
    /// None, or Everything without a known first record.
    static func plan(
        range: MyselfMdHistoryRange,
        today: Date,
        firstRecordDate: Date?,
        serverEarliestDate: String?,
        calendar: Calendar
    ) -> Plan? {
        let yesterday = dayString(calendar.date(byAdding: .day, value: -1, to: today) ?? today, calendar: calendar)
        var from: String
        switch range.lookbackDays {
        case .some(0):
            return nil
        case .some(let days):
            from = adding(-(days - 1), to: yesterday, calendar: calendar)
        case .none:
            guard let firstRecordDate else { return nil }
            from = dayString(firstRecordDate, calendar: calendar)
        }
        if let firstRecordDate {
            from = max(from, dayString(firstRecordDate, calendar: calendar))
        }
        if let serverEarliestDate, isOwnerDate(serverEarliestDate) {
            from = max(from, serverEarliestDate)
        }
        return Plan(from: from, next: yesterday >= from ? yesterday : nil)
    }

    /// Up to `limit` days to send, newest first, from `next` back to `from`.
    static func days(next: String, from: String, limit: Int, calendar: Calendar) -> [String] {
        var result: [String] = []
        var day = next
        while day >= from, result.count < limit {
            result.append(day)
            day = adding(-1, to: day, calendar: calendar)
        }
        return result
    }

    /// The cursor after `day` was sent: the day before it, or nil when done.
    static func next(after day: String, from: String, calendar: Calendar) -> String? {
        let previous = adding(-1, to: day, calendar: calendar)
        return previous >= from ? previous : nil
    }

    /// Days left to send, inclusive.
    static func remainingDayCount(next: String, from: String, calendar: Calendar) -> Int {
        guard let newest = date(next, calendar: calendar), let oldest = date(from, calendar: calendar),
              newest >= oldest else { return 0 }
        return (calendar.dateComponents([.day], from: oldest, to: newest).day ?? 0) + 1
    }

    // MARK: Owner dates (YYYY-MM-DD in the export time zone)

    static func dayString(_ date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func date(_ ownerDate: String, calendar: Calendar) -> Date? {
        let parts = ownerDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, isOwnerDate(ownerDate) else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func adding(_ days: Int, to ownerDate: String, calendar: Calendar) -> String {
        guard let date = date(ownerDate, calendar: calendar),
              let moved = calendar.date(byAdding: .day, value: days, to: date) else { return ownerDate }
        return dayString(moved, calendar: calendar)
    }

    private static func isOwnerDate(_ value: String) -> Bool {
        value.count == 10 && value.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil
    }
}
