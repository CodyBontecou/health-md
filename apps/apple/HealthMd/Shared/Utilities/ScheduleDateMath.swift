import Foundation

/// Pure date-math utilities extracted from SchedulingManager (iOS+macOS).
/// Stateless and deterministic — all external state is passed in.
enum ScheduleDateMath {
    struct DueScheduledOccurrence: Equatable {
        let kind: ScheduledExportKind
        let fireDate: Date
    }

    /// Calculate the next scheduled run date given the current time and schedule.
    static func calculateNextRunDate(
        schedule: ExportSchedule,
        kind: ScheduledExportKind = .completedDay,
        now: Date,
        calendar: Calendar = .current
    ) -> Date? {
        switch kind {
        case .completedDay:
            return nextCompletedDayRunDate(schedule: schedule, now: now, calendar: calendar)
        case .todayRefresh:
            return nextTodayRefreshRunDate(schedule: schedule, now: now, calendar: calendar)
        }
    }

    /// When the schedule next runs at all: the earlier of its next completed-day
    /// export and, with Refresh today on, its next today-refresh slot. "Next run"
    /// labels use this so a 3-hourly refresh isn't reported as tomorrow's run.
    static func nextAnyRunDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar = .current
    ) -> Date? {
        [ScheduledExportKind.completedDay, .todayRefresh]
            .compactMap { calculateNextRunDate(schedule: schedule, kind: $0, now: now, calendar: calendar) }
            .min()
    }

    static func nextScheduledOccurrences(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar = .current
    ) -> [DueScheduledOccurrence] {
        ScheduledExportKind.allCases.compactMap { kind in
            calculateNextRunDate(schedule: schedule, kind: kind, now: now, calendar: calendar)
                .map { DueScheduledOccurrence(kind: kind, fireDate: $0) }
        }
        .sorted { $0.fireDate < $1.fireDate }
    }

    static func dueScheduledOccurrences(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar = .current
    ) -> [DueScheduledOccurrence] {
        ScheduledExportKind.allCases.compactMap { kind in
            guard let fireDate = latestScheduledOccurrenceDate(schedule: schedule, kind: kind, now: now, calendar: calendar),
                  shouldRunScheduledOccurrence(schedule: schedule, kind: kind, fireDate: fireDate, now: now, calendar: calendar)
            else { return nil }
            return DueScheduledOccurrence(kind: kind, fireDate: fireDate)
        }
        .sorted { $0.fireDate < $1.fireDate }
    }

    static func completedProfileExportDates(
        schedule: ExportSchedule,
        fireDate: Date,
        lastSuccess: Date?,
        calendar: Calendar
    ) -> [Date]? {
        if let lastSuccess, lastSuccess >= fireDate { return nil }
        let dates = completedDayExportDates(schedule: schedule, fireDate: fireDate, calendar: calendar)
        return dates.isEmpty ? nil : dates
    }

    /// Returns whether a scheduled occurrence is eligible to run now.
    /// Occurrences in the future are not due, and occurrences at/before the
    /// current schedule's enable timestamp predate the user's opt-in.
    static func shouldRunScheduledOccurrence(
        schedule: ExportSchedule,
        kind: ScheduledExportKind = .completedDay,
        fireDate: Date,
        now: Date,
        calendar: Calendar = .current
    ) -> Bool {
        guard schedule.isEnabled else { return false }
        guard fireDate <= now else { return false }

        if let enabledAt = schedule.enabledAt, fireDate <= enabledAt {
            return false
        }

        switch kind {
        case .completedDay:
            return isCompletedDayOccurrence(
                schedule: schedule,
                fireDate: fireDate,
                calendar: calendar
            )
        case .todayRefresh:
            guard schedule.todayRefreshEnabled else { return false }
            guard calendar.isDate(fireDate, inSameDayAs: now) else { return false }
            if let lastTodayRefreshDate = schedule.lastTodayRefreshDate, lastTodayRefreshDate >= fireDate {
                return false
            }
            return true
        }
    }

    /// Determine which dates need catch-up exports. Returns an array of dates
    /// (representing data days) that haven't been exported yet, bounded by:
    /// - The schedule's configured lookback window
    /// - The day after the last export's data day
    /// - Yesterday (today's data isn't complete yet)
    static func catchUpDatesNeeded(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar = .current
    ) -> [Date] {
        let today = calendar.startOfDay(for: now)
        guard let yesterday = calendar.date(byAdding: .day, value: -1, to: today) else { return [] }

        // Oldest date to look back to
        let lookbackDays = ExportSchedule.clampedLookbackDays(schedule.lookbackDays)
        guard let oldestDate = calendar.date(byAdding: .day, value: -lookbackDays, to: today) else { return [] }

        // Determine the start of the catch-up range
        let startDate: Date
        if let lastExport = schedule.lastExportDate {
            // A completed-day run on `lastExportDay` exported data through the
            // prior day, so the next unexported data day is `lastExportDay`
            // itself (the day the export ran). Catch-up therefore starts at
            // `lastExportDay`, not the day after it — otherwise the run day's
            // data is never exported and the following occurrence is skipped
            // as "nothing to catch up" (user report 2026-09-05: daily profile
            // schedules skipped every other day while manual exports worked).
            let lastExportDay = calendar.startOfDay(for: lastExport)

            // A run later today (or a projection from the future) already
            // covered yesterday's data: nothing to catch up.
            if lastExportDay > yesterday {
                return []
            }

            // Start from the last run day, bounded by the lookback window
            startDate = max(lastExportDay, oldestDate)
        } else {
            startDate = oldestDate
        }

        // Build the list of dates from startDate through yesterday
        var dates: [Date] = []
        var current = startDate
        while current <= yesterday {
            dates.append(current)
            guard let next = calendar.date(byAdding: .day, value: 1, to: current) else { break }
            current = next
        }

        return dates
    }

    /// Returns the data days covered by one completed-day scheduled occurrence.
    /// The scheduled fire date is the run day, so the export window is the
    /// configured lookback ending with the prior calendar day.
    static func scheduledExportDates(
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar = .current
    ) -> [Date] {
        completedDayExportDates(schedule: schedule, fireDate: fireDate, calendar: calendar)
    }

    static func exportDates(
        for kind: ScheduledExportKind,
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar = .current
    ) -> [Date] {
        switch kind {
        case .completedDay:
            return completedDayExportDates(schedule: schedule, fireDate: fireDate, calendar: calendar)
        case .todayRefresh:
            return [calendar.startOfDay(for: fireDate)]
        }
    }

    /// Returns the scheduled occurrence that should be considered due at `now`.
    /// If today's preferred time has not arrived, this returns the previous
    /// frequency interval. BGTaskScheduler does not tell us the exact fire date,
    /// so this gives background and HealthKit triggers a stable occurrence key.
    static func latestScheduledOccurrenceDate(
        schedule: ExportSchedule,
        kind: ScheduledExportKind = .completedDay,
        now: Date,
        calendar: Calendar = .current
    ) -> Date? {
        switch kind {
        case .completedDay:
            return latestCompletedDayOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        case .todayRefresh:
            return latestTodayRefreshOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        }
    }

    private static func nextCompletedDayRunDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        if schedule.frequency == .custom {
            return nextCustomCompletedDayRunDate(schedule: schedule, now: now, calendar: calendar)
        }
        if schedule.frequency == .weekly {
            return nextWeeklyCompletedDayRunDate(schedule: schedule, now: now, calendar: calendar)
        }

        guard let scheduled = dailyPreferredTime(schedule: schedule, now: now, calendar: calendar) else { return nil }

        if scheduled > now {
            return scheduled
        }

        // Preferred time already passed — advance by frequency
        switch schedule.frequency {
        case .daily:
            return calendar.date(byAdding: .day, value: 1, to: scheduled)
        case .weekly, .custom:
            return nil
        }
    }

    private static func nextTodayRefreshRunDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        guard schedule.isEnabled, schedule.todayRefreshEnabled else { return nil }

        let today = calendar.startOfDay(for: now)
        if let next = todayRefreshSlots(schedule: schedule, day: today, calendar: calendar).first(where: { $0 > now }) {
            return next
        }

        return tomorrowAtRefreshTime(schedule: schedule, today: today, calendar: calendar)
    }

    private static func tomorrowAtRefreshTime(schedule: ExportSchedule, today: Date, calendar: Calendar) -> Date? {
        guard let tomorrow = calendar.date(byAdding: .day, value: 1, to: today) else { return nil }
        var components = calendar.dateComponents([.year, .month, .day], from: tomorrow)
        components.hour = schedule.preferredHour
        components.minute = schedule.preferredMinute
        components.second = 0
        return calendar.date(from: components)
    }

    private static func completedDayExportDates(
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar
    ) -> [Date] {
        let fireDay = calendar.startOfDay(for: fireDate)
        let lookbackDays = ExportSchedule.clampedLookbackDays(schedule.lookbackDays)

        // Include Today adds the fire day to the window. The start stays put, so the next
        // run still re-exports this run's partial day once that day has ended.
        guard let startDate = calendar.date(byAdding: .day, value: -lookbackDays, to: fireDay),
              let endDate = calendar.date(byAdding: .day, value: schedule.includeToday ? 0 : -1, to: fireDay)
        else {
            return []
        }

        var dates: [Date] = []
        var current = startDate
        while current <= endDate {
            dates.append(current)
            guard let next = calendar.date(byAdding: .day, value: 1, to: current) else { break }
            current = next
        }
        return dates
    }

    private static func latestCompletedDayOccurrenceDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        if schedule.frequency == .custom {
            return latestCustomCompletedDayOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        }
        if schedule.frequency == .weekly {
            return latestWeeklyCompletedDayOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        }

        guard let todayAtPreferredTime = dailyPreferredTime(schedule: schedule, now: now, calendar: calendar)
        else { return nil }

        if todayAtPreferredTime <= now {
            return todayAtPreferredTime
        }

        switch schedule.frequency {
        case .daily:
            return calendar.date(byAdding: .day, value: -1, to: todayAtPreferredTime)
        case .weekly, .custom:
            return nil
        }
    }

    private static func dailyPreferredTime(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        var components = calendar.dateComponents([.year, .month, .day], from: now)
        components.hour = schedule.preferredHour
        components.minute = schedule.preferredMinute
        components.second = 0
        return calendar.date(from: components)
    }

    private static func nextWeeklyCompletedDayRunDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        let today = calendar.startOfDay(for: now)
        let currentWeekday = isoWeekday(for: today, calendar: calendar)
        let targetWeekday = clampedISOWeekday(schedule.weekday)
        var daysForward = (targetWeekday - currentWeekday + 7) % 7

        guard var candidateDay = calendar.date(byAdding: .day, value: daysForward, to: today),
              var candidate = preferredTime(on: candidateDay, schedule: schedule, calendar: calendar)
        else { return nil }

        if candidate <= now {
            daysForward += 7
            guard let nextDay = calendar.date(byAdding: .day, value: daysForward, to: today),
                  let next = preferredTime(on: nextDay, schedule: schedule, calendar: calendar)
            else { return nil }
            candidateDay = nextDay
            candidate = next
        }

        return candidateDay >= today ? candidate : nil
    }

    private static func latestWeeklyCompletedDayOccurrenceDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        let today = calendar.startOfDay(for: now)
        let currentWeekday = isoWeekday(for: today, calendar: calendar)
        let targetWeekday = clampedISOWeekday(schedule.weekday)
        var daysBackward = (currentWeekday - targetWeekday + 7) % 7

        guard var candidateDay = calendar.date(byAdding: .day, value: -daysBackward, to: today),
              var candidate = preferredTime(on: candidateDay, schedule: schedule, calendar: calendar)
        else { return nil }

        if candidate > now {
            daysBackward += 7
            guard let previousDay = calendar.date(byAdding: .day, value: -daysBackward, to: today),
                  let previous = preferredTime(on: previousDay, schedule: schedule, calendar: calendar)
            else { return nil }
            candidateDay = previousDay
            candidate = previous
        }

        return candidateDay <= today ? candidate : nil
    }

    private static func nextCustomCompletedDayRunDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        let interval = ExportSchedule.clampedCustomInterval(schedule.customInterval)

        switch schedule.customUnit {
        case .day, .week:
            let dayStride = interval * (schedule.customUnit == .week ? 7 : 1)
            let anchorDay = calendar.startOfDay(for: schedule.customAnchorDate)
            let today = calendar.startOfDay(for: now)

            let candidateDay: Date
            if today < anchorDay {
                candidateDay = anchorDay
            } else {
                let elapsedDays = calendar.dateComponents([.day], from: anchorDay, to: today).day ?? 0
                let elapsedIntervals = elapsedDays / dayStride
                guard let day = calendar.date(
                    byAdding: .day,
                    value: elapsedIntervals * dayStride,
                    to: anchorDay
                ) else { return nil }
                candidateDay = day
            }

            guard let candidate = preferredTime(on: candidateDay, schedule: schedule, calendar: calendar) else {
                return nil
            }
            if candidate > now { return candidate }

            guard let nextDay = calendar.date(byAdding: .day, value: dayStride, to: candidateDay) else {
                return nil
            }
            return preferredTime(on: nextDay, schedule: schedule, calendar: calendar)

        case .month:
            guard let anchorMonth = startOfMonth(for: schedule.customAnchorDate, calendar: calendar),
                  let currentMonth = startOfMonth(for: now, calendar: calendar)
            else { return nil }

            let elapsedMonths = calendar.dateComponents([.month], from: anchorMonth, to: currentMonth).month ?? 0
            let candidateOffset = elapsedMonths < 0 ? 0 : (elapsedMonths / interval) * interval
            guard let candidate = customMonthOccurrence(
                schedule: schedule,
                monthOffset: candidateOffset,
                calendar: calendar
            ) else { return nil }

            if candidate > now { return candidate }
            return customMonthOccurrence(
                schedule: schedule,
                monthOffset: candidateOffset + interval,
                calendar: calendar
            )
        }
    }

    private static func latestCustomCompletedDayOccurrenceDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        let interval = ExportSchedule.clampedCustomInterval(schedule.customInterval)

        switch schedule.customUnit {
        case .day, .week:
            let dayStride = interval * (schedule.customUnit == .week ? 7 : 1)
            let anchorDay = calendar.startOfDay(for: schedule.customAnchorDate)
            let today = calendar.startOfDay(for: now)
            guard today >= anchorDay else { return nil }

            let elapsedDays = calendar.dateComponents([.day], from: anchorDay, to: today).day ?? 0
            var offset = (elapsedDays / dayStride) * dayStride
            guard var candidateDay = calendar.date(byAdding: .day, value: offset, to: anchorDay),
                  var candidate = preferredTime(on: candidateDay, schedule: schedule, calendar: calendar)
            else { return nil }

            if candidate > now {
                offset -= dayStride
                guard offset >= 0,
                      let previousDay = calendar.date(byAdding: .day, value: offset, to: anchorDay),
                      let previous = preferredTime(on: previousDay, schedule: schedule, calendar: calendar)
                else { return nil }
                candidateDay = previousDay
                candidate = previous
            }

            return candidateDay >= anchorDay ? candidate : nil

        case .month:
            guard let anchorMonth = startOfMonth(for: schedule.customAnchorDate, calendar: calendar),
                  let currentMonth = startOfMonth(for: now, calendar: calendar)
            else { return nil }

            let elapsedMonths = calendar.dateComponents([.month], from: anchorMonth, to: currentMonth).month ?? 0
            guard elapsedMonths >= 0 else { return nil }

            var candidateOffset = (elapsedMonths / interval) * interval
            guard var candidate = customMonthOccurrence(
                schedule: schedule,
                monthOffset: candidateOffset,
                calendar: calendar
            ) else { return nil }

            if candidate > now {
                candidateOffset -= interval
                guard candidateOffset >= 0,
                      let previous = customMonthOccurrence(
                        schedule: schedule,
                        monthOffset: candidateOffset,
                        calendar: calendar
                      )
                else { return nil }
                candidate = previous
            }

            return candidate
        }
    }

    private static func isCompletedDayOccurrence(
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar
    ) -> Bool {
        switch schedule.frequency {
        case .daily:
            return true
        case .weekly:
            return isoWeekday(for: fireDate, calendar: calendar) == clampedISOWeekday(schedule.weekday)
        case .custom:
            break
        }

        let interval = ExportSchedule.clampedCustomInterval(schedule.customInterval)
        let anchorDay = calendar.startOfDay(for: schedule.customAnchorDate)
        let fireDay = calendar.startOfDay(for: fireDate)
        guard fireDay >= anchorDay else { return false }

        switch schedule.customUnit {
        case .day, .week:
            let dayStride = interval * (schedule.customUnit == .week ? 7 : 1)
            guard let elapsedDays = calendar.dateComponents([.day], from: anchorDay, to: fireDay).day else {
                return false
            }
            return elapsedDays.isMultiple(of: dayStride)

        case .month:
            guard let anchorMonth = startOfMonth(for: anchorDay, calendar: calendar),
                  let fireMonth = startOfMonth(for: fireDay, calendar: calendar),
                  let elapsedMonths = calendar.dateComponents([.month], from: anchorMonth, to: fireMonth).month,
                  elapsedMonths >= 0,
                  elapsedMonths.isMultiple(of: interval),
                  let occurrence = customMonthOccurrence(
                    schedule: schedule,
                    monthOffset: elapsedMonths,
                    calendar: calendar
                  )
            else { return false }
            return calendar.isDate(occurrence, inSameDayAs: fireDate)
        }
    }

    private static func clampedISOWeekday(_ weekday: Int) -> Int {
        min(max(weekday, 1), 7)
    }

    private static func isoWeekday(for date: Date, calendar: Calendar) -> Int {
        let calendarWeekday = calendar.component(.weekday, from: date)
        return calendarWeekday == 1 ? 7 : calendarWeekday - 1
    }

    private static func customMonthOccurrence(
        schedule: ExportSchedule,
        monthOffset: Int,
        calendar: Calendar
    ) -> Date? {
        guard monthOffset >= 0,
              let anchorMonth = startOfMonth(for: schedule.customAnchorDate, calendar: calendar),
              let targetMonth = calendar.date(byAdding: .month, value: monthOffset, to: anchorMonth),
              let validDays = calendar.range(of: .day, in: .month, for: targetMonth)
        else { return nil }

        let anchorDay = calendar.component(.day, from: schedule.customAnchorDate)
        let targetDay = min(anchorDay, validDays.count)
        var components = calendar.dateComponents([.era, .year, .month], from: targetMonth)
        components.day = targetDay
        components.hour = schedule.preferredHour
        components.minute = schedule.preferredMinute
        components.second = 0
        return calendar.date(from: components)
    }

    private static func startOfMonth(for date: Date, calendar: Calendar) -> Date? {
        var components = calendar.dateComponents([.era, .year, .month], from: date)
        components.day = 1
        components.hour = 0
        components.minute = 0
        components.second = 0
        return calendar.date(from: components)
    }

    private static func preferredTime(
        on day: Date,
        schedule: ExportSchedule,
        calendar: Calendar
    ) -> Date? {
        var components = calendar.dateComponents([.era, .year, .month, .day], from: day)
        components.hour = schedule.preferredHour
        components.minute = schedule.preferredMinute
        components.second = 0
        return calendar.date(from: components)
    }

    private static func todayRefreshSlots(
        schedule: ExportSchedule,
        day: Date,
        calendar: Calendar
    ) -> [Date] {
        // Gap normalization can resolve two civil slots to the same instant.
        Array(Set(resolveTodayRefreshSlots(schedule: schedule, day: day, calendar: calendar).compactMap { $0 })).sorted()
    }

    private static func resolveTodayRefreshSlots(
        schedule: ExportSchedule,
        day: Date,
        calendar: Calendar
    ) -> [Date?] {
        let start = calendar.startOfDay(for: day)
        let interval = schedule.todayRefreshMinutes
        guard ExportSchedule.todayRefreshMinuteOptions.contains(interval) else { return [] }
        let firstMinute = schedule.preferredHour * 60 + schedule.preferredMinute
        return stride(from: firstMinute, to: 1440, by: interval).map { minute -> Date? in
            guard let slot = calendar.nextDate(
                after: start.addingTimeInterval(-1),
                matching: DateComponents(hour: minute / 60, minute: minute % 60, second: 0),
                matchingPolicy: .nextTimePreservingSmallerComponents,
                repeatedTimePolicy: .first,
                direction: .forward
            ), calendar.isDate(slot, inSameDayAs: start) else { return nil }
            return slot
        }
    }

    private static func latestTodayRefreshOccurrenceDate(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar
    ) -> Date? {
        guard schedule.isEnabled, schedule.todayRefreshEnabled else { return nil }

        return todayRefreshSlots(schedule: schedule, day: now, calendar: calendar).last(where: { $0 <= now })
    }

    #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER
    static func exportWindowComparison(
        kind: ScheduledExportKind,
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar,
        observed: [Date]
    ) -> (request: [Any], expected: [Double])? {
        let fireDay = calendar.startOfDay(for: fireDate)
        let expected = observed.map(comparisonMilliseconds)
        if kind == .todayRefresh {
            return (["apple-export-window", "today-refresh", comparisonMilliseconds(fireDay)], expected)
        }
        let lookback = ExportSchedule.clampedLookbackDays(schedule.lookbackDays)
        let oldest = calendar.date(byAdding: .day, value: -lookback, to: fireDay)
        let previous = calendar.date(byAdding: .day, value: -1, to: fireDay)
        let today = calendar.date(byAdding: .day, value: 0, to: fireDay)
        let latest = [previous, today].compactMap { $0 }.max()
        guard let days = comparisonDays(from: oldest, through: latest, calendar: calendar) else { return nil }
        let request: [Any] = ["apple-export-window", "completed-day", comparisonOptionalDay(oldest),
                              comparisonOptionalDay(previous), comparisonOptionalDay(today), schedule.includeToday, days]
        return (request, expected)
    }

    static func catchUpWindowComparison(
        oldest: Date,
        newest: Date,
        covered: Date,
        nextAfterCovered: Date?,
        calendar: Calendar,
        observed: [Date]
    ) -> (request: [Any], expected: [Double])? {
        var oldestDays: [Double] = []
        var nextDays: [Double] = []
        if covered < newest {
            guard let first = comparisonDays(from: oldest, through: newest, calendar: calendar) else { return nil }
            oldestDays = first
            // The next date can precede the window by years. Only resolve successors inside the window.
            if let nextAfterCovered, nextAfterCovered > oldest {
                guard let second = comparisonDays(from: nextAfterCovered, through: newest, calendar: calendar) else { return nil }
                nextDays = second
            }
        }
        let request: [Any] = ["apple-export-window", "catch-up", comparisonMilliseconds(oldest),
                              comparisonMilliseconds(newest), comparisonMilliseconds(covered),
                              comparisonOptionalDay(nextAfterCovered), oldestDays, nextDays]
        return (request, observed.map(comparisonMilliseconds))
    }

    private static func comparisonMilliseconds(_ date: Date) -> Double {
        date.timeIntervalSince1970 * 1000
    }

    private static func comparisonOptionalDay(_ date: Date?) -> Any {
        date.map { comparisonMilliseconds($0) as Any } ?? NSNull()
    }

    private static func comparisonDays(from start: Date?, through end: Date?, calendar: Calendar) -> [Double]? {
        guard var day = start, let end else { return [] }
        var days: [Double] = []
        while day <= end {
            guard days.count < 32 else { return nil }
            days.append(comparisonMilliseconds(day))
            guard let next = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            guard next > day else { return nil }
            day = next
        }
        return days
    }

    /// Foundation resolves the requested candidate dates without selecting the winning boundary.
    static func cadenceComparison(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        observedNext: Date?
    ) -> (request: [Any], expected: [Any])? {
        func milliseconds(_ date: Date?) -> Any {
            date.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull()
        }
        func row(_ offset: Int, _ instant: Date?, admitted: Bool = true) -> [Any] {
            [offset, milliseconds(instant), admitted]
        }
        let today = calendar.startOfDay(for: now)
        let basis: [Any]
        let candidates: [[Any]]
        switch schedule.frequency {
        case .daily:
            let primary = dailyPreferredTime(schedule: schedule, now: now, calendar: calendar)
            basis = ["daily"]
            candidates = [
                row(-1, primary.flatMap { calendar.date(byAdding: .day, value: -1, to: $0) }),
                row(0, primary),
                row(0, primary),
                row(1, primary.flatMap { calendar.date(byAdding: .day, value: 1, to: $0) }),
            ]
        case .weekly:
            let current = isoWeekday(for: today, calendar: calendar)
            let target = clampedISOWeekday(schedule.weekday)
            let backward = -((current - target + 7) % 7)
            let forward = (target - current + 7) % 7
            basis = ["weekly", current, target]
            func candidate(_ offset: Int, future: Bool) -> [Any] {
                let day = calendar.date(byAdding: .day, value: offset, to: today)
                let instant = day.flatMap { preferredTime(on: $0, schedule: schedule, calendar: calendar) }
                let admitted = day.map { future ? $0 >= today : $0 <= today } ?? false
                return row(offset, instant, admitted: admitted)
            }
            candidates = [candidate(backward - 7, future: false), candidate(backward, future: false),
                          candidate(forward, future: true), candidate(forward + 7, future: true)]
        case .custom:
            let interval = ExportSchedule.clampedCustomInterval(schedule.customInterval)
            switch schedule.customUnit {
            case .day, .week:
                let stride = interval * (schedule.customUnit == .week ? 7 : 1)
                let anchor = calendar.startOfDay(for: schedule.customAnchorDate)
                let beforeAnchor = today < anchor
                let elapsed = calendar.dateComponents([.day], from: anchor, to: today).day ?? 0
                let offset = beforeAnchor ? 0 : (elapsed / stride) * stride
                let day = beforeAnchor ? anchor : calendar.date(byAdding: .day, value: offset, to: anchor)
                let preceding = offset >= stride ? calendar.date(byAdding: .day, value: offset - stride, to: anchor) : nil
                // The incumbent advances from the resolved day, which can differ from advancing the original anchor.
                let following = day.flatMap { calendar.date(byAdding: .day, value: stride, to: $0) }
                func candidate(_ offset: Int, _ day: Date?, latest: Bool) -> [Any] {
                    let instant = day.flatMap { preferredTime(on: $0, schedule: schedule, calendar: calendar) }
                    return row(offset, instant, admitted: !latest || day.map { $0 >= anchor } == true)
                }
                basis = ["custom", elapsed, stride, beforeAnchor]
                candidates = [candidate(offset - stride, preceding, latest: true), candidate(offset, day, latest: true),
                              candidate(offset, day, latest: false), candidate(offset + stride, following, latest: false)]
            case .month:
                guard let anchor = startOfMonth(for: schedule.customAnchorDate, calendar: calendar),
                      let current = startOfMonth(for: now, calendar: calendar) else { return nil }
                let elapsed = calendar.dateComponents([.month], from: anchor, to: current).month ?? 0
                let offset = elapsed < 0 ? 0 : (elapsed / interval) * interval
                func candidate(_ offset: Int) -> [Any] {
                    row(offset, customMonthOccurrence(schedule: schedule, monthOffset: offset, calendar: calendar))
                }
                basis = ["custom", elapsed, interval, elapsed < 0]
                candidates = [candidate(offset - interval), candidate(offset), candidate(offset), candidate(offset + interval)]
            }
        }
        let latest = latestCompletedDayOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        return (["apple-scheduled-cadence", milliseconds(now), basis, candidates],
                [milliseconds(latest), milliseconds(observedNext)])
    }

    enum DueComparisonScope {
        case legacy
        case profile(lastSuccess: Date?)
    }

    static func dueComparison(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        scope: DueComparisonScope,
        observed: [DueScheduledOccurrence]
    ) -> (request: [Any], expected: [[Any]]) {
        func milliseconds(_ date: Date?) -> Any {
            date.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull()
        }
        let completed = latestCompletedDayOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        let refresh = latestTodayRefreshOccurrenceDate(schedule: schedule, now: now, calendar: calendar)
        let mode: String
        let lastCompleted: Date?
        switch scope {
        case .legacy:
            mode = "legacy"
            lastCompleted = nil
        case .profile(let lastSuccess):
            mode = "profile"
            lastCompleted = lastSuccess
        }
        let completedFrame: Any = completed.map { fireDate -> [Any] in
            [
                milliseconds(fireDate),
                isCompletedDayOccurrence(schedule: schedule, fireDate: fireDate, calendar: calendar),
                !completedDayExportDates(schedule: schedule, fireDate: fireDate, calendar: calendar).isEmpty,
            ]
        } as Any? ?? NSNull()
        let refreshFrame: Any = refresh.map { fireDate -> [Any] in
            [milliseconds(fireDate), calendar.isDate(fireDate, inSameDayAs: now)]
        } as Any? ?? NSNull()
        return (
            ["apple-scheduled-due", mode, schedule.isEnabled, schedule.todayRefreshEnabled,
             milliseconds(now), milliseconds(schedule.enabledAt), milliseconds(lastCompleted),
             milliseconds(schedule.lastTodayRefreshDate), completedFrame, refreshFrame],
            observed.map { [$0.kind.rawValue, milliseconds($0.fireDate)] }
        )
    }

    enum TodayRefreshObservation {
        case next([DueScheduledOccurrence])
        case due([DueScheduledOccurrence])
    }

    /// Uncompacted native calendar slots for the sealed synthetic comparison.
    static func todayRefreshComparison(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        observed: TodayRefreshObservation? = nil
    ) -> (request: [Any], expected: [Any])? {
        guard schedule.isEnabled, schedule.todayRefreshEnabled,
              (0...23).contains(schedule.preferredHour), (0...59).contains(schedule.preferredMinute),
              ExportSchedule.todayRefreshMinuteOptions.contains(schedule.todayRefreshMinutes) else { return nil }
        func milliseconds(_ date: Date?) -> Any {
            date.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull()
        }
        let today = calendar.startOfDay(for: now)
        let raws = resolveTodayRefreshSlots(schedule: schedule, day: today, calendar: calendar)
        let tomorrow = tomorrowAtRefreshTime(schedule: schedule, today: today, calendar: calendar)
        func refreshDate(in occurrences: [DueScheduledOccurrence]) -> Date? {
            occurrences.first { $0.kind == .todayRefresh }?.fireDate
        }
        let next: Date?
        let due: Date?
        switch observed {
        case .next(let occurrences):
            next = refreshDate(in: occurrences)
            due = refreshDate(in: dueScheduledOccurrences(schedule: schedule, now: now, calendar: calendar))
        case .due(let occurrences):
            next = refreshDate(in: nextScheduledOccurrences(schedule: schedule, now: now, calendar: calendar))
            due = refreshDate(in: occurrences)
        case nil:
            next = refreshDate(in: nextScheduledOccurrences(schedule: schedule, now: now, calendar: calendar))
            due = refreshDate(in: dueScheduledOccurrences(schedule: schedule, now: now, calendar: calendar))
        }
        let input: [Any] = [milliseconds(now), schedule.preferredHour * 60 + schedule.preferredMinute,
                            schedule.todayRefreshMinutes, schedule.isEnabled, schedule.todayRefreshEnabled,
                            milliseconds(schedule.enabledAt), milliseconds(schedule.lastTodayRefreshDate)]
        return (["refresh-occurrence", input, raws.map(milliseconds), milliseconds(tomorrow)],
                [milliseconds(next), milliseconds(due)])
    }
    #endif
}
