#if DEBUG && os(iOS) && targetEnvironment(simulator)
import SwiftUI

/// Synthetic scheduler overlap scenario adapted from #761. No HealthKit or file exporter.
struct LockPendingRecoveryProbe: View {
    @State private var status = "running"

    var body: some View {
        Text(status)
            .accessibilityIdentifier("uitest.lockPendingRecovery.status")
            .task {
                do { status = try await Self.exercise() }
                catch { status = "queue error" }
            }
    }

    @MainActor private static func exercise() async throws -> String {
        let suite = "LockPendingRecovery.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: suite) else { return "defaults unavailable" }
        defer { defaults.removePersistentDomain(forName: suite) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let first = Date(timeIntervalSince1970: 1_728_000_000)
        let locked = first.addingTimeInterval(86_400)
        let fire = locked.addingTimeInterval(86_400)
        let request = PendingExportRequest(
            dates: [first, locked], source: .scheduled, scheduledFireDate: fire,
            exportTarget: .localIPhoneFolder,
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: .gmt, sleepDayAttribution: .nightBegins),
            calendar: calendar)
        let store = PendingExportStore(userDefaults: defaults)
        try store.upsert(request)
        let notifications = InspectableExportNotificationScheduler()
        let coordinator = ScheduledExportCoordinator(pendingExportStore: store,
            exportNotificationScheduler: notifications, calendar: calendar, now: { fire })
        try await coordinator.completePendingScheduledExport(request, result: .init(
            successCount: 1, totalCount: 2, failedDateDetails: [.init(date: locked, reason: .deviceLocked)],
            completedDates: [first]))

        let reloaded = PendingExportStore(userDefaults: defaults)
        guard try reloaded.loadAll().map(\.id) == [request.id] else { return "queue identity mismatch" }
        var writes: [[Date]] = []
        weak var active: SchedulingManager?
        let manager = SchedulingManager(
            pendingExportStore: reloaded, exportNotificationScheduler: notifications,
            initialSchedule: ExportSchedule(isEnabled: true, lookbackDays: 2),
            persistScheduleChanges: false, systemSideEffectsEnabled: false,
            scheduledPendingExportRunner: { dates in
                writes.append(dates)
                // Enter both competing paths while the unlock run owns the in-flight gates.
                if writes.count == 1, let active {
                    await active.drainPendingExportsIfNeeded()
                    await active.performPendingExport(requestId: request.id, source: .scheduled)
                }
                return .init(successCount: dates.count, totalCount: dates.count,
                             failedDateDetails: [], completedDates: dates)
            },
            scheduledExportQuotaAccess: { _ in .allowed }, scheduledExportQuotaRecorder: { _ in },
            now: { fire }, scheduledEntryStore: ScheduledExportEntryStore(userDefaults: defaults),
            incrementalScheduledExport: .unavailableForTests())
        active = manager
        await manager.resumeLockedFolderExportsIfReady { false }
        guard writes.isEmpty else { return "ran while locked" }
        await manager.resumeLockedFolderExportsIfReady { true }
        guard writes == [[locked]] else { return "unlock retry mismatch" }
        await manager.drainPendingExportsIfNeeded()
        return "writes=\(writes.count) exactDay=\(writes == [[locked]]) pending=\(try reloaded.loadAll().count)"
    }
}
#endif
