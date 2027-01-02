#if os(iOS)
import XCTest
@testable import HealthMd

@MainActor
final class ExportLastNDaysIntentTests: XCTestCase {
    func testExportDates_defaultEndsYesterdayAndExcludesToday() {
        let dates = ExportLastNDaysIntent.exportDates(
            days: ExportLastNDaysIntent.defaultDays,
            now: date(2026, 5, 11, hour: 15),
            calendar: calendar
        )

        XCTAssertEqual(dates.count, 7)
        XCTAssertEqual(dates.first, date(2026, 5, 4))
        XCTAssertEqual(dates.last, date(2026, 5, 10))
        XCTAssertFalse(dates.contains(date(2026, 5, 11)))
    }

    func testExportDates_clampsBelowRangeToOneDay() {
        let dates = ExportLastNDaysIntent.exportDates(
            days: 0,
            now: date(2026, 5, 11, hour: 15),
            calendar: calendar
        )

        XCTAssertEqual(dates, [date(2026, 5, 10)])
    }

    func testExportDates_allowsMultiYearCorpus() {
        let dates = ExportLastNDaysIntent.exportDates(
            days: 999,
            now: date(2026, 5, 11, hour: 15),
            calendar: calendar
        )

        XCTAssertEqual(dates.count, 999)
        XCTAssertEqual(dates.first, date(2023, 8, 16))
        XCTAssertEqual(dates.last, date(2026, 5, 10))
    }

    func testInitClampsOnlyBelowOneForShortcutRuntime() {
        XCTAssertEqual(ExportLastNDaysIntent(days: -20).days, 1)
        XCTAssertEqual(ExportLastNDaysIntent(days: 500).days, 500)
    }

    func testIncludeTodayDefaultsOffForExistingShortcuts() {
        XCTAssertFalse(ExportLastNDaysIntent().includeToday)
        XCTAssertFalse(ExportLastNDaysIntent(days: 7).includeToday)
        XCTAssertTrue(ExportLastNDaysIntent(days: 1, includeToday: true).includeToday)
    }

    func testIncludeTodayShiftsWindowWithoutIncreasingDayCount() {
        let dates = ExportLastNDaysIntent.exportDates(days: 7, includeToday: true,
            now: date(2026, 5, 11, hour: 8), calendar: calendar)
        XCTAssertEqual(dates.count, 7)
        XCTAssertEqual(dates.first, date(2026, 5, 5))
        XCTAssertEqual(dates.last, date(2026, 5, 11))
        XCTAssertEqual(ExportLastNDaysIntent.exportDates(days: 0, includeToday: true,
            now: date(2026, 5, 11, hour: 8), calendar: calendar), [date(2026, 5, 11)])
    }

    func testIncludeTodayUsesCalendarDaysAcrossDST() {
        var localCalendar = calendar
        localCalendar.timeZone = TimeZone(identifier: "America/New_York")!
        let now = localCalendar.date(from: DateComponents(year: 2026, month: 3, day: 9, hour: 8))!
        let dates = ExportLastNDaysIntent.exportDates(days: 3, includeToday: true, now: now, calendar: localCalendar)
        XCTAssertEqual(dates.map { localCalendar.component(.day, from: $0) }, [7, 8, 9])
        XCTAssertTrue(dates.allSatisfy { localCalendar.startOfDay(for: $0) == $0 })
        XCTAssertEqual(dates[2].timeIntervalSince(dates[1]), 23 * 3600)
    }

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    private func date(_ year: Int, _ month: Int, _ day: Int, hour: Int = 0) -> Date {
        var components = DateComponents()
        components.calendar = calendar
        components.timeZone = calendar.timeZone
        components.year = year
        components.month = month
        components.day = day
        components.hour = hour
        return components.date!
    }
}

@MainActor
final class ExportIntentRunnerTests: XCTestCase {
    func testLockedShortcutExportCreatesPendingRequestForExactDates() async throws {
        let requestedDates = [
            date(2026, 5, 12, hour: 13),
            date(2026, 5, 10, hour: 7)
        ]
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: requestedDates.count,
                failedDateDetails: requestedDates.map {
                    FailedDateDetail(date: $0, reason: .deviceLocked)
                }
            )
        )

        let outcome = await ExportIntentRunner.run(
            dates: requestedDates,
            dependencies: harness.dependencies
        )

        guard case .pending(let reason) = outcome else {
            return XCTFail("Expected pending outcome, got \(outcome)")
        }
        XCTAssertEqual(reason, ExportFailureReason.deviceLocked.shortDescription)

        let pendingRequests = try harness.pendingStore.loadAll()
        XCTAssertEqual(pendingRequests.count, 1)
        let request = try XCTUnwrap(pendingRequests.first)
        XCTAssertEqual(request.source, .shortcut)
        XCTAssertNil(request.scheduledFireDate)
        XCTAssertEqual(request.dates, [
            calendar.startOfDay(for: requestedDates[1]),
            calendar.startOfDay(for: requestedDates[0])
        ])
        XCTAssertEqual(harness.notificationScheduler.immediateRequests[request.id], request)
    }

    /// #414: a locked background Shortcut run for a paid owner whose access
    /// can't be confirmed yet is deferred like a locked Health read, not
    /// reported as the free-export limit.
    func testUnresolvedEntitlementDefersShortcutInsteadOfReportingPaywall() async throws {
        let requestedDates = [date(2026, 5, 12, hour: 13)]
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(successCount: 1, totalCount: 1, failedDateDetails: [])
        )
        harness.exportAccess = .entitlementUnresolved

        let outcome = await ExportIntentRunner.run(dates: requestedDates, dependencies: harness.dependencies)

        guard case .pending(let reason) = outcome else {
            return XCTFail("Expected pending outcome, got \(outcome)")
        }
        XCTAssertEqual(reason, "Health.md couldn't confirm your access in the background")
        XCTAssertFalse(ExportIntentRunner.dialog(for: outcome).contains("Free export limit"))
        XCTAssertEqual(harness.exportDatesCount, 0, "Nothing exports before access is confirmed")
        XCTAssertEqual(harness.recordExportUseCount, 0)
        XCTAssertTrue(harness.recordedResults.isEmpty)
        let request = try XCTUnwrap(try harness.pendingStore.loadAll().first)
        XCTAssertEqual(request.source, .shortcut)
        XCTAssertEqual(request.dates, [calendar.startOfDay(for: requestedDates[0])])
        XCTAssertEqual(harness.notificationScheduler.immediateRequests[request.id], request)
    }

    func testConfirmedNoAccessStillReportsPaywallForShortcut() async throws {
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(successCount: 1, totalCount: 1, failedDateDetails: [])
        )
        harness.exportAccess = .limitReached

        let outcome = await ExportIntentRunner.run(dates: [Date()], dependencies: harness.dependencies)

        guard case .paywall = outcome else { return XCTFail("Expected paywall, got \(outcome)") }
        XCTAssertEqual(harness.exportDatesCount, 0)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }

    func testLockedShortcutExportReturnsPendingDialogCopy() {
        XCTAssertEqual(
            ExportIntentRunner.dialog(for: .pending(reason: "Device locked")),
            "Pending. Unlock your phone and tap the Health.md notification to export."
        )
    }

    func testDailyNotesOnlyShortcutDialogUsesNoteCopy() {
        XCTAssertEqual(
            ExportIntentRunner.dialog(for: .success(
                daysExported: 2,
                formatsPerDate: 0,
                dailyNoteUpdateCount: 2
            )),
            "Updated 2 daily notes."
        )
    }

    func testShortcutDialogKeepsEnglishCopyForEachCountShape() {
        let expected: [(ExportIntentRunner.Outcome, String)] = [
            (.success(daysExported: 1, formatsPerDate: 1, dailyNoteUpdateCount: 1), "Updated 1 daily note."),
            (.success(daysExported: 1, formatsPerDate: 1), "Exported 1 day of health data."),
            (.success(daysExported: 3, formatsPerDate: 1), "Exported 3 days of health data."),
            (.success(daysExported: 1, formatsPerDate: 2), "Exported 1 day × 2 formats of health data."),
            (.success(daysExported: 3, formatsPerDate: 2), "Exported 3 days × 2 formats of health data."),
            (.partial(exported: 2, total: 3, formatsPerDate: 1, reason: "No health data"),
             "Exported 2 of 3 days. No health data."),
            (.partial(exported: 2, total: 3, formatsPerDate: 4, reason: "No health data"),
             "Exported 2 of 3 days × 4 formats. No health data."),
            (.partial(exported: 2, total: 3, formatsPerDate: 0, dailyNoteUpdateCount: 2, reason: "No health data"),
             "Updated 2 of 3 daily notes. No health data."),
            (.partial(exported: 2, total: 3, formatsPerDate: 0, dailyNoteUpdateCount: 2, dailyNoteSkipCount: 1, reason: "Off"),
             "Updated 2 and skipped 1 daily note(s). Off. No export files were created.")
        ]
        for (outcome, copy) in expected {
            XCTAssertEqual(ExportIntentRunner.dialog(for: outcome), copy)
        }
    }

    func testShortcutDialogIsLocalizedForEveryOutcome() throws {
        func resources(_ language: String) throws -> Bundle {
            try XCTUnwrap(
                Bundle.main.path(forResource: language, ofType: "lproj").flatMap(Bundle.init(path:)),
                language
            )
        }
        let german = try resources("de")
        XCTAssertEqual(
            ExportIntentRunner.dialog(for: .destinationChanged, bundle: german),
            "Der gespeicherte Exportordner hat sich geändert. Öffne Health.md und wähle vor dem Export den gewünschten Ordner erneut aus."
        )
        XCTAssertEqual(
            ExportIntentRunner.dialog(
                for: .partial(exported: 2, total: 3, formatsPerDate: 4, reason: "X"),
                bundle: try resources("ja")
            ),
            "3日中2日分 × 4形式を書き出しました。X。"
        )

        let outcomes: [ExportIntentRunner.Outcome] = [
            .success(daysExported: 1, formatsPerDate: 1, dailyNoteUpdateCount: 1),
            .success(daysExported: 2, formatsPerDate: 1, dailyNoteUpdateCount: 2),
            .success(daysExported: 1, formatsPerDate: 1),
            .success(daysExported: 2, formatsPerDate: 1),
            .success(daysExported: 1, formatsPerDate: 2),
            .success(daysExported: 2, formatsPerDate: 2),
            .partial(exported: 0, total: 1, formatsPerDate: 0, dailyNoteSkipCount: 1, reason: "X"),
            .partial(exported: 1, total: 2, formatsPerDate: 0, dailyNoteUpdateCount: 1, dailyNoteSkipCount: 1, reason: "X"),
            .partial(exported: 1, total: 2, formatsPerDate: 0, dailyNoteUpdateCount: 1, reason: "X"),
            .partial(exported: 1, total: 2, formatsPerDate: 2, reason: "X"),
            .partial(exported: 1, total: 2, formatsPerDate: 1, reason: "X"),
            .pending(reason: "X"),
            .cancelled(remainingDates: nil),
            .noVault,
            .destinationChanged,
            .foregroundRequired(destination: .googleDrive),
            .paywall,
            .failure(reason: "X"),
            .profileNotFound(name: "X"),
            .profileRequiresRebind
        ]
        for outcome in outcomes {
            XCTAssertNotEqual(
                ExportIntentRunner.dialog(for: outcome, bundle: german),
                ExportIntentRunner.dialog(for: outcome),
                "Not localized: \(outcome)"
            )
        }
    }

    func testDailyNotesOnlyTerminalSkipUsesCompletedSkipDialog() async {
        let yesterday = date(2026, 5, 17)
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 1,
            failedDateDetails: [FailedDateDetail(date: yesterday, reason: .noHealthData)],
            formatsPerDate: 0,
            dailyNoteSkipCount: 1,
            completedDates: [yesterday]
        )
        let harness = RunnerHarness(result: result, now: date(2026, 5, 18, hour: 9))

        let outcome = await ExportIntentRunner.run(
            dates: [yesterday],
            dependencies: harness.dependencies
        )

        XCTAssertEqual(
            ExportIntentRunner.dialog(for: outcome),
            "Skipped 1 missing daily note(s). Create Note If Missing is off. No export files were created."
        )
        XCTAssertEqual(harness.recordedResults.count, 1)
        XCTAssertEqual(harness.recordExportUseCount, 0)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }

    func testChangedShortcutDestinationRefreshesThenStopsBeforeAccessOrExportWork() async {
        let yesterday = date(2026, 5, 17)
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 1,
                totalCount: 1,
                failedDateDetails: []
            ),
            destinationChanged: true
        )

        let outcome = await ExportIntentRunner.run(dates: [yesterday], dependencies: harness.dependencies)

        guard case .destinationChanged = outcome else {
            return XCTFail("Expected destinationChanged outcome, got \(outcome)")
        }
        XCTAssertEqual(
            ExportIntentRunner.dialog(for: outcome),
            "The saved export folder changed. Open Health.md and re-select the intended folder before exporting."
        )
        XCTAssertEqual(harness.destinationEvents, ["refresh", "requiresReselection"])
        XCTAssertEqual(harness.startVaultAccessCount, 0)
        XCTAssertEqual(harness.stopVaultAccessCount, 0)
        XCTAssertEqual(harness.exportDatesCount, 0)
        XCTAssertEqual(harness.recordExportUseCount, 0)
        XCTAssertEqual(harness.updateScheduleLastExportCount, 0)
        XCTAssertTrue(harness.recordedResults.isEmpty)
    }

    func testLockedShortcutExportDoesNotConsumeQuotaOrUpdateSchedule() async {
        let yesterday = date(2026, 5, 17)
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: 1,
                failedDateDetails: [FailedDateDetail(date: yesterday, reason: .deviceLocked)]
            ),
            now: date(2026, 5, 18, hour: 9)
        )

        _ = await ExportIntentRunner.run(dates: [yesterday], dependencies: harness.dependencies)

        XCTAssertEqual(harness.recordExportUseCount, 0)
        XCTAssertEqual(harness.updateScheduleLastExportCount, 0)
        XCTAssertTrue(harness.recordedResults.isEmpty)
    }

    func testCancelledShortcutWithCommittedDateRecordsQuotaWithoutAdvancingSchedule() async {
        let firstDate = date(2026, 5, 16)
        let secondDate = date(2026, 5, 17)
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 1,
                totalCount: 2,
                failedDateDetails: [FailedDateDetail(date: secondDate, reason: .unknown)],
                formatsPerDate: 1,
                wasCancelled: true,
                completedDates: [firstDate]
            ),
            now: date(2026, 5, 18, hour: 9)
        )

        let outcome = await ExportIntentRunner.run(
            dates: [firstDate, secondDate],
            dependencies: harness.dependencies
        )

        guard case .cancelled(let remainingDates) = outcome else {
            return XCTFail("Expected cancelled outcome, got \(outcome)")
        }
        XCTAssertEqual(remainingDates, [secondDate])
        XCTAssertEqual(harness.recordedResults.count, 1)
        XCTAssertEqual(harness.recordExportUseCount, 1)
        XCTAssertEqual(harness.updateScheduleLastExportCount, 0)
    }

    func testCancelledShortcutWithoutCommittedDatesDoesNotRecordFailureOrQuota() async {
        let requestedDate = date(2026, 5, 17)
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: 1,
                failedDateDetails: [FailedDateDetail(date: requestedDate, reason: .unknown)],
                wasCancelled: true,
                completedDates: []
            )
        )

        let outcome = await ExportIntentRunner.run(
            dates: [requestedDate],
            dependencies: harness.dependencies
        )

        guard case .cancelled(let remainingDates) = outcome else {
            return XCTFail("Expected cancelled outcome, got \(outcome)")
        }
        XCTAssertEqual(remainingDates, [requestedDate])
        XCTAssertTrue(harness.recordedResults.isEmpty)
        XCTAssertEqual(harness.recordExportUseCount, 0)
        XCTAssertEqual(harness.updateScheduleLastExportCount, 0)
    }

    func testSuccessfulShortcutPathStillRecordsQuotaAnalyticsAndSchedule() async {
        let yesterday = date(2026, 5, 17)
        let harness = RunnerHarness(
            result: ExportOrchestrator.ExportResult(
                successCount: 1,
                totalCount: 1,
                failedDateDetails: [],
                formatsPerDate: 1
            ),
            now: date(2026, 5, 18, hour: 9)
        )

        let outcome = await ExportIntentRunner.run(dates: [yesterday], dependencies: harness.dependencies)

        guard case .success(let daysExported, let formatsPerDate, let dailyNoteUpdateCount) = outcome else {
            return XCTFail("Expected success outcome, got \(outcome)")
        }
        XCTAssertEqual(daysExported, 1)
        XCTAssertEqual(formatsPerDate, 1)
        XCTAssertEqual(dailyNoteUpdateCount, 0)
        XCTAssertEqual(harness.recordedResults.count, 1)
        XCTAssertEqual(harness.recordExportUseCount, 1)
        XCTAssertEqual(harness.updateScheduleLastExportCount, 1)
        XCTAssertTrue((try? harness.pendingStore.loadAll().isEmpty) ?? false)
    }

    func testShortcutPendingNotificationRetriesStoredDatesWhenScheduleIsDisabled() async throws {
        let tracker = NotificationExportActivityTracker.shared
        tracker.clear()
        defer { tracker.clear() }
        let requestedDates = [
            date(2026, 5, 10, hour: 7),
            date(2026, 5, 12, hour: 13)
        ]
        let request = PendingExportRequest(
            id: UUID(uuidString: "77777777-7777-7777-7777-777777777777")!,
            dates: requestedDates,
            source: .shortcut,
            createdAt: date(2026, 5, 13, hour: 9),
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
            calendar: calendar
        )
        let pendingStore = SpyPendingExportStore(requests: [request])
        let notificationScheduler = InspectableExportNotificationScheduler()
        let timestamp = date(2026, 5, 18, hour: 10)
        var retriedDates: [Date] = []

        let manager = SchedulingManager(
            pendingExportStore: pendingStore,
            exportNotificationScheduler: notificationScheduler,
            initialSchedule: ExportSchedule(isEnabled: false, lookbackDays: 30),
            shortcutExportRunner: { dates, _ in
                retriedDates = dates
                return .success(daysExported: dates.count, formatsPerDate: 1)
            },
            now: { timestamp }
        )

        await manager.performNotificationTriggeredExport(payload: PendingExportNotificationPayload(request: request))

        XCTAssertEqual(retriedDates, request.dates)
        XCTAssertEqual(try pendingStore.loadAll(), [])
        XCTAssertEqual(notificationScheduler.canceledRequestIDs, [request.id])
        XCTAssertEqual(manager.notificationExportResult?.status, .success(daysExported: request.dates.count))
        XCTAssertEqual(manager.notificationExportResult?.timestamp, timestamp)
        XCTAssertEqual(tracker.snapshot?.operationID, request.id)
        XCTAssertEqual(tracker.snapshot?.source, .shortcut)
        XCTAssertEqual(tracker.snapshot?.targetLabel, "Local iPhone Folder")
        XCTAssertEqual(tracker.snapshot?.phase, .completed)
    }

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    private func date(_ year: Int, _ month: Int, _ day: Int, hour: Int = 0) -> Date {
        var components = DateComponents()
        components.calendar = calendar
        components.timeZone = calendar.timeZone
        components.year = year
        components.month = month
        components.day = day
        components.hour = hour
        return components.date!
    }

    private final class RunnerHarness {
        let pendingStore = SpyPendingExportStore()
        let notificationScheduler = InspectableExportNotificationScheduler()
        var recordedResults: [ExportOrchestrator.ExportResult] = []
        var recordExportUseCount = 0
        var updateScheduleLastExportCount = 0
        var exportAccess: ScheduledExportAccessDecision = .allowed
        var startVaultAccessCount = 0
        var stopVaultAccessCount = 0
        var exportDatesCount = 0
        var destinationEvents: [String] = []

        private let result: ExportOrchestrator.ExportResult
        private let now: Date
        private let destinationChanged: Bool

        init(
            result: ExportOrchestrator.ExportResult,
            now: Date = Date(),
            destinationChanged: Bool = false
        ) {
            self.result = result
            self.now = now
            self.destinationChanged = destinationChanged
        }

        private var calendar: Calendar {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(secondsFromGMT: 0)!
            return calendar
        }

        var dependencies: ExportIntentRunner.Dependencies {
            ExportIntentRunner.Dependencies(
                refreshPurchaseStatus: {},
                exportAccess: { [weak self] in self?.exportAccess ?? .allowed },

                hasVaultAccess: { [weak self] in
                    self?.destinationEvents.append("hasAccess")
                    return true
                },
                requiresVaultReselection: { [weak self] in
                    self?.destinationEvents.append("requiresReselection")
                    return self?.destinationChanged ?? false
                },
                refreshVaultAccess: { [weak self] in
                    self?.destinationEvents.append("refresh")
                },
                withVaultAccess: { [weak self] operation in
                    self?.startVaultAccessCount += 1
                    let result = await operation()
                    self?.stopVaultAccessCount += 1
                    return result
                },
                targetLabel: { "iPhone: TestVault" },
                makeSettings: { AdvancedExportSettings() },
                exportDatesBackground: { [weak self, result] _, _ in
                    self?.exportDatesCount += 1
                    return result
                },
                recordResult: { [weak self] result, _, _, _, _, _, _ in
                    self?.recordedResults.append(result)
                },
                recordExportUse: { [weak self] in
                    self?.recordExportUseCount += 1
                },

                updateScheduleLastExport: { [weak self] in
                    self?.updateScheduleLastExportCount += 1
                },
                pendingExportStore: pendingStore,
                exportNotificationScheduler: notificationScheduler,
                now: { [now] in now },
                calendar: calendar
            )
        }
    }

    private final class SpyPendingExportStore: PendingExportStoring {
        private var requests: [PendingExportRequest]

        init(requests: [PendingExportRequest] = []) {
            self.requests = requests
        }

        func loadAll() throws -> [PendingExportRequest] {
            requests
        }

        func upsert(_ request: PendingExportRequest) throws {
            requests.removeAll { $0.id == request.id }
            requests.append(request)
        }

        func remove(id: PendingExportRequest.ID) throws {
            requests.removeAll { $0.id == id }
        }

        func clearCompletedRequests(ids: Set<PendingExportRequest.ID>) throws {
            requests.removeAll { ids.contains($0.id) }
        }

        func notificationIdentifier(for request: PendingExportRequest) -> String {
            ExportNotificationIdentifiers.pendingExport(for: request)
        }
    }
}
#endif
