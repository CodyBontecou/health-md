#if DEBUG && os(iOS)
import Combine
import SwiftUI

/// Debug UI-test scenario (`-UITEST_LOCK_PENDING_RECOVERY true`): UI-test launches suppress the
/// real scheduler, so this drives a synthetic SchedulingManager (in-memory store, counting fake
/// export runner, no HealthKit, no files) through a reloaded request with one completed day and
/// one device-locked day. Activation, protected-data and notification-tap triggers fire at once;
/// the status line reports how many writes happened.
@MainActor
final class LockPendingRecoveryProbe: ObservableObject {
    @Published private(set) var status = "running"
    private var started = false

    private final class Store: PendingExportStoring {
        var requests: [PendingExportRequest]
        init(_ requests: [PendingExportRequest]) { self.requests = requests }
        func loadAll() throws -> [PendingExportRequest] { requests.sorted { $0.createdAt < $1.createdAt } }
        func upsert(_ request: PendingExportRequest) throws {
            requests.removeAll { $0.id == request.id }
            requests.append(request)
        }
        func remove(id: PendingExportRequest.ID) throws { requests.removeAll { $0.id == id } }
        func clearCompletedRequests(ids: Set<PendingExportRequest.ID>) throws { requests.removeAll { ids.contains($0.id) } }
        func notificationIdentifier(for request: PendingExportRequest) -> String {
            ExportNotificationIdentifiers.pendingExport(for: request)
        }
    }

    func runOnce() async {
        guard !started else { return }
        started = true
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        func day(_ d: Int, _ hour: Int = 0) -> Date {
            calendar.date(from: DateComponents(timeZone: calendar.timeZone, year: 2026, month: 5, day: d, hour: hour))!
        }
        let lockedDay = day(11)
        let original = PendingExportRequest(
            id: UUID(), dates: [day(10), lockedDay], source: .scheduled,
            scheduledFireDate: day(18, 8), createdAt: day(18, 9),
            notificationMetadata: ["notification": ExportNotificationType.pendingExport.rawValue],
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
            calendar: calendar)
        // A reloaded request: day 10 completed, day 11 left pending by a locked device.
        let pending = original.replacingResidualDates([lockedDay], attemptedAt: day(18, 9), deviceLockedDates: [lockedDay])
        let reloaded = (try? JSONDecoder().decode(PendingExportRequest.self, from: JSONEncoder().encode(pending))) ?? pending

        let store = Store([reloaded])
        var writes = 0
        var writtenDays = 0
        // Isolated defaults: the probe must not read or write the app's own schedule, profile or destination state.
        let isolatedDefaults = UserDefaults(suiteName: "LockPendingRecoveryProbe.\(UUID().uuidString)") ?? .standard
        let manager = SchedulingManager(
            pendingExportStore: store,
            exportNotificationScheduler: InspectableExportNotificationScheduler(),
            initialSchedule: ExportSchedule(isEnabled: true, frequency: .daily, preferredHour: 8),
            persistScheduleChanges: false,
            systemSideEffectsEnabled: false,
            scheduledPendingExportRunner: { dates in
                writes += 1
                writtenDays += dates.count
                try? await Task.sleep(nanoseconds: 400_000_000)
                return ExportOrchestrator.ExportResult(successCount: dates.count, totalCount: dates.count, failedDateDetails: [])
            },
            scheduledExportQuotaAccess: { _ in .allowed },
            scheduledExportQuotaRecorder: { _ in },
            now: { day(18, 9) },
            scheduledEntryStore: ScheduledExportEntryStore(userDefaults: isolatedDefaults),
            scheduledProfileStore: ExportProfileStore(userDefaults: isolatedDefaults),
            scheduledDestinationStore: ProfileDestinationStore(userDefaults: isolatedDefaults),
            incrementalScheduledExport: .unavailableForTests())

        async let activation: Void = manager.drainPendingExportsIfNeeded(trigger: .appActive)
        async let protectedData: Void = manager.drainDeviceLockedPendingExports()
        async let notificationTap: Void = manager.performPendingExport(requestId: reloaded.id, source: .scheduled)
        _ = await (activation, protectedData, notificationTap)
        await manager.drainPendingExportsIfNeeded(trigger: .appActive)

        status = "writes=\(writes) days=\(writtenDays) pending=\((try? store.loadAll().count) ?? -1)"
    }
}

struct LockPendingRecoveryProbeOverlay: View {
    @StateObject private var probe = LockPendingRecoveryProbe()
    var body: some View {
        Text(probe.status)
            .font(.caption2.monospaced())
            .padding(4)
            .background(.thinMaterial)
            .accessibilityIdentifier("uitest.lockPendingRecovery.status")
            .task { await probe.runOnce() }
    }
}
#endif
