import Foundation

/// The hours of the day an automation's export covers. `nil` where an automation stores
/// `ExportHours?` means All day (midnight to midnight), exactly as before.
///
/// Contract: `packages/contracts/export-hours/v1/contract.md`. The same start and end is a full
/// 24 hours; an end earlier than the start falls on the next day.
struct ExportHours: Codable, Equatable, Hashable, Sendable {
    /// Which day's date names the exported file.
    enum DatedBy: String, Codable, Sendable {
        case start
        case end
    }

    /// Minutes after local midnight, `0...1439`.
    let startMinute: Int
    let endMinute: Int
    let datedBy: DatedBy

    static let minutesPerDay = 1440

    /// Nil when either bound is outside `0...1439`.
    init?(startMinute: Int, endMinute: Int, datedBy: DatedBy = .start) {
        guard (0..<Self.minutesPerDay).contains(startMinute),
              (0..<Self.minutesPerDay).contains(endMinute) else { return nil }
        self.startMinute = startMinute
        self.endMinute = endMinute
        self.datedBy = datedBy
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let start = try c.decode(Int.self, forKey: .startMinute)
        let end = try c.decode(Int.self, forKey: .endMinute)
        let datedBy = try c.decode(DatedBy.self, forKey: .datedBy)
        guard let value = ExportHours(startMinute: start, endMinute: end, datedBy: datedBy) else {
            throw DecodingError.dataCorruptedError(
                forKey: .startMinute, in: c, debugDescription: "Export hours must be within 0...1439 minutes")
        }
        self = value
    }

    private enum CodingKeys: String, CodingKey { case startMinute, endMinute, datedBy }

    /// True when the window runs past midnight into the next day (including a full 24 hours).
    var crossesMidnight: Bool { endMinute <= startMinute }

    /// The exact window for the file named by `fileDay` in `timeZone`.
    func window(fileDay: ExportHoursDay, timeZone: TimeZone) -> ExportHoursWindow {
        let firstDay: ExportHoursDay
        switch datedBy {
        case .start: firstDay = fileDay
        case .end: firstDay = crossesMidnight ? fileDay.adding(days: -1) : fileDay
        }
        let lastDay = crossesMidnight ? firstDay.adding(days: 1) : firstDay
        return ExportHoursWindow(
            start: Self.instant(day: firstDay, minute: startMinute, in: timeZone),
            end: Self.instant(day: lastDay, minute: endMinute, in: timeZone))
    }

    /// Local wall time to instant. A time inside a spring-forward gap moves forward by the gap's
    /// length; a repeated time takes its first occurrence.
    static func instant(day: ExportHoursDay, minute: Int, in timeZone: TimeZone) -> Date {
        let local = Double(day.epochDay * 86_400 + minute * 60)  // wall clock read as UTC
        func offset(at seconds: Double) -> Double {
            Double(timeZone.secondsFromGMT(for: Date(timeIntervalSince1970: seconds)))
        }
        let before = offset(at: local - 86_400)
        let after = offset(at: local + 86_400)
        let candidates = [local - before, local - after]
        let valid = candidates.filter { offset(at: $0) == local - $0 }
        return Date(timeIntervalSince1970: valid.min() ?? candidates[0])
    }
}

/// A civil calendar date, independent of any time zone.
struct ExportHoursDay: Equatable, Hashable, Comparable, Sendable {
    /// Days since 1970-01-01.
    let epochDay: Int

    init(epochDay: Int) { self.epochDay = epochDay }

    init(year: Int, month: Int, day: Int) {
        // Howard Hinnant's days_from_civil.
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        epochDay = era * 146_097 + doe - 719_468
    }

    /// Parses `YYYY-MM-DD`.
    init?(isoString: String) {
        let parts = isoString.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              (1...12).contains(m), (1...31).contains(d) else { return nil }
        let day = ExportHoursDay(year: y, month: m, day: d)
        guard day.isoString == isoString else { return nil }
        self = day
    }

    var isoString: String {
        let z = epochDay + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = doy - (153 * mp + 2) / 5 + 1
        let month = mp < 10 ? mp + 3 : mp - 9
        let year = yoe + era * 400 + (month <= 2 ? 1 : 0)
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    func adding(days: Int) -> ExportHoursDay { ExportHoursDay(epochDay: epochDay + days) }

    static func < (lhs: ExportHoursDay, rhs: ExportHoursDay) -> Bool { lhs.epochDay < rhs.epochDay }
}

/// A resolved half-open window `[start, end)`.
struct ExportHoursWindow: Equatable, Sendable {
    let start: Date
    let end: Date

    var duration: TimeInterval { end.timeIntervalSince(start) }

    /// Finished once the capture time is at or after the end.
    func isFinished(at now: Date) -> Bool { now >= end }
}
