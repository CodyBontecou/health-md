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
        case summaryOutput = "summary-output"
        case summaryRange = "summary-range"
        case summaryTiming = "summary-timing"
        case scheduleEdit = "schedule-edit"
        case clockEdit = "schedule-clock-edit"
        case weekdayEdit = "schedule-weekday-edit"
        case todayEdit = "schedule-today-edit"
        case refreshNext = "refresh-next"
        case refreshDue = "refresh-due"
        case scheduledDue = "scheduled-due"
        case scheduledCadence = "scheduled-cadence"
        case exportWindow = "export-window"
        case pendingNormalization = "pending-normalization"
        case pendingSettlement = "pending-settlement"
        case retainedDisposition = "retained-disposition"
        case existingOccurrence = "existing-occurrence"
        case pendingFallback = "pending-fallback"
        case pendingRetention = "pending-retention"
        case recordProgress = "record-progress"
        case startProfile = "start-profile"
        case authorizeMac = "authorize-mac"
    }
    private static var comparing: Set<Phase> = []
    private static var scheduledComparisons: [Phase: SyntheticRefreshComparisonQueue<ComposerDraftComparison>] = [
        .refreshNext: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .refreshDue: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .scheduledDue: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .scheduledCadence: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .exportWindow: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .pendingNormalization: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .pendingSettlement: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .retainedDisposition: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .existingOccurrence: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .pendingFallback: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .pendingRetention: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .recordProgress: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .startProfile: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
        .authorizeMac: .init(limit: ScheduledExportEntryStore.maximumScheduledEntries + 1),
    ]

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

    static func observeOutput(_ comparison: ComposerDraftComparison?, summary: Bool = false) {
        let phase: Phase = summary ? .summaryOutput : .output
        guard enabled, !comparing.contains(phase), let comparison else { return }
        compare(comparison, phase: phase)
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

    static func observeTodayEdit(
        before: ScheduledExportEntry, after: ScheduledExportEntry, edit: ComposerDraftComparison.TodayEdit
    ) {
        guard enabled, !comparing.contains(.todayEdit),
              let comparison = ComposerDraftComparison.projectTodayEdit(before: before, after: after, edit: edit) else { return }
        compare(comparison, phase: .todayEdit)
    }

    static func observeClockEdit(before: ScheduledExportEntry, after: ScheduledExportEntry, hour: Int, minute: Int) {
        guard enabled, !comparing.contains(.clockEdit),
              let comparison = ComposerDraftComparison.projectClockEdit(before: before, after: after, hour: hour, minute: minute)
        else { return }
        compare(comparison, phase: .clockEdit)
    }

    static func observeWeekdayEdit(before: ScheduledExportEntry, after: ScheduledExportEntry, weekday: Int) {
        guard enabled, !comparing.contains(.weekdayEdit),
              let comparison = ComposerDraftComparison.projectWeekdayEdit(before: before, after: after, weekday: weekday)
        else { return }
        compare(comparison, phase: .weekdayEdit)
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
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = ScheduleDateMath.todayRefreshComparison(schedule: schedule, now: now, calendar: calendar,
                                                                 observed: observed) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observeScheduledDue(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        scope: ScheduleDateMath.DueComparisonScope,
        observed: [ScheduleDateMath.DueScheduledOccurrence]
    ) {
        let phase = Phase.scheduledDue
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true else { return }
        let frame = ScheduleDateMath.dueComparison(schedule: schedule, now: now, calendar: calendar,
                                                   scope: scope, observed: observed)
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observeScheduledCadence(
        schedule: ExportSchedule,
        now: Date,
        calendar: Calendar,
        occurrences: [ScheduleDateMath.DueScheduledOccurrence]
    ) {
        let phase = Phase.scheduledCadence
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = ScheduleDateMath.cadenceComparison(
                  schedule: schedule, now: now, calendar: calendar,
                  observedNext: occurrences.first { $0.kind == .completedDay }?.fireDate
              ) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observeExportWindow(
        kind: ScheduledExportKind,
        schedule: ExportSchedule,
        fireDate: Date,
        calendar: Calendar,
        observed: [Date]
    ) {
        let phase = Phase.exportWindow
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = ScheduleDateMath.exportWindowComparison(
                  kind: kind, schedule: schedule, fireDate: fireDate, calendar: calendar, observed: observed
              ) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observeCatchUpWindow(
        oldest: Date,
        newest: Date,
        covered: Date,
        nextAfterCovered: Date?,
        calendar: Calendar,
        observed: [Date]
    ) {
        let phase = Phase.exportWindow
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = ScheduleDateMath.catchUpWindowComparison(
                  oldest: oldest, newest: newest, covered: covered, nextAfterCovered: nextAfterCovered,
                  calendar: calendar, observed: observed
              ) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observePendingNormalization(
        _ request: PendingExportRequest,
        rawDates: [Date],
        calendar: Calendar
    ) {
        let phase = Phase.pendingNormalization
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = request.dateNormalizationComparison(rawDates: rawDates, calendar: calendar) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observePendingSettlement(
        _ request: PendingExportRequest,
        result: ExportOrchestrator.ExportResult,
        calendar: Calendar,
        retained: PendingExportRequest?
    ) {
        let phase = Phase.pendingSettlement
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true,
              let frame = request.settlementComparison(
                  completedDates: result.completedDates, terminalRangeFailure: result.hadTerminalRangeFailure,
                  cancelled: result.wasCancelled, completedCount: result.completedDateCount, total: result.totalCount,
                  calendar: calendar, retained: retained
              ) else { return }
        enqueueScheduled(request: frame.request, expected: frame.expected, phase: phase)
    }

    static func observeRetainedDisposition(
        _ result: ExportOrchestrator.ExportResult,
        disposition: ScheduledExportCompletion
    ) {
        let phase = Phase.retainedDisposition
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true else { return }
        enqueueScheduled(
            request: ["apple-pending-dates", "retained-disposition", result.primaryFailureReason == .deviceLocked,
                      result.completedDateCount, result.successCount, result.totalCount],
            expected: [disposition.rawValue, disposition.sendsImmediateRetryNotification],
            phase: phase
        )
    }

    static func observeExistingOccurrence(
        _ pending: [PendingExportRequest],
        fireDate: Date,
        kind: ScheduledExportKind,
        profileID: UUID?,
        recoveryGeneration: Int,
        existingIndex: Int?
    ) {
        let phase = Phase.existingOccurrence
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true, pending.count <= 32 else { return }
        // Compare Date's underlying seconds without converting or rounding to milliseconds.
        let rows = pending.map { request -> [Any] in
            let fire: Any = request.scheduledFireDate.map(\.timeIntervalSinceReferenceDate) as Any? ?? NSNull()
            return [request.source == .scheduled, fire, request.scheduledKind.rawValue,
                    request.profileID == profileID, request.recoveryGeneration]
        }
        enqueueScheduled(
            request: ["apple-pending-dates", "existing-occurrence", fireDate.timeIntervalSinceReferenceDate,
                      kind.rawValue, recoveryGeneration, rows],
            expected: [existingIndex as Any? ?? NSNull()],
            phase: phase
        )
    }

    static func observePendingFallbackState(scheduled: Bool, attempted: Bool, timing: [Double]?, state: String) {
        let phase = Phase.pendingFallback
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true else { return }
        enqueueScheduled(
            request: ["apple-pending-dates", "fallback-state", scheduled, attempted, timing as Any? ?? NSNull()],
            expected: [state],
            phase: phase
        )
    }

    struct PendingRetention {
        enum Owner: String {
            case unscheduled, invalidProfile, currentProfile, legacy
        }

        enum Refresh {
            case unavailable
            case days(Date, Date)
        }

        var owner: Owner = .unscheduled
        var enabledPeriod: (Date, Date?)?
        var fireBoundary: (Date, Date)?
        var refresh: Refresh?
    }

    static func observePendingRetention(_ facts: PendingRetention, retained: Bool) {
        let phase = Phase.pendingRetention
        guard enabled, scheduledComparisons[phase]?.hasCapacity == true else { return }
        let period: [Any]? = facts.enabledPeriod.map { captured, enabled in
            [captured.timeIntervalSinceReferenceDate, enabled?.timeIntervalSinceReferenceDate as Any? ?? NSNull()]
        }
        let boundary = facts.fireBoundary.map { [$0.timeIntervalSinceReferenceDate, $1.timeIntervalSinceReferenceDate] }
        let refresh: Any
        switch facts.refresh {
        case nil: refresh = NSNull()
        case .unavailable: refresh = "unavailable"
        case let .days(fireDay, today): refresh = [fireDay.timeIntervalSinceReferenceDate, today.timeIntervalSinceReferenceDate]
        }
        enqueueScheduled(
            request: ["apple-pending-dates", "retain-scheduled", facts.owner.rawValue,
                      period as Any? ?? NSNull(), boundary as Any? ?? NSNull(), refresh],
            expected: [retained],
            phase: phase
        )
    }

    static func observePendingAdmission(_ mode: String, checks: [Bool], timing: [Double]?, admitted: Bool) {
        guard enabled, let phase = Phase(rawValue: mode), scheduledComparisons[phase]?.hasCapacity == true else { return }
        enqueueScheduled(
            request: ["apple-pending-dates", "admit-scheduled", mode, checks, timing as Any? ?? NSNull()],
            expected: [admitted],
            phase: phase
        )
    }

    private static func enqueueScheduled(request: [Any], expected: [Any], phase: Phase) {
        guard let request = try? JSONSerialization.data(withJSONObject: request), request.count <= 2048,
              let expected = try? JSONSerialization.data(withJSONObject: expected) else { return }
        let comparison = ComposerDraftComparison(request: String(decoding: request, as: UTF8.self),
                                                 expected: String(decoding: expected, as: UTF8.self))
        if let ready = scheduledComparisons[phase]?.submit(comparison) {
            compareScheduled(ready, phase: phase)
        }
    }

    private static func compare(_ comparison: ComposerDraftComparison, phase: Phase) {
        comparing.insert(phase)
        submit(comparison, phase: phase) { comparing.remove(phase) }
    }

    private static func compareScheduled(_ comparison: ComposerDraftComparison, phase: Phase) {
        submit(comparison, phase: phase) {
            if let next = scheduledComparisons[phase]?.complete() {
                compareScheduled(next, phase: phase)
            }
        }
    }

    private static func submit(_ comparison: ComposerDraftComparison, phase: Phase, finished: @escaping @MainActor () -> Void) {
        HMDTypeScriptRegistryHost.compareSyntheticComposerDraft(comparison.request, expected: comparison.expected) { status in
            Task { @MainActor in
                let message = phase == .toggle ? status : "\(phase.rawValue):\(status)"
                log.debug("\(message, privacy: .public)")
                finished()
            }
        }
    }
}
#endif

#if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && (targetEnvironment(simulator) || os(macOS))
/// A single host at a time with enough storage for one native scheduler pass.
struct SyntheticRefreshComparisonQueue<Frame> {
    private let limit: Int
    private var inFlight = false
    private var pending: [Frame] = []

    init(limit: Int) {
        precondition(limit > 0)
        self.limit = limit
    }

    var hasCapacity: Bool { pending.count + (inFlight ? 1 : 0) < limit }

    mutating func submit(_ frame: Frame) -> Frame? {
        guard hasCapacity else { return nil }
        if inFlight {
            pending.append(frame)
            return nil
        }
        inFlight = true
        return frame
    }

    mutating func complete() -> Frame? {
        if !pending.isEmpty { return pending.removeFirst() }
        inFlight = false
        return nil
    }
}
#endif
