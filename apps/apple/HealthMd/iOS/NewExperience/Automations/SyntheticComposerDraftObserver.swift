#if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
import Foundation
import OSLog

@MainActor
enum SyntheticComposerDraftObserver {
    private static let enabled = TestMode.isUITesting
        && ProcessInfo.processInfo.environment["HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_SHADOW"] == "YES"
        && Bundle.main.url(forResource: "healthmd-automation-composer-draft.ios", withExtension: "js") != nil
    private static let log = Logger(subsystem: "com.healthmd", category: "ComposerDraftShadow")
    enum Phase: String {
        case toggle, preview, save, output, range, timing
        case summaryRange = "summary-range"
        case summaryTiming = "summary-timing"
        case scheduleEdit = "schedule-edit"
        case refreshNext = "refresh-next"
        case refreshDue = "refresh-due"
    }
    private static var comparing: Set<Phase> = []

    static func observe(
        before: ComposerDraft,
        after: ComposerDraft,
        metricID: String?,
        saved: ExportSettingsSnapshot
    ) {
        guard enabled, !comparing.contains(.toggle),
              let comparison = ComposerDraftComparison.project(
                  before: before, after: after, metricID: metricID, saved: saved
              ) else { return }
        compare(comparison, phase: .toggle)
    }

    static func observeApplication(
        draft: ComposerDraft,
        saved: ExportSettingsSnapshot,
        effective: ExportSettingsSnapshot,
        phase: Phase
    ) {
        guard enabled, !comparing.contains(phase),
              let comparison = ComposerDraftComparison.projectApplication(
                  draft: draft, saved: saved, effective: effective
              ) else { return }
        compare(comparison, phase: phase)
    }

    static func observeOutput(_ comparison: ComposerDraftComparison?) {
        guard enabled, !comparing.contains(.output), let comparison else { return }
        compare(comparison, phase: .output)
    }

    static func observeRange(_ comparison: ComposerDraftComparison?) {
        guard enabled, !comparing.contains(.range), let comparison else { return }
        compare(comparison, phase: .range)
    }

    static func observeSummaryRange(_ comparison: ComposerDraftComparison?) {
        guard enabled, !comparing.contains(.summaryRange), let comparison else { return }
        compare(comparison, phase: .summaryRange)
    }

    static func observeTiming(_ comparison: ComposerDraftComparison?, summary: Bool) {
        let phase: Phase = summary ? .summaryTiming : .timing
        guard enabled, !comparing.contains(phase), let comparison else { return }
        compare(comparison, phase: phase)
    }

    static func observeScheduleEdit(
        before: ScheduledExportEntry,
        after: ScheduledExportEntry,
        edit: ComposerDraftComparison.ScheduleEdit,
        timeZone: TimeZone
    ) {
        guard enabled, !comparing.contains(.scheduleEdit),
              let comparison = ComposerDraftComparison.projectScheduleEdit(
                  before: before, after: after, edit: edit, timeZone: timeZone
              ) else { return }
        compare(comparison, phase: .scheduleEdit)
    }

    static func observeRefreshOccurrence(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        observed: ScheduleDateMath.TodayRefreshObservation
    ) {
        let phase: Phase = switch observed {
        case .next: .refreshNext
        case .due: .refreshDue
        }
        guard enabled, !comparing.contains(phase),
              let frame = ScheduleDateMath.todayRefreshComparison(schedule: schedule, now: now, calendar: calendar,
                                                                 observed: observed),
              let request = try? JSONSerialization.data(withJSONObject: frame.request), request.count <= 2048,
              let expected = try? JSONSerialization.data(withJSONObject: frame.expected) else { return }
        compare(ComposerDraftComparison(request: String(decoding: request, as: UTF8.self),
                                        expected: String(decoding: expected, as: UTF8.self)), phase: phase)
    }

    private static func compare(_ comparison: ComposerDraftComparison, phase: Phase) {
        comparing.insert(phase)
        HMDTypeScriptRegistryHost.compareSyntheticComposerDraft(comparison.request, expected: comparison.expected) { status in
            Task { @MainActor in
                comparing.remove(phase)
                let message = phase == .toggle ? status : "\(phase.rawValue):\(status)"
                log.debug("\(message, privacy: .public)")
            }
        }
    }
}
#endif
