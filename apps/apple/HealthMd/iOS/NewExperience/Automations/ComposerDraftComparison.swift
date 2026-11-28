#if os(iOS)
import Foundation

/// A bounded comparison of editor choices, with output copy supplied by the native localizer.
struct ComposerDraftComparison: Equatable {
    let request: String
    let expected: String

    static func project(
        before: ComposerDraft,
        after: ComposerDraft,
        metricID: String?,
        saved: ExportSettingsSnapshot
    ) -> Self? {
        guard before.fields.count <= 512, after.fields.count <= 512 else { return nil }
        var nativeKeys = Set(before.fields.keys)
        if let metricID { nativeKeys.insert(metricID) }
        guard nativeKeys.isSuperset(of: after.fields.keys) else { return nil }
        let keys = nativeKeys.sorted()
        func fields(_ draft: ComposerDraft) -> [[Any]] {
            keys.enumerated().compactMap { key, id in
                draft.fields[id].map { [key, $0] }
            }
        }

        let action = metricID.flatMap { keys.firstIndex(of: $0) }
        let savedChoice = metricID.map { saved.metricSelection.enabledMetricIDs.contains($0) }
            ?? saved.dailyNoteInjection.enabled
        let request: [Any] = [
            fields(before), before.note.map { $0 as Any } ?? NSNull(),
            action.map { $0 as Any } ?? NSNull(), savedChoice,
        ]
        let expected: [Any] = [fields(after), after.note.map { $0 as Any } ?? NSNull(), after.isEmpty]
        return encode(request, expected)
    }

    static func projectApplication(
        draft: ComposerDraft,
        saved: ExportSettingsSnapshot,
        effective: ExportSettingsSnapshot
    ) -> Self? {
        guard !draft.isEmpty, draft.fields.count <= 512 else { return nil }
        let keys = draft.fields.keys.sorted()
        let available = Set(HealthMetrics.all.filter {
            !$0.isPendingAppleApproval && $0.availability.isAvailableOnCurrentPlatform
        }.map(\.id))
        let staged: [[Any]] = keys.enumerated().compactMap { index, id in draft.fields[id].map { [index, $0] } }
        let current: [[Any]] = keys.enumerated().map { index, id in
            [index, saved.metricSelection.enabledMetricIDs.contains(id), available.contains(id)]
        }
        let applied: [[Any]] = keys.enumerated().map { index, id in
            [index, effective.metricSelection.enabledMetricIDs.contains(id)]
        }
        let request: [Any] = ["apply", staged, draft.note.map { $0 as Any } ?? NSNull(), current,
                              [saved.dailyNoteInjection.enabled, saved.dailyNoteInjection.dailyNotesOnly]]
        let expected: [Any] = [applied, [effective.dailyNoteInjection.enabled, effective.dailyNoteInjection.dailyNotesOnly]]
        return encode(request, expected)
    }

    static func projectOutput(
        metricCount: Int,
        availableMetricCount: Int,
        formats: [ExportFormat],
        formatLabels: [String],
        noteEnabled: Bool,
        metrics: String,
        noteUpdate: String,
        noteLeave: String,
        values: [AutomationSentence.Token: String],
        summary: Bool = false
    ) -> Self? {
        guard (summary || !formats.isEmpty), formats.count == formatLabels.count else { return nil }
        let rows = zip(formats, formatLabels).map { format, label -> [String] in
            let id: String = switch format {
            case .markdown: "markdown"
            case .obsidianBases: "obsidian_bases"
            case .json: "json"
            case .csv: "csv"
            }
            return [id, label]
        }
        let expected: [Any] = [AutomationSentence.Token.metrics, .formats, .note].map {
            values[$0].map { $0 as Any } ?? NSNull()
        }
        return encode([summary ? "summary-output" : "output", metricCount, availableMetricCount, rows, noteEnabled,
                       metrics, noteUpdate, noteLeave], expected)
    }

    static func projectRange(entry: ScheduledExportEntry?, displayedDays: Int, summary: Bool, displayedToday: Bool) -> Self? {
        let request: [Any] = [summary ? "summary-range" : "range", "apple", entry.map { $0.lookbackDays as Any } ?? NSNull(),
                              entry?.todayRefreshEnabled == true, entry?.includeToday == true]
        let kind = if displayedToday { "today" } else if displayedDays > 1 { "rolling" } else { "yesterday" }
        return encode(request, [kind, displayedDays])
    }

    static func projectTiming(entry: ScheduledExportEntry?, summary: Bool, native: AutomationSentence.When) -> Self? {
        let frame: [Any]? = entry.map {
            let custom = $0.frequency == .custom
            return [$0.preferredHour, $0.weekday, $0.isEnabled,
                    $0.todayRefreshEnabled ? $0.todayRefreshMinutes as Any : NSNull(),
                    $0.frequency.rawValue.lowercased(),
                    custom ? $0.customUnit.rawValue as Any : NSNull(), custom ? $0.customInterval as Any : NSNull()]
        }
        let kind: String
        let detail: Any
        let count: Any
        let emphasis: String
        switch native.timing {
        case .manual:
            (kind, detail, count, emphasis) = ("manual", NSNull(), NSNull(), "none")
        case let .daily(period):
            (kind, detail, count, emphasis) = ("daily", period.rawValue, NSNull(), "clock")
        case let .weekly(weekday):
            (kind, detail, count, emphasis) = ("weekly", weekday, NSNull(), "weekday")
        case let .custom(unit, interval):
            (kind, detail, count, emphasis) = ("custom", unit.rawValue, interval, "clock")
        case let .refresh(minutes):
            (kind, detail, count, emphasis) = ("refresh", minutes < 60 ? "minute" : "hour",
                                               minutes < 60 ? minutes : minutes / 60, "refresh-interval")
        }
        let nativeEmphasis = native.paused ? "paused" : native.emphasis?.isEmpty == false ? emphasis : "none"
        return encode(["timing", summary ? "summary" : "composer", "apple", frame.map { $0 as Any } ?? NSNull()],
                      [kind, native.paused, nativeEmphasis, detail, count])
    }

    enum TodayEdit {
        case refreshEnabled(Bool)
        case refreshInterval(Int)
        case includeToday(Bool)
    }

    static func todayPolicyFrame(_ entry: ScheduledExportEntry) -> [Any] {
        [entry.todayRefreshEnabled, entry.todayRefreshMinutes, entry.includeToday]
    }

    static func projectTodayEdit(before: ScheduledExportEntry, after: ScheduledExportEntry, edit: TodayEdit) -> Self? {
        let action: [Any] = switch edit {
        case .refreshEnabled(let value): ["refresh-enabled", value]
        case .refreshInterval(let value): ["refresh-interval", value]
        case .includeToday(let value): ["include-today", value]
        }
        return encode(["schedule-today-edit", todayPolicyFrame(before), action], todayPolicyFrame(after))
    }

    static func projectClockEdit(before: ScheduledExportEntry, after: ScheduledExportEntry, hour: Int, minute: Int) -> Self? {
        encode(["schedule-clock-edit", [before.preferredHour, before.preferredMinute], [hour, minute]],
               [after.preferredHour, after.preferredMinute])
    }

    static func projectWeekdayEdit(before: ScheduledExportEntry, after: ScheduledExportEntry, weekday: Int) -> Self? {
        let previous: [Any] = [before.frequency.rawValue.lowercased(), ExportSchedule.clampedWeekdayValue(before.weekday)]
        let result: [Any] = [after.frequency.rawValue.lowercased(), after.weekday]
        return encode(["schedule-weekday-edit", previous, weekday], result)
    }

    enum ScheduleEdit {
        case repeatChoice(ScheduleFrequency, Date)
        case interval(Int)
        case lookback(Int)
        case unit(ScheduleIntervalUnit)
        case start(Date)
    }

    static func scheduleEpochDay(_ date: Date, timeZone: TimeZone) -> Int? {
        let seconds = date.timeIntervalSince1970 + Double(timeZone.secondsFromGMT(for: date))
        let epochDay = floor(seconds / 86_400)
        guard epochDay >= -365_243_219_162, epochDay <= 365_241_780_471 else { return nil }
        return Int(epochDay)
    }

    static func projectScheduleEdit(
        before: ScheduledExportEntry,
        after: ScheduledExportEntry,
        edit: ScheduleEdit,
        timeZone: TimeZone
    ) -> Self? {
        func frame(_ entry: ScheduledExportEntry) -> [Any]? {
            guard let anchor = scheduleEpochDay(entry.customAnchorDate, timeZone: timeZone),
                  abs(Double(entry.customInterval)) < 9_007_199_254_740_992,
                  abs(Double(entry.lookbackDays)) < 9_007_199_254_740_992 else { return nil }
            return [entry.frequency.rawValue.lowercased(), entry.customInterval, entry.customUnit.rawValue, anchor, entry.lookbackDays]
        }

        guard let beforeFrame = frame(before), let afterFrame = frame(after) else { return nil }
        let action: [Any]
        switch edit {
        case let .repeatChoice(frequency, today):
            guard let today = scheduleEpochDay(today, timeZone: timeZone) else { return nil }
            action = ["repeat", frequency.rawValue.lowercased(), today]
        case let .interval(delta): action = ["interval", delta]
        case let .lookback(delta): action = ["lookback", delta]
        case let .unit(unit): action = ["unit", unit.rawValue]
        case let .start(date):
            guard let start = scheduleEpochDay(date, timeZone: timeZone) else { return nil }
            action = ["start", start]
        }
        return encode(["schedule-edit", "apple", beforeFrame, action], afterFrame)
    }

    private static func encode(_ request: [Any], _ expected: [Any]) -> Self? {
        guard let requestBytes = try? JSONSerialization.data(withJSONObject: request, options: [.withoutEscapingSlashes]),
              requestBytes.count <= 1024,
              let expectedBytes = try? JSONSerialization.data(withJSONObject: expected, options: [.withoutEscapingSlashes]) else { return nil }
        return Self(
            request: String(decoding: requestBytes, as: UTF8.self),
            expected: String(decoding: expectedBytes, as: UTF8.self)
        )
    }
}
#endif
