#if os(iOS)
import UIKit
import XCTest
@testable import HealthMd

/// Phase-3 SchedulingManager runtime wiring: scheduled entries own the
/// wake-up, run per profile with per-profile in-flight identity, adopt
/// destinations around profile runs, advance entry progress, and gate
/// pending profile requests on their entry's enabled state.
@MainActor
final class SchedulingManagerProfileSchedulingTests: XCTestCase {
    // STATIC RETENTION JUSTIFICATION: AdvancedExportSettings owns nested
    // observation state that is unsafe during test teardown on some macOS
    // runtimes. See docs/testing/lifecycle-audit.md.
    private static var retainedSettings: [AdvancedExportSettings] = []
    // STATIC RETENTION JUSTIFICATION: MainActor-isolated deinits take the
    // back-deployed task path on older runtimes (CI's iOS 26.2 simulator)
    // where nested store release aborts; retain for the process lifetime.
    private static var retainedInstances: [AnyObject] = []

    private var defaults: UserDefaults!
    private var defaultsSuiteName: String!
    private var keychain: FakeKeychainStore!
    private var calendar: Calendar!

    override func setUp() {
        super.setUp()
        defaultsSuiteName = "SchedulingManagerProfileSchedulingTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: defaultsSuiteName)
        defaults.removePersistentDomain(forName: defaultsSuiteName)
        keychain = FakeKeychainStore()
        calendar = Calendar.current
    }

    override func tearDown() {
        if let defaultsSuiteName {
            defaults.removePersistentDomain(forName: defaultsSuiteName)
        }
        defaults = nil
        defaultsSuiteName = nil
        keychain = nil
        calendar = nil
        super.tearDown()
    }

    private func date(
        year: Int,
        month: Int,
        day: Int,
        hour: Int = 0,
        minute: Int = 0
    ) -> Date {
        calendar.date(
            from: DateComponents(
                year: year, month: month, day: day, hour: hour, minute: minute
            )
        )!
    }

    private final class ProfileSchedulingHarness {
        let pendingStore = InMemoryPendingExportStore()
        let notificationScheduler = InspectableExportNotificationScheduler()
        var runnerDates: [[Date]] = []
        var runnerTargets: [ExportTargetSelection] = []
        var adoptedProfiles: [String?] = []
        var apiDestination: APIExportDestinationSnapshot? = syntheticScheduledAPIDestination()
        var onAdopt: ((ExportProfile?) -> Void)?
        /// Runs that currently hold background time, and how many asked for it.
        var backgroundTimeHeld = 0
        var backgroundTimeRequests = 0
        /// Optional per-run result override; nil returns full success. Used to
        /// simulate device-locked or partial outcomes (and suspend a run).
        var resultProvider: (@MainActor ([Date], ExportTargetSelection) async -> ExportOrchestrator.ExportResult)?

        func makeManager(
            defaults: UserDefaults,
            keychain: FakeKeychainStore,
            now: @escaping @Sendable () -> Date,
            schedule: ExportSchedule? = nil,
            systemSideEffectsEnabled: Bool = false,
            pendingStoreOverride: PendingExportStoring? = nil,
            notificationSchedulerOverride: ExportNotificationScheduling? = nil,
            isProfileBlocked: @escaping @MainActor (UUID) -> Bool = { _ in false },
            clinicGrantLapsed: (@MainActor () -> Bool)? = nil,
            incrementalRuntime: IncrementalScheduledExportRuntime? = nil
        ) -> SchedulingManager {
            let harness = self
            let manager = SchedulingManager(
                pendingExportStore: pendingStoreOverride ?? pendingStore,
                exportNotificationScheduler: notificationSchedulerOverride ?? notificationScheduler,
                initialSchedule: schedule ?? ExportSchedule(isEnabled: false),
                persistScheduleChanges: false,
                systemSideEffectsEnabled: systemSideEffectsEnabled,
                scheduledTargetExportRunner: { dates, target in
                    harness.runnerDates.append(dates)
                    harness.runnerTargets.append(target)
                    if let resultProvider = harness.resultProvider {
                        return await resultProvider(dates, target)
                    }
                    return ExportOrchestrator.ExportResult(
                        successCount: dates.count,
                        totalCount: dates.count,
                        failedDateDetails: [],
                        completedDates: dates
                    )
                },
                // Hermetic quota: the real PurchaseManager keychain counter
                // persists on the simulator across runs, and repeated suite
                // runs exhausted it, skipping every occurrence with
                // "free export limit reached". Quota semantics have their
                // own coverage in SchedulingManagerPendingExportsTests.
                scheduledExportQuotaAccess: { _ in .allowed },
                scheduledExportQuotaRecorder: { _ in },
                now: now,
                scheduledEntryStore: ScheduledExportEntryStore(userDefaults: defaults, now: now),
                scheduledProfileStore: ExportProfileStore(userDefaults: defaults, now: now),
                scheduledDestinationStore: ProfileDestinationStore(
                    userDefaults: defaults,
                    keychain: keychain
                ),
                scheduledProfileDestinationAdopter: { profile in
                    harness.adoptedProfiles.append(profile?.name)
                    harness.onAdopt?(profile)
                },
                isSharedSetupV2ProfileBlocked: isProfileBlocked,
                scheduledAPIDestinationResolver: { _ in harness.apiDestination },
                incrementalScheduledExport: incrementalRuntime,
                clinicBoundSend: clinicGrantLapsed.map { _ in { _, _ in true } },
                clinicGrantLapsed: clinicGrantLapsed,
                beginBackgroundTime: {
                    harness.backgroundTimeHeld += 1
                    harness.backgroundTimeRequests += 1
                    return { harness.backgroundTimeHeld -= 1 }
                }
            )
            SchedulingManagerProfileSchedulingTests.retainedInstances.append(manager)
            return manager
        }
    }

    /// Builds one enabled daily entry + profile pair due at `now` (08:00 slot
    /// with catch-up work available).
    private func seedDueDailyProfile(
        defaults: UserDefaults,
        keychain: FakeKeychainStore,
        now: Date,
        profileName: String = "Daily",
        target: ExportTargetSelection = .apiEndpoint,
        folderVaultID: UUID? = nil,
        configureEntry: (inout ScheduledExportEntry) -> Void = { _ in }
    ) -> UUID {
        let profileStore = ExportProfileStore(userDefaults: defaults)
        let settings = AdvancedExportSettings(userDefaults: defaults)
        Self.retainedSettings.append(settings)
        let profile = profileStore.add(
            name: profileName,
            settings: ExportSettingsSnapshot.from(settings),
            target: target,
            folderVaultID: folderVaultID
        )
        let entryStore = ScheduledExportEntryStore(userDefaults: defaults)
        var entry = ScheduledExportEntry(
            profileID: profile.id,
            isEnabled: true,
            frequency: .daily,
            preferredHour: 8
        )
        entry.enabledAt = date(year: 2026, month: 8, day: 1)
        configureEntry(&entry)
        XCTAssertTrue(entryStore.upsert(entry))
        return profile.id
    }

    // MARK: - Incremental runs (#457)

    func testIncrementalProfileRunExportsWholeWindowFirstThenOnlyChangedDays() async throws {
        let harness = ProfileSchedulingHarness()
        var current = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: current) {
            $0.lookbackDays = 7
            $0.onlyUpdateChangedDays = true
        }
        let source = ScriptedIncrementalChangeSource()
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("IncrementalProfileRun-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let runtime = IncrementalScheduledExportRuntime(
            store: IncrementalScheduledExportStore(directory: directory), changeSource: source)
        let manager = harness.makeManager(
            defaults: defaults, keychain: keychain, now: { current }, incrementalRuntime: runtime)

        // First run: no anchors yet, so the whole look-back window (Aug 3–9) is written.
        source.next = [IncrementalTypeChanges(
            typeIdentifier: "steps", startedWithoutAnchor: true, added: [], deletedUUIDs: [], newAnchor: Data("a1".utf8))]
        await manager.performCatchUpExportIfNeeded()
        XCTAssertEqual(harness.runnerDates.last, (3...9).map { date(year: 2026, month: 8, day: $0) })
        XCTAssertFalse(runtime.nextRunIsFull(profileID: profileID), "anchors commit after the successful run")
        XCTAssertEqual(runtime.lastSummary(profileID: profileID)?.mode, .full)

        // Next day: one sample was back-filled on Aug 6. Only Aug 6 plus yesterday (the
        // safety window) are written out of the Aug 4–10 window.
        current = date(year: 2026, month: 8, day: 11, hour: 12)
        source.next = [IncrementalTypeChanges(
            typeIdentifier: "steps", startedWithoutAnchor: false,
            added: [IncrementalSampleChange(
                uuid: UUID(),
                startDate: date(year: 2026, month: 8, day: 6, hour: 9),
                endDate: date(year: 2026, month: 8, day: 6, hour: 10))],
            deletedUUIDs: [], newAnchor: Data("a2".utf8))]
        await manager.performCatchUpExportIfNeeded()
        XCTAssertEqual(source.receivedAnchors.last?["steps"], Data("a1".utf8))
        XCTAssertEqual(harness.runnerDates.count, 2)
        XCTAssertEqual(harness.runnerDates.last, [
            date(year: 2026, month: 8, day: 6),
            date(year: 2026, month: 8, day: 10)
        ])
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty, "narrowed request clears after success")
        let summary = try XCTUnwrap(runtime.lastSummary(profileID: profileID))
        XCTAssertEqual(summary.mode, .incremental)
        XCTAssertEqual(summary.changedDayCount, 1)
        XCTAssertEqual(summary.unchangedDayCount, 5)
        XCTAssertEqual(
            ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)?.lastExportDate,
            date(year: 2026, month: 8, day: 11, hour: 8)
        )
    }

    func testIncrementalProfileRunFailureKeepsAnchorsForTheNextRun() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.lookbackDays = 3
        }
        let source = ScriptedIncrementalChangeSource()
        source.next = [IncrementalTypeChanges(
            typeIdentifier: "steps", startedWithoutAnchor: true, added: [], deletedUUIDs: [], newAnchor: Data("a1".utf8))]
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("IncrementalProfileRun-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let runtime = IncrementalScheduledExportRuntime(
            store: IncrementalScheduledExportStore(directory: directory), changeSource: source)
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(
                successCount: 0, totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .unknown) },
                completedDates: [])
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now }, incrementalRuntime: runtime)

        await manager.performCatchUpExportIfNeeded()

        XCTAssertEqual(harness.runnerDates.last?.count, 3)
        XCTAssertTrue(runtime.nextRunIsFull(profileID: profileID), "a failed run must not save anchors")
    }

    func testIncrementalAnchorsWaitForRecoveryOfTransientlyFailedDay() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.lookbackDays = 3
        }
        let source = ScriptedIncrementalChangeSource()
        source.next = [IncrementalTypeChanges(
            typeIdentifier: "steps", startedWithoutAnchor: true, added: [], deletedUUIDs: [], newAnchor: Data("a1".utf8))]
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("IncrementalProfileRun-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let runtime = IncrementalScheduledExportRuntime(
            store: IncrementalScheduledExportStore(directory: directory), changeSource: source)
        // Shaped like the orchestrator's result when one day's lossless capture
        // hit a transient failure: that day is not completed.
        var transient = true
        harness.resultProvider = { dates, _ in
            guard transient else {
                return ExportOrchestrator.ExportResult(
                    successCount: dates.count, totalCount: dates.count, failedDateDetails: [], completedDates: dates)
            }
            return ExportOrchestrator.ExportResult(
                successCount: dates.count - 1, totalCount: dates.count,
                failedDateDetails: [FailedDateDetail(date: dates[0], reason: .deviceLocked)],
                completedDates: Array(dates.dropFirst()))
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now }, incrementalRuntime: runtime)

        await manager.performCatchUpExportIfNeeded()

        XCTAssertTrue(runtime.nextRunIsFull(profileID: profileID), "anchors must not advance while a day is pending")
        XCTAssertFalse(try harness.pendingStore.loadAll().isEmpty, "the failed day stays pending")

        transient = false
        await manager.drainPendingExportsIfNeeded()

        XCTAssertFalse(runtime.nextRunIsFull(profileID: profileID), "anchors commit after recovery")
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }

    func testProfileWithSwitchOffKeepsReExportingTheWholeWindow() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.lookbackDays = 3
            $0.onlyUpdateChangedDays = false
        }
        let source = ScriptedIncrementalChangeSource()
        let runtime = IncrementalScheduledExportRuntime(
            store: IncrementalScheduledExportStore(directory: FileManager.default.temporaryDirectory
                .appendingPathComponent("IncrementalProfileRun-\(UUID().uuidString)", isDirectory: true)),
            changeSource: source)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now }, incrementalRuntime: runtime)

        await manager.performCatchUpExportIfNeeded()

        XCTAssertEqual(harness.runnerDates.last?.count, 3)
        XCTAssertTrue(source.receivedAnchors.isEmpty, "the switch off never queries HealthKit changes")
    }

    // MARK: - Wake-up evaluation

    func testAppActiveCatchUpRearmsProfileFallbackBeforeItsFirstOccurrence() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 7)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.enabledAt = self.date(year: 2026, month: 8, day: 10, hour: 6)
        }
        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now },
            systemSideEffectsEnabled: true
        )

        // The app-active delegate drains pending work, then catches up. A
        // restored profile-only schedule must arm a reminder even if no
        // occurrence is due and no settings were edited this launch.
        await manager.drainPendingExportsIfNeeded(trigger: .appActive)
        await manager.performCatchUpExportIfNeeded()
        for _ in 0..<100 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }

        XCTAssertFalse(manager.schedule.isEnabled, "profile scheduling owns automation")
        XCTAssertTrue(harness.runnerDates.isEmpty, "opening the app must not export a future occurrence")
        let armed = try XCTUnwrap(
            harness.notificationScheduler.allScheduledRequests.last,
            "opening a restored profile schedule must re-arm its local notification"
        )
        XCTAssertEqual(armed.profileID, profileID)
        XCTAssertEqual(armed.scheduledFireDate, date(year: 2026, month: 8, day: 10, hour: 8))
        XCTAssertTrue(try harness.pendingStore.loadAll().contains { $0.id == armed.id })

        let previousArmCount = harness.notificationScheduler.allScheduledRequests.count
        await manager.performCatchUpExportIfNeeded()
        for _ in 0..<100 where harness.notificationScheduler.allScheduledRequests.count == previousArmCount {
            await Task.yield()
        }
        XCTAssertGreaterThan(harness.notificationScheduler.allScheduledRequests.count, previousArmCount)
        XCTAssertEqual(harness.notificationScheduler.allScheduledRequests.last?.id, armed.id)
        XCTAssertEqual(try harness.pendingStore.loadAll().map(\.id), [armed.id])
        XCTAssertTrue(harness.runnerDates.isEmpty)
    }

    func testAppActiveCatchUpWithAllSchedulingDisabledDoesNotArmFallback() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 7)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.isEnabled = false
        }
        let manager = harness.makeManager(
            defaults: defaults, keychain: keychain, now: { now },
            systemSideEffectsEnabled: true
        )

        await manager.performCatchUpExportIfNeeded()

        XCTAssertTrue(harness.notificationScheduler.allScheduledRequests.isEmpty)
        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }

    func testAppActiveCatchUpRunsDueProfileWhenLegacyScheduleIsDisabled() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        await manager.drainPendingExportsIfNeeded(trigger: .appActive)
        await manager.performCatchUpExportIfNeeded()

        XCTAssertEqual(harness.runnerDates, [[date(year: 2026, month: 8, day: 9)]])
        XCTAssertEqual(harness.runnerTargets, [.apiEndpoint])
        XCTAssertEqual(
            ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)?.lastExportDate,
            date(year: 2026, month: 8, day: 10, hour: 8)
        )
    }

    func testAppActiveCatchUpPreservesDrainedProfileRecoveryWithoutSecondAttempt() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            exportTarget: .apiEndpoint,
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
            profileID: profileID,
            profileName: "Daily",
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(
                destination: try XCTUnwrap(harness.apiDestination), bindingID: nil
            ),
            calendar: calendar
        )
        try harness.pendingStore.upsert(request)
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(
                successCount: 0, totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .deviceLocked) }
            )
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        await manager.drainPendingExportsIfNeeded(trigger: .appActive)
        await manager.performCatchUpExportIfNeeded()

        XCTAssertEqual(harness.runnerDates.count, 1, "catch-up must not immediately retry work the drain just attempted")
        let retry = try XCTUnwrap(try harness.pendingStore.loadAll().first)
        XCTAssertEqual(retry.id, request.id)
        XCTAssertEqual(retry.dates, request.dates)
        XCTAssertNotNil(harness.notificationScheduler.immediateRequests[request.id])
    }

    func testAppActiveCatchUpRunsLegacyDespiteOtherProfileRecovery() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        harness.resultProvider = { dates, target in
            if target == .apiEndpoint {
                return ExportOrchestrator.ExportResult(
                    successCount: 0, totalCount: dates.count,
                    failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .deviceLocked) }
                )
            }
            return ExportOrchestrator.ExportResult(
                successCount: dates.count, totalCount: dates.count,
                failedDateDetails: [], completedDates: dates
            )
        }
        let manager = harness.makeManager(
            defaults: defaults, keychain: keychain, now: { now },
            schedule: ExportSchedule(
                isEnabled: true, frequency: .daily, preferredHour: 8,
                enabledAt: date(year: 2026, month: 8, day: 1)
            )
        )

        await manager.performCatchUpExportIfNeeded()

        XCTAssertEqual(harness.runnerTargets, [.apiEndpoint, .localIPhoneFolder])
        XCTAssertEqual(manager.schedule.lastExportDate, date(year: 2026, month: 8, day: 10, hour: 8))
        let retry = try XCTUnwrap(try harness.pendingStore.loadAll().first)
        XCTAssertEqual(retry.profileID, profileID)
        XCTAssertNotNil(harness.notificationScheduler.immediateRequests[retry.id])
    }

    func testDueProfileOccurrenceRunsProfileScopedExport() async throws {
        let harness = ProfileSchedulingHarness()
        // 2026-08-10 is a Monday; 08:00 slot has yesterday to export.
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )
        XCTAssertTrue(manager.hasEnabledProfileEntries)
        await manager.runDueProfileOccurrences()

        // One run: yesterday, via the profile's target, with destinations
        // adopted for the run profile and restored to the active profile.
        XCTAssertEqual(harness.runnerDates.count, 1)
        XCTAssertEqual(
            harness.runnerDates[0],
            [date(year: 2026, month: 8, day: 9)]
        )
        XCTAssertEqual(harness.runnerTargets, [ExportTargetSelection.apiEndpoint])
        XCTAssertEqual(harness.adoptedProfiles.first, "Daily")
        XCTAssertEqual(harness.adoptedProfiles.last, "Daily", "active profile restored")

        // The durable request carried profile identity (success clears the
        // persisted request, so assert against the captured notification).
        let scheduledRequests = harness.notificationScheduler.allScheduledRequests.map(\.profileName)
        XCTAssertEqual(scheduledRequests, ["Daily"])
        let captured = try XCTUnwrap(
            harness.notificationScheduler.allScheduledRequests.first
        )
        XCTAssertEqual(captured.profileID, profileID)
        XCTAssertEqual(captured.exportTarget, .apiEndpoint)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty, "full success clears the request")

        // Completed occurrences were recorded so the entry is no longer due.
        let entry = ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)
        XCTAssertNotNil(entry?.lastExportDate)
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 1, "entry no longer due")
    }

    // MARK: - Runs cut off by iOS

    /// iOS suspended the app midway through a clinic send: nothing had asked for time to finish,
    /// and the reminder was already gone, so nobody was told.
    func testScheduledRunHoldsBackgroundTimeAndItsReminderUntilItSucceeds() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        var heldDuringRun = 0
        var remindersDuringRun = 0
        harness.resultProvider = { dates, _ in
            heldDuringRun = harness.backgroundTimeHeld
            remindersDuringRun = harness.notificationScheduler.interruptedRunReminders.count
            return ExportOrchestrator.ExportResult(successCount: dates.count, totalCount: dates.count,
                failedDateDetails: [], completedDates: dates)
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        await manager.runDueProfileOccurrences()

        XCTAssertGreaterThan(heldDuringRun, 0)
        XCTAssertEqual(remindersDuringRun, 1)
        XCTAssertEqual(harness.backgroundTimeHeld, 0, "time is given back")
        XCTAssertTrue(harness.notificationScheduler.interruptedRunReminders.isEmpty)
    }

    func testFailedProfileRunKeepsItsReminderButLaterRetriesDoNotRepeatIt() async throws {
        let harness = ProfileSchedulingHarness()
        // The coordinator stamps attempts with the real clock, so this run uses it too. The slot is
        // half a day away so the hour below never reaches the next occurrence.
        var current = Date()
        let slot = (calendar.component(.hour, from: current) + 12) % 24
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: current) { $0.preferredHour = slot }
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(successCount: 0, totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .unknown) })
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { current })

        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.notificationScheduler.interruptedRunReminders.count, 1)

        current = current.addingTimeInterval(3_600)
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 2, "the next wake-up retries")
        XCTAssertTrue(harness.notificationScheduler.interruptedRunReminders.isEmpty)
        XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.count == 1,
            "a reminder already on the lock screen stays during a retry")
    }

    /// Two wake-ups at once: the second must not tell iOS it is done while the first still sends.
    func testSilentPushWaitsForARunAnotherWakeUpStarted() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        var release: CheckedContinuation<Void, Never>?
        harness.resultProvider = { dates, _ in
            await withCheckedContinuation { release = $0 }
            return ExportOrchestrator.ExportResult(successCount: dates.count, totalCount: dates.count,
                failedDateDetails: [], completedDates: dates)
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        let first = Task { @MainActor in await manager.runDueProfileOccurrences() }
        for _ in 0..<1_000 where release == nil { await Task.yield() }
        let running = try XCTUnwrap(release)

        var pushFinished = false
        let push = Task { @MainActor in
            await manager.performSilentPushExport(fireDate: nil, kind: .completedDay)
            pushFinished = true
        }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(pushFinished)

        running.resume()
        await first.value
        await push.value
        XCTAssertTrue(pushFinished)
        XCTAssertEqual(harness.runnerDates.count, 1, "the finished send is not repeated")
    }

    /// iOS never calls the app-delegate method in a scene-based app, so the retry on opening the app
    /// has to come from the notification, and only from there.
    func testAppDelegateHearsTheAppBecomeActiveOnce() {
        let center = NotificationCenter()
        let delegate = AppDelegate()
        var opened = 0
        delegate.observeAppBecomingActive(center: center) { opened += 1 }

        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)

        XCTAssertEqual(opened, 1)
        XCTAssertFalse(delegate.responds(to: #selector(UIApplicationDelegate.applicationDidBecomeActive(_:))))
    }

    /// Opening the app resumes a suspended run, which then fails on its dead connection. The person
    /// opened the app to retry, so the request must be sent again without another wake-up.
    func testOpeningTheAppRetriesARunThatFailsAfterBeingSuspended() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        var release: CheckedContinuation<Void, Never>?
        var runs = 0
        harness.resultProvider = { dates, _ in
            runs += 1
            if runs == 1 {
                await withCheckedContinuation { release = $0 }
                return ExportOrchestrator.ExportResult(successCount: 0, totalCount: dates.count,
                    failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .unknown) })
            }
            return ExportOrchestrator.ExportResult(successCount: dates.count, totalCount: dates.count,
                failedDateDetails: [], completedDates: dates)
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        let suspended = Task { @MainActor in await manager.runDueProfileOccurrences() }
        for _ in 0..<1_000 where release == nil { await Task.yield() }
        let running = try XCTUnwrap(release)

        let opened = Task { @MainActor in await manager.drainPendingExportsIfNeeded(trigger: .appActive) }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(runs, 1, "no second send while the first is unresolved")
        running.resume()
        await suspended.value
        await opened.value

        XCTAssertEqual(runs, 2)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
        XCTAssertTrue(harness.notificationScheduler.interruptedRunReminders.isEmpty)
    }

    func testMorningAPIProfileSendsFullLookbackAlongsideTodayRefresh() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 8)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { entry in
            entry.lookbackDays = 14
            entry.lastExportDate = self.date(year: 2026, month: 8, day: 9, hour: 8)
            entry.todayRefreshEnabled = true
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        await manager.runDueProfileOccurrences()

        let lookback = ExportOrchestrator.dateRange(
            from: date(year: 2026, month: 7, day: 27),
            to: date(year: 2026, month: 8, day: 9), calendar: calendar
        )
        XCTAssertEqual(harness.runnerDates.map(\.count).sorted(), [1, 14])
        XCTAssertTrue(harness.runnerDates.contains(lookback))
        XCTAssertTrue(harness.runnerDates.contains([calendar.startOfDay(for: now)]))
        XCTAssertTrue(harness.runnerTargets.allSatisfy { $0 == .apiEndpoint })
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 2, "neither occurrence repeats after success")
    }

    func testProfileLookbackRetryRunsOnlyFrozenResidualDatesAfterScheduleEdit() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 8)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { entry in
            entry.lookbackDays = 14
        }
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(
                successCount: 7, totalCount: dates.count,
                failedDateDetails: dates.dropFirst(7).map { FailedDateDetail(date: $0, reason: .fileWriteError) },
                completedDates: Array(dates.prefix(7))
            )
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.runDueProfileOccurrences()

        let pending = try XCTUnwrap(try harness.pendingStore.loadAll().first)
        XCTAssertEqual(pending.dates.count, 7)
        XCTAssertEqual(pending.originalRequestedDates.count, 14)
        ScheduledExportEntryStore(userDefaults: defaults).update(profileID: profileID) {
            $0.lookbackDays = 30
        }
        harness.resultProvider = nil
        await manager.runDueProfileOccurrences()

        XCTAssertEqual(harness.runnerDates.map(\.count), [14, 7])
        XCTAssertEqual(harness.runnerDates.last, pending.dates)
        XCTAssertEqual(harness.notificationScheduler.allScheduledRequests.last?.id, pending.id)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 2, "a completed residual satisfies the original occurrence")
    }

    /// A clinic send whose grant could not be renewed keeps its schedule and its days; a refusal
    /// for any other reason (sharing off, access ended) still pauses it.
    func testClinicSendWaitsForRenewalButPausesWhenRefused() async throws {
        for lapsed in [true, false] {
            let suite = "\(try XCTUnwrap(defaultsSuiteName)).\(lapsed)"
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let harness = ProfileSchedulingHarness()
            let now = date(year: 2026, month: 8, day: 10, hour: 9)
            let id = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { $0.catchUpMissedDays = true }
            let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now },
                                              clinicGrantLapsed: { lapsed })
            await manager.runDueProfileOccurrences()
            XCTAssertTrue(harness.runnerDates.isEmpty, "nothing is sent without a grant")
            XCTAssertEqual(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: id)?.isEnabled, lapsed)
            if lapsed { XCTAssertEqual(try harness.pendingStore.loadAll().first?.dates.count, 9) }
        }
    }

    /// Failed days wait in their own retry, so the next day's catch-up does not send them twice.
    func testCatchUpLeavesDaysThatAlreadyWaitForARetry() async throws {
        let harness = ProfileSchedulingHarness()
        nonisolated(unsafe) var now = date(year: 2026, month: 8, day: 10, hour: 9)
        _ = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.catchUpMissedDays = true
            $0.lastExportDate = self.date(year: 2026, month: 8, day: 7, hour: 8)
        }
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(successCount: 0, totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .apiUploadFailed) })
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.map(\.count), [3], "7, 8 and 9 August")

        now = date(year: 2026, month: 8, day: 11, hour: 9)
        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.last, [date(year: 2026, month: 8, day: 10)])
        XCTAssertEqual(Set(try harness.pendingStore.loadAll().flatMap(\.dates)).count, 4)
    }

    private struct UnavailablePendingStore: PendingExportStoring {
        enum Failure: Error { case unavailable }
        let failOnRead: Bool
        func loadAll() throws -> [PendingExportRequest] {
            if failOnRead { throw Failure.unavailable }
            return []
        }
        func upsert(_ request: PendingExportRequest) throws { throw Failure.unavailable }
        func remove(id: UUID) throws { throw Failure.unavailable }
        func clearCompletedRequests(ids: Set<UUID>) throws { throw Failure.unavailable }
        func notificationIdentifier(for request: PendingExportRequest) -> String {
            ExportNotificationIdentifiers.pendingExport(for: request)
        }
    }

    func testProfileOccurrenceDoesNotExpandWindowWhenPendingStorageFails() async {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 8)
        let previousSuccess = date(year: 2026, month: 8, day: 9, hour: 8)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { entry in
            entry.lookbackDays = 14
            entry.lastExportDate = previousSuccess
        }
        for failOnRead in [true, false] {
            let manager = harness.makeManager(
                defaults: defaults, keychain: keychain, now: { now },
                pendingStoreOverride: UnavailablePendingStore(failOnRead: failOnRead)
            )
            await manager.runDueProfileOccurrences()
        }
        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertEqual(
            ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)?.lastExportDate,
            previousSuccess
        )
    }

    func testBlockedImportedProfileDisablesEntryBeforeDestinationOrExportWork() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )
        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now },
            isProfileBlocked: { $0 == profileID }
        )

        await manager.runDueProfileOccurrences()

        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertTrue(harness.adoptedProfiles.isEmpty)
        XCTAssertEqual(
            ScheduledExportEntryStore(userDefaults: defaults)
                .entry(profileID: profileID)?.isEnabled,
            false
        )
        guard case .failure(let reason) = manager.notificationExportResult?.status else {
            return XCTFail("Expected a blocked-profile scheduling failure")
        }
        XCTAssertEqual(reason, SharedSetupV2ExecutionGate.blockedExecutionMessage)
    }

    func testDueLocalProfileHistoryCapturesProfileAndRefreshedFolderName() async throws {
        let history = ExportHistoryManager.shared
        history.clearHistory()
        defer { history.clearHistory() }

        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let destinationStore = ProfileDestinationStore(
            userDefaults: defaults,
            keychain: keychain
        )
        let destination = destinationStore.upsertVault(
            name: "Old Folder Name",
            standardizedPath: "/private/health-exports",
            bookmarkData: Data("old-bookmark".utf8)
        )
        _ = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now,
            profileName: "Research",
            target: .localIPhoneFolder,
            folderVaultID: destination.id
        )

        let harness = ProfileSchedulingHarness()
        harness.resultProvider = { dates, _ in
            // Destination adoption can refresh a stale bookmark/name through
            // a separate store instance while SchedulingManager is alive.
            let refreshedStore = ProfileDestinationStore(
                userDefaults: self.defaults,
                keychain: self.keychain
            )
            refreshedStore.updateVault(
                id: destination.id,
                name: "Research Exports",
                standardizedPath: "/private/health-exports",
                bookmarkData: Data("refreshed-bookmark".utf8),
                identity: nil
            )
            return ExportOrchestrator.ExportResult(
                successCount: dates.count,
                totalCount: dates.count,
                failedDateDetails: [],
                completedDates: dates
            )
        }
        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )

        await manager.runDueProfileOccurrences()

        let entry = try XCTUnwrap(history.history.first)
        XCTAssertEqual(entry.source, .scheduled)
        XCTAssertEqual(entry.exportTarget, .localIPhoneFolder)
        XCTAssertEqual(entry.profileName, "Research")
        XCTAssertEqual(entry.targetLabel, "iPhone: Research Exports")
        XCTAssertFalse(entry.targetLabel?.contains("/private/") == true)
        XCTAssertFalse(entry.targetLabel?.contains("bookmark") == true)
    }

    func testTwoProfilesAtSameMinuteBothRun() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now,
            profileName: "Daily"
        )
        let weeklySettings = AdvancedExportSettings(userDefaults: defaults)
        Self.retainedSettings.append(weeklySettings)
        let profileStore = ExportProfileStore(userDefaults: defaults)
        let weekly = profileStore.add(
            name: "Weekly",
            settings: ExportSettingsSnapshot.from(weeklySettings),
            target: .apiEndpoint
        )
        let entryStore = ScheduledExportEntryStore(userDefaults: defaults)
        var weeklyEntry = ScheduledExportEntry(
            profileID: weekly.id,
            isEnabled: true,
            frequency: .weekly,
            weekday: 1,
            lookbackDays: 7
        )
        weeklyEntry.enabledAt = date(year: 2026, month: 8, day: 1)
        XCTAssertTrue(entryStore.upsert(weeklyEntry))

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )
        await manager.runDueProfileOccurrences()

        // Per-profile in-flight identity: both ran despite the shared minute.
        XCTAssertEqual(harness.runnerTargets.count, 2)
        let sortedDateCounts = harness.runnerDates.map { $0.count }.sorted()
        XCTAssertEqual(sortedDateCounts, [1, 7], "daily exports yesterday; weekly exports 7 days")
        let requestProfiles = harness.notificationScheduler.allScheduledRequests
            .compactMap(\.profileName)
            .sorted()
        XCTAssertEqual(requestProfiles, ["Daily", "Weekly"])
    }

    func testDisabledEntryNeverRuns() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        ) { entry in
            entry.isEnabled = false
        }

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )
        XCTAssertFalse(manager.hasEnabledProfileEntries)
        await manager.runDueProfileOccurrences()
        XCTAssertTrue(harness.runnerDates.isEmpty)
        _ = profileID
    }

    /// A record this build cannot read is hidden, not deleted, so its schedule must survive.
    func testEntryWithUnreadableProfileKeepsItsSchedule() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let before = ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)
        try rewriteStoredSettings { $0["settingFromAnotherVersion"] = "x" }
        XCTAssertNil(ExportProfileStore(userDefaults: defaults).profile(id: profileID))

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.runDueProfileOccurrences()

        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertEqual(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID), before)

        try rewriteStoredSettings { $0["settingFromAnotherVersion"] = nil }
        let updated = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await updated.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 1, "the schedule runs once the profile is readable")
    }

    /// iOS refuses reminders without notification permission; the export must still run.
    func testRefusedReminderDoesNotStopDueExport() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let manager = harness.makeManager(
            defaults: defaults, keychain: keychain, now: { now },
            notificationSchedulerOverride: RefusingNotificationScheduler())

        await manager.runDueProfileOccurrences()

        XCTAssertEqual(harness.runnerDates.count, 1)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
        XCTAssertNotNil(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)?.lastExportDate)
    }

    func testRestoredScheduleRunsItsMissedOccurrence() async throws {
        let harness = ProfileSchedulingHarness()
        let switchedOffAt = date(year: 2026, month: 12, day: 24, hour: 9)
        let now = date(year: 2026, month: 12, day: 26, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let ledger = CoverageLedgerStore(fileURL: nil, now: { switchedOffAt })
        ScheduledExportEntryStore(userDefaults: defaults).update(profileID: profileID) { $0.isEnabled = false }
        ledger.recordScheduleTransition(profileID: profileID, isEnabled: false)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        XCTAssertFalse(manager.isSchedulingActive)
        manager.restoreSchedulesSwitchedOffWhileProfilesWereHidden(ledgerStore: ledger, userDefaults: defaults)
        XCTAssertTrue(manager.isSchedulingActive)

        await manager.runDueProfileOccurrences()
        XCTAssertEqual(harness.runnerDates.count, 1)
    }

    private func rewriteStoredSettings(_ change: (inout [String: Any]) -> Void) throws {
        var touched = 0
        for (key, value) in defaults.dictionaryRepresentation() where key.hasPrefix("exportProfiles.") {
            guard let data = value as? Data, let root = try? JSONSerialization.jsonObject(with: data) else { continue }
            func edit(_ records: [[String: Any]]) -> [[String: Any]] {
                records.map { record in
                    var record = record
                    guard var settings = record["settings"] as? [String: Any] else { return record }
                    change(&settings); record["settings"] = settings; touched += 1
                    return record
                }
            }
            if let list = root as? [[String: Any]] {
                defaults.set(try JSONSerialization.data(withJSONObject: edit(list)), forKey: key)
            } else if var envelope = root as? [String: Any], let list = envelope["records"] as? [[String: Any]] {
                envelope["records"] = edit(list)
                defaults.set(try JSONSerialization.data(withJSONObject: envelope), forKey: key)
            }
        }
        XCTAssertGreaterThan(touched, 0, "precondition: a stored profile was edited")
    }

    private final class RefusingNotificationScheduler: ExportNotificationScheduling {
        struct Refused: Error {}
        var fallbackDelay: TimeInterval { 60 }
        func schedulePendingExportNotification(for request: PendingExportRequest) async throws { throw Refused() }
        func sendImmediatePendingExportNotification(for request: PendingExportRequest) async throws { throw Refused() }
        func cancelPendingExportNotification(id: PendingExportRequest.ID) {}
    }

    func testEntryWithMissingProfileIsDisabledNotRun() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        // Seed an entry with no matching profile.
        let orphanProfileID = UUID()
        let entryStore = ScheduledExportEntryStore(userDefaults: defaults)
        var entry = ScheduledExportEntry(
            profileID: orphanProfileID,
            isEnabled: true,
            frequency: .daily,
            preferredHour: 8
        )
        entry.enabledAt = date(year: 2026, month: 8, day: 1)
        XCTAssertTrue(entryStore.upsert(entry))

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )
        await manager.runDueProfileOccurrences()

        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertFalse(
            ScheduledExportEntryStore(userDefaults: defaults)
                .entry(profileID: orphanProfileID)?.isEnabled ?? true,
            "orphaned entry disabled instead of running the wrong profile"
        )
    }

    // MARK: - Pending profile requests gate on their entry

    func testDrainSkipsPendingProfileRequestWhenEntryDisabled() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )

        // Queue a profile request with the entry disabled afterward.
        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            profileID: profileID,
            profileName: "Daily"
        )
        try harness.pendingStore.upsert(request)
        ScheduledExportEntryStore(userDefaults: defaults).update(profileID: profileID) {
            $0.isEnabled = false
        }

        await manager.drainPendingExportsIfNeeded(trigger: .appActive)

        XCTAssertTrue(harness.runnerDates.isEmpty, "disabled entry must not drain its pending request")
    }

    /// Tapping a recovery notification whose profile entry was disabled
    /// reports why instead of returning silently (mirrors the legacy-disabled
    /// tap surface).
    func testTapWithDisabledProfileEntrySurfacesDisabledResult() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            profileID: profileID,
            profileName: "Daily"
        )
        try harness.pendingStore.upsert(request)
        ScheduledExportEntryStore(userDefaults: defaults).update(profileID: profileID) {
            $0.isEnabled = false
        }

        await manager.performPendingExport(requestId: request.id, source: .scheduled)

        XCTAssertTrue(harness.runnerDates.isEmpty)
        guard case .failure(let reason) = manager.notificationExportResult?.status else {
            XCTFail("Expected a failure result for the disabled-entry tap")
            return
        }
        XCTAssertTrue(reason.contains("Daily"), "the result names the disabled profile: \(reason)")
    }

    func testDrainRunsPendingProfileRequestWithDestinations() async throws {
        let history = ExportHistoryManager.shared
        history.clearHistory()
        defer { history.clearHistory() }

        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )

        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            exportTarget: .apiEndpoint,
            settingsSnapshot: ExportSettingsSnapshot.from(
                AdvancedExportSettings(userDefaults: defaults)
            ),
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
            profileID: profileID,
            profileName: "Daily",
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil)
        )
        Self.retainedSettings.append(AdvancedExportSettings(userDefaults: defaults))
        try harness.pendingStore.upsert(request)

        await manager.drainPendingExportsIfNeeded(trigger: .appActive)

        XCTAssertEqual(harness.runnerDates.count, 1)
        XCTAssertEqual(harness.adoptedProfiles.first, "Daily")
        XCTAssertEqual(harness.adoptedProfiles.last, "Daily", "active profile restored after drain")
        let recorded = try XCTUnwrap(history.history.first)
        XCTAssertEqual(recorded.profileName, "Daily")
        XCTAssertEqual(recorded.exportTarget, .apiEndpoint)
        XCTAssertNotNil(recorded.targetLabel)
        XCTAssertNotEqual(recorded.targetLabel, "Daily", "target provenance is not the profile name")
    }

    func testManagerObservesScheduleEditsSavedThroughSeparateStoreInstance() async throws {
        let harness = ProfileSchedulingHarness()
        // 2026-08-10 12:00: today's 08:00 slot has passed, so the seeded
        // daily 08:00 entry's next occurrence is tomorrow at 08:00.
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now
        )

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now }
        )

        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        let tomorrow0800 = calendar.date(
            byAdding: .day,
            value: 1,
            to: date(year: 2026, month: 8, day: 10, hour: 8)
        )!
        XCTAssertEqual(
            manager.getNextExportDescription(),
            formatter.string(from: tomorrow0800),
            "baseline next occurrence is tomorrow 08:00"
        )

        // The UI coordinator saves an edit through its own store instance;
        // the manager's store must not keep serving its cached snapshot.
        let uiEntryStore = ScheduledExportEntryStore(userDefaults: defaults, now: { now })
        XCTAssertTrue(uiEntryStore.update(profileID: profileID) { entry in
            entry.preferredHour = 20
        })
        manager.refreshScheduledAutomation()

        let today2000 = date(year: 2026, month: 8, day: 10, hour: 20)
        XCTAssertEqual(
            manager.getNextExportDescription(),
            formatter.string(from: today2000),
            "next-export status must reflect the just-saved 20:00 edit"
        )

        // Disabling the entry through the UI-side store deactivates scheduling
        // on the manager's next evaluation without an intervening reload.
        XCTAssertTrue(uiEntryStore.update(profileID: profileID) { $0.isEnabled = false })
        manager.refreshScheduledAutomation()
        XCTAssertFalse(manager.hasEnabledProfileEntries)
        XCTAssertFalse(manager.isSchedulingActive)
        XCTAssertNil(manager.getNextExportDescription())
    }

    /// The +60s fallback notification armed for a profile occurrence must
    /// carry the profile's context. A legacy-shaped armed request can never
    /// run from a tap while the legacy schedule is off, which surfaced as
    /// "Export Failed — Scheduling is disabled" on notification tap.
    func testProfileOccurrenceFallbackNotificationIsProfileScopedAndRunsOnTap() async throws {
        let harness = ProfileSchedulingHarness()
        // Arming manager sees today 12:00 (today's 08:00 slot passed → arms
        // tomorrow 08:00); the tapping manager sees tomorrow 09:00, after the
        // armed occurrence fired.
        let armNow = date(year: 2026, month: 8, day: 10, hour: 12)
        let tapNow = date(year: 2026, month: 8, day: 11, hour: 9)
        let profileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: armNow
        )

        let armingManager = harness.makeManager(defaults: defaults, keychain: keychain, now: { armNow })
        armingManager.scheduleBackgroundTask()

        for _ in 0..<50 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }
        let armed = try XCTUnwrap(
            harness.notificationScheduler.allScheduledRequests.last,
            "fallback notification must be armed for the profile occurrence"
        )
        XCTAssertEqual(armed.profileID, profileID)
        XCTAssertEqual(armed.profileName, "Daily")
        XCTAssertEqual(armed.exportTarget, .apiEndpoint)
        XCTAssertEqual(armed.scheduledFireDate, date(year: 2026, month: 8, day: 11, hour: 8))
        XCTAssertTrue(try harness.pendingStore.loadAll().contains { $0.id == armed.id })

        let tappingManager = harness.makeManager(defaults: defaults, keychain: keychain, now: { tapNow })
        let tracker = NotificationExportActivityTracker.shared
        tracker.clear()
        defer { tracker.clear() }

        await tappingManager.performPendingExport(requestId: armed.id, source: .scheduled)

        XCTAssertEqual(
            harness.runnerDates.map { $0.map { calendar.startOfDay(for: $0) } },
            [[calendar.startOfDay(for: date(year: 2026, month: 8, day: 10))]],
            "tap must export the profile occurrence's exact date window"
        )
        XCTAssertFalse(
            tappingManager.notificationExportResult.map { !$0.isSuccess } ?? false,
            "tap must not surface 'Scheduling is disabled' while entries are scheduled"
        )
        XCTAssertFalse(try harness.pendingStore.loadAll().contains { $0.id == armed.id })
        XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.contains(armed.id))
    }

    /// Tapping a stale legacy-shaped pending request while profile entries
    /// own scheduling discards the obsolete request and honors the tap with
    /// due profile work instead of failing with "Scheduling is disabled".
    func testTapOfLegacyPendingRequestWithProfileSchedulingDiscardsAndRunsDueWork() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)

        let legacyRequest = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 10, hour: 8),
            calendar: calendar
        )
        try harness.pendingStore.upsert(legacyRequest)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        await manager.performPendingExport(requestId: legacyRequest.id, source: .scheduled)

        XCTAssertEqual(harness.runnerDates.count, 1, "tap runs due profile work")
        XCTAssertNil(
            manager.notificationExportResult,
            "no failure modal while entries actively own scheduling"
        )
        XCTAssertFalse(try harness.pendingStore.loadAll().contains { $0.id == legacyRequest.id })
        XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.contains(legacyRequest.id))
    }

    /// The worker mirrors the coalesced entry schedule, so a silent push must
    /// wake entry evaluation even when the legacy schedule is off.
    func testSilentPushRunsDueProfileOccurrencesWhenLegacyScheduleDisabled() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.performSilentPushExport(fireDate: nil, kind: .completedDay)

        XCTAssertEqual(harness.runnerDates.count, 1, "silent push wakes due profile occurrences")
    }

    // MARK: - Preserved-retry survival (audit finding 1)

    /// A device-locked occurrence preserves its retry request and immediate
    /// recovery notification; the post-run re-arm must not destroy either.
    func testDeviceLockedProfileRetrySurvivesPostRunRearm() async throws {
        let harness = ProfileSchedulingHarness()
        // Occurrence fired 08:00; now 08:05 so the +60s fallback window has
        // already passed — the retry is a preserved request, not an armed one.
        let now = date(year: 2026, month: 8, day: 10, hour: 8, minute: 5)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .deviceLocked) }
            )
        }

        // systemSideEffectsEnabled so runDueProfileOccurrences' re-arm line
        // actually executes (BGTaskScheduler.submit is skipped in unit tests).
        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now },
            systemSideEffectsEnabled: true
        )

        await manager.runDueProfileOccurrences()
        // Let the re-arm's fallback-arming Task settle.
        for _ in 0..<50 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }

        let stored = try harness.pendingStore.loadAll()
        let retry = try XCTUnwrap(
            stored.first { $0.profileID == profileID },
            "device-locked retry request must survive the post-run re-arm"
        )
        XCTAssertEqual(retry.scheduledFireDate, date(year: 2026, month: 8, day: 10, hour: 8))
        XCTAssertNotNil(
            harness.notificationScheduler.immediateRequests[retry.id],
            "immediate recovery notification must remain armed"
        )
        XCTAssertTrue(
            harness.notificationScheduler.allScheduledRequests.contains { $0.profileID == profileID },
            "the re-arm still armed the next occurrence's fallback (re-arm ran)"
        )
    }

    /// A schedule edit re-arms automation (the refreshScheduledAutomation Task
    /// body); a preserved past retry must survive that re-arm.
    func testPreservedPastRetrySurvivesEditRearm() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)

        let preserved = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 8)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 9, hour: 8),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 9, hour: 9),
            exportTarget: .apiEndpoint,
            calendar: calendar
        )
        try harness.pendingStore.upsert(preserved)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        // The exact code refreshScheduledAutomation runs after an entry edit.
        manager.scheduleBackgroundTask()
        for _ in 0..<50 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }

        XCTAssertTrue(
            try harness.pendingStore.loadAll().contains { $0.id == preserved.id },
            "a preserved retry whose fallback fired must survive the edit re-arm"
        )
        XCTAssertFalse(harness.notificationScheduler.canceledRequestIDs.contains(preserved.id))
    }

    /// Disabling automation (cancelBackgroundTask) still cancels fallbacks
    /// that have not fired yet, while a preserved retry stays recoverable.
    func testDisablePathCancelsArmedFutureFallbackButPreservesFiredRetry() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)

        let armedFuture = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 10)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 11, hour: 8),
            scheduledKind: .completedDay,
            createdAt: now,
            exportTarget: .apiEndpoint,
            calendar: calendar
        )
        let preservedRetry = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 8)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 9, hour: 8),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 9, hour: 9),
            exportTarget: .apiEndpoint,
            calendar: calendar
        )
        try harness.pendingStore.upsert(armedFuture)
        try harness.pendingStore.upsert(preservedRetry)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        manager.cancelBackgroundTask()

        let remaining = try harness.pendingStore.loadAll()
        XCTAssertFalse(remaining.contains { $0.id == armedFuture.id }, "armed-future fallback is canceled")
        XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.contains(armedFuture.id))
        XCTAssertTrue(remaining.contains { $0.id == preservedRetry.id }, "fired retry stays recoverable")
        XCTAssertFalse(harness.notificationScheduler.canceledRequestIDs.contains(preservedRetry.id))
    }

    // MARK: - Dual-mode wake-ups (audit finding 2)

    /// With the legacy schedule and a profile entry both enabled, one silent
    /// push runs both windows: the entry's dates and the legacy schedule's.
    /// A preserved retry marked attempted survives bulk fallback cancellation
    /// even while its fallback window is still open — the window heuristic
    /// alone could not distinguish a fresh retry from an armed fallback, so
    /// re-arms and edits within 60s of a device-locked run destroyed the
    /// recovery surface. An unmarked in-window request is still canceled.
    func testFreshPreservedRetryWithinFallbackWindowSurvivesBulkCancel() async throws {
        let harness = ProfileSchedulingHarness()
        // fireDate 11:50 → fallback window closes 11:51; now is 11:55 with an
        // armed-future fallback at 12:30 — both inside/across the boundary.
        let now = date(year: 2026, month: 8, day: 10, hour: 11, minute: 55)
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)

        let freshRetry = PendingExportRequest(
            id: UUID(uuidString: "C1C1C1C1-C1C1-C1C1-C1C1-C1C1C1C1C1C1")!,
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 11, minute: 50),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 10, hour: 11, minute: 50),
            exportTarget: .apiEndpoint,
            attemptedAt: date(year: 2026, month: 8, day: 10, hour: 11, minute: 54),
            calendar: calendar
        )
        let armedFuture = PendingExportRequest(
            id: UUID(uuidString: "C2C2C2C2-C2C2-C2C2-C2C2-C2C2C2C2C2C2")!,
            dates: [date(year: 2026, month: 8, day: 10)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 11, hour: 8),
            scheduledKind: .completedDay,
            createdAt: now,
            exportTarget: .apiEndpoint,
            calendar: calendar
        )
        try harness.pendingStore.upsert(freshRetry)
        try harness.pendingStore.upsert(armedFuture)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        manager.scheduleBackgroundTask()
        for _ in 0..<50 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }

        let stored = try harness.pendingStore.loadAll()
        XCTAssertTrue(
            stored.contains { $0.id == freshRetry.id },
            "an attempted retry must survive bulk cancel even inside its fallback window"
        )
        XCTAssertFalse(
            stored.contains { $0.id == armedFuture.id },
            "an unmarked armed-future fallback must still be cleared by re-arm"
        )
        XCTAssertFalse(harness.notificationScheduler.canceledRequestIDs.contains(freshRetry.id))
    }

    /// End-to-end reviewer scenario: a device-locked profile run preserves a
    /// retry seconds after its fire date; the wake-up's own re-arm (and a
    /// legacy didSet-driven refresh in the same wake-up) must not destroy it.
    func testDeviceLockedRunPreservesInWindowRetryAcrossDualModeRearm() async throws {
        let harness = ProfileSchedulingHarness()
        // Occurrence fired 08:00; now 08:01 — the +60s fallback window is
        // STILL OPEN, so only the attempted marker can protect the retry.
        let now = date(year: 2026, month: 8, day: 10, hour: 8, minute: 1)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        harness.resultProvider = { dates, target in
            // The profile occurrence (API endpoint) fails device-locked; the
            // legacy occurrence (local folder) succeeds, driving the legacy
            // `schedule = updated` didSet re-arm with default bulk cancel.
            if target == .apiEndpoint {
                return ExportOrchestrator.ExportResult(
                    successCount: 0,
                    totalCount: dates.count,
                    failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .deviceLocked) }
                )
            }
            return ExportOrchestrator.ExportResult(
                successCount: dates.count,
                totalCount: dates.count,
                failedDateDetails: [],
                completedDates: dates
            )
        }

        // Dual-mode: legacy schedule also enabled so the legacy leg's success
        // writes `schedule = updated` and didSet re-arms automation — the
        // exact path that previously destroyed the fresh profile retry.
        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now },
            schedule: ExportSchedule(isEnabled: true, frequency: .daily, preferredHour: 8),
            systemSideEffectsEnabled: true
        )

        await manager.performSilentPushExport(fireDate: nil, kind: .completedDay)
        for _ in 0..<100 where harness.notificationScheduler.allScheduledRequests.isEmpty {
            await Task.yield()
        }

        let stored = try harness.pendingStore.loadAll()
        let retry = try XCTUnwrap(
            stored.first { $0.profileID == profileID },
            "the in-window device-locked retry must survive the dual-mode wake-up's re-arms"
        )
        XCTAssertNotNil(retry.attemptedAt, "the preserved retry is marked attempted")
        XCTAssertNotNil(
            harness.notificationScheduler.immediateRequests[retry.id],
            "immediate recovery notification must remain armed"
        )
    }

    func testSilentPushDualModeRunsEntryAndLegacyOccurrences() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        // Weekly entry (7-day window) beside a daily legacy schedule (1 day).
        seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { entry in
            entry.frequency = .weekly
            entry.weekday = 1
            entry.lookbackDays = 7
        }
        let legacySchedule = ExportSchedule(
            isEnabled: true,
            frequency: .daily,
            preferredHour: 8,
            enabledAt: date(year: 2026, month: 8, day: 1)
        )

        let manager = harness.makeManager(
            defaults: defaults,
            keychain: keychain,
            now: { now },
            schedule: legacySchedule
        )

        await manager.performSilentPushExport(fireDate: nil, kind: .completedDay)

        XCTAssertEqual(harness.runnerDates.count, 2, "both entry and legacy occurrences run")
        let sortedDateCounts = harness.runnerDates.map { $0.count }.sorted()
        XCTAssertEqual(sortedDateCounts, [1, 7], "legacy daily exports 1 day; entry weekly exports 7")
        XCTAssertEqual(
            Set(harness.runnerTargets),
            Set([ExportTargetSelection.apiEndpoint, legacySchedule.target]),
            "entry runs its profile target; legacy runs the schedule target"
        )
    }

    // MARK: - Stale profile retries (audit finding 3)

    /// A retry preserved before an entry's current enabled period is
    /// discarded by the app-active drain; one fired after it still runs.
    func testDrainDiscardsStaleProfileRetryButRunsFreshOne() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) { entry in
            // Re-enabled this morning at 07:00.
            entry.enabledAt = date(year: 2026, month: 8, day: 10, hour: 7)
        }

        let staleRetry = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 6)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 7, hour: 8),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 7, hour: 9),
            exportTarget: .apiEndpoint,
            profileID: profileID,
            profileName: "Daily",
            calendar: calendar
        )
        let freshRetry = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)],
            source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            scheduledKind: .completedDay,
            createdAt: date(year: 2026, month: 8, day: 10, hour: 9),
            exportTarget: .apiEndpoint,
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
            profileID: profileID,
            profileName: "Daily",
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil),
            calendar: calendar
        )
        try harness.pendingStore.upsert(staleRetry)
        try harness.pendingStore.upsert(freshRetry)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.drainPendingExportsIfNeeded(trigger: .appActive)

        XCTAssertEqual(harness.runnerDates.count, 1, "only the fresh retry runs")
        XCTAssertEqual(harness.runnerDates.first, [calendar.startOfDay(for: date(year: 2026, month: 8, day: 9))])
        let remaining = try harness.pendingStore.loadAll()
        XCTAssertFalse(remaining.contains { $0.id == staleRetry.id }, "stale retry discarded")
        XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.contains(staleRetry.id))
    }

    // MARK: - Per-profile pending dedupe (audit finding 4)

    /// Two profiles' retries at the same fire minute must not block each
    /// other: the occurrence gate is per profile, not a shared fire minute.
    func testConcurrentProfileRetriesAtSameFireMinuteBothRun() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 9)
        let firstProfileID = seedDueDailyProfile(
            defaults: defaults,
            keychain: keychain,
            now: now,
            profileName: "First"
        )
        let profileStore = ExportProfileStore(userDefaults: defaults)
        let settings = AdvancedExportSettings(userDefaults: defaults)
        Self.retainedSettings.append(settings)
        let second = profileStore.add(
            name: "Second",
            settings: ExportSettingsSnapshot.from(settings),
            target: .apiEndpoint
        )
        let entryStore = ScheduledExportEntryStore(userDefaults: defaults)
        var secondEntry = ScheduledExportEntry(
            profileID: second.id,
            isEnabled: true,
            frequency: .daily,
            preferredHour: 8
        )
        // Explicit historical enable period: the default would stamp Date()
        // (test-host wall clock), which the enabledAt discard would treat the
        // retry as stale.
        secondEntry.enabledAt = date(year: 2026, month: 8, day: 1)
        XCTAssertTrue(entryStore.upsert(secondEntry))

        let fireMinute = date(year: 2026, month: 8, day: 10, hour: 8)
        func retry(profileID: UUID) -> PendingExportRequest {
            PendingExportRequest(
                dates: [date(year: 2026, month: 8, day: 9)],
                source: .scheduled,
                scheduledFireDate: fireMinute,
                scheduledKind: .completedDay,
                createdAt: date(year: 2026, month: 8, day: 10, hour: 8, minute: 30),
                exportTarget: .apiEndpoint,
                sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
                profileID: profileID,
                profileName: profileID == firstProfileID ? "First" : "Second",
                apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil),
                calendar: calendar
            )
        }
        let firstRetry = retry(profileID: firstProfileID)
        let secondRetry = retry(profileID: second.id)
        try harness.pendingStore.upsert(firstRetry)
        try harness.pendingStore.upsert(secondRetry)

        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })

        var continuation: CheckedContinuation<Void, Never>?
        var suspendNextRunner = true
        harness.resultProvider = { dates, _ in
            if suspendNextRunner {
                suspendNextRunner = false
                await withCheckedContinuation { pending in
                    continuation = pending
                }
            }
            return ExportOrchestrator.ExportResult(
                successCount: dates.count,
                totalCount: dates.count,
                failedDateDetails: [],
                completedDates: dates
            )
        }

        let firstTask = Task { @MainActor in
            await manager.performPendingExport(requestId: firstRetry.id, source: .scheduled)
        }
        for _ in 0..<10 where continuation == nil {
            await Task.yield()
        }
        XCTAssertNotNil(continuation, "first retry's runner should suspend")

        let secondTask = Task { @MainActor in
            await manager.performPendingExport(requestId: secondRetry.id, source: .scheduled)
        }
        for _ in 0..<20 where harness.runnerDates.count < 2 {
            await Task.yield()
        }

        XCTAssertEqual(
            harness.runnerDates.count,
            2,
            "the second profile's retry at the same fire minute must not be blocked by the first"
        )

        continuation?.resume()
        await firstTask.value
        await secondTask.value
        XCTAssertEqual(harness.runnerDates.count, 2)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty, "both retries completed and cleared")
    }

    func testHistoricalOrDisabledTodayRefreshRecoveryIsDiscardedWithoutExport() async throws {
        for historical in [true, false] {
            let harness = ProfileSchedulingHarness()
            let now = date(year: 2026, month: 8, day: 10, hour: 12)
            let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
                $0.todayRefreshEnabled = historical
            }
            let fire = historical ? date(year: 2026, month: 8, day: 9, hour: 11)
                : date(year: 2026, month: 8, day: 10, hour: 11)
            let request = PendingExportRequest(
                dates: [fire], source: .scheduled, scheduledFireDate: fire,
                scheduledKind: .todayRefresh, exportTarget: .apiEndpoint, profileID: profileID,
                apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil),
                calendar: calendar
            )
            try harness.pendingStore.upsert(request)
            let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
            await manager.drainPendingExportsIfNeeded()
            XCTAssertTrue(harness.runnerDates.isEmpty)
            XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
            XCTAssertTrue(harness.notificationScheduler.canceledRequestIDs.contains(request.id))
        }
    }

    func testAPIRecoveryBlocksChangedURLCredentialMissingDestinationAndLegacyIdentity() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let original = syntheticScheduledAPIDestination()
        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)], source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            exportTarget: .apiEndpoint, profileID: profileID,
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: original, bindingID: nil)
        )
        try harness.pendingStore.upsert(request)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        for destination in [syntheticScheduledAPIDestination(url: "https://other.example.com/ingest"),
                            syntheticScheduledAPIDestination(authorization: "Bearer rotated-synthetic"), nil] {
            harness.apiDestination = destination
            await manager.performPendingExport(requestId: request.id)
            XCTAssertTrue(harness.runnerDates.isEmpty)
            XCTAssertEqual(try harness.pendingStore.loadAll(), [request], "retain blocked recovery, do not reinterpret it")
            guard case .failure(let message) = manager.notificationExportResult?.status else {
                return XCTFail("Expected destination-verification failure")
            }
            XCTAssertTrue(message.contains("Discard Pending Recovery"))
        }
        harness.apiDestination = original
        let legacy = PendingExportRequest(
            dates: request.dates, source: .scheduled, scheduledFireDate: request.scheduledFireDate,
            exportTarget: .apiEndpoint, profileID: profileID
        )
        try harness.pendingStore.remove(id: request.id)
        try harness.pendingStore.upsert(legacy)
        await manager.performPendingExport(requestId: legacy.id)
        XCTAssertTrue(harness.runnerDates.isEmpty, "old API work must not acquire current authority on resume")
    }

    func testAPIRecoveryBlocksProfileRetargetAndBindingChange() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        harness.resultProvider = { dates, _ in
            ExportOrchestrator.ExportResult(successCount: 0, totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .deviceLocked) })
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.runDueProfileOccurrences()
        let request = try XCTUnwrap(try harness.pendingStore.loadAll().first)
        let store = ExportProfileStore(userDefaults: defaults)
        XCTAssertTrue(store.setAPIEndpointBinding(profileID: profileID, endpointID: UUID()))
        await manager.performPendingExport(requestId: request.id)
        XCTAssertEqual(harness.runnerDates.count, 1)
        XCTAssertTrue(store.updateTarget(id: profileID, target: .localIPhoneFolder))
        await manager.performPendingExport(requestId: request.id)
        XCTAssertEqual(harness.runnerDates.count, 1, "a removed API binding must not fall through to global settings")
    }

    func testDisableOrReenableWhilePreparingPreventsQueuedOccurrenceStarting() async throws {
        for reenable in [false, true] {
            let harness = ProfileSchedulingHarness()
            let now = date(year: 2026, month: 8, day: 10, hour: 12)
            let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
            let scheduler = SuspendingRecoveryNotificationScheduler()
            let store = ScheduledExportEntryStore(userDefaults: defaults, now: { now })
            scheduler.afterSchedule = { _ in
                store.update(profileID: profileID) { $0.isEnabled = false }
                if reenable { store.update(profileID: profileID) { $0.isEnabled = true } }
            }
            let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now },
                notificationSchedulerOverride: scheduler)
            await manager.runDueProfileOccurrences()
            XCTAssertTrue(harness.runnerDates.isEmpty)
            XCTAssertNil(store.entry(profileID: profileID)?.lastExportDate)
        }
    }

    func testDiscardDuringPreparationDoesNotRearmOrExportOldRequest() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let scheduler = SuspendingRecoveryNotificationScheduler()
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now },
            notificationSchedulerOverride: scheduler)
        scheduler.afterSchedule = { _ in try manager.discardPendingRecovery(profileID: profileID) }
        await manager.runDueProfileOccurrences()
        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
        XCTAssertTrue(scheduler.base.scheduledRequests.isEmpty)
        XCTAssertFalse(manager.pendingRecoveryProfileIDs.contains(profileID))
    }

    func testDiscardFencesLatePartialAndSuccessfulCheckpoints() async throws {
        for succeeds in [false, true] {
            let harness = ProfileSchedulingHarness()
            let now = date(year: 2026, month: 8, day: 10, hour: 12)
            let previous = date(year: 2026, month: 8, day: 9, hour: 8)
            let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
                $0.lastExportDate = previous
            }
            let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
            var release: CheckedContinuation<Void, Never>?
            harness.resultProvider = { dates, _ in
                await withCheckedContinuation { release = $0 }
                // Deliberately non-cooperative producer: fencing, not cancellation, must win.
                return ExportOrchestrator.ExportResult(successCount: succeeds ? dates.count : 0,
                    totalCount: dates.count, failedDateDetails: succeeds ? [] : dates.map {
                        FailedDateDetail(date: $0, reason: .fileWriteError)
                    }, completedDates: succeeds ? dates : [])
            }
            let task = Task { @MainActor in await manager.runDueProfileOccurrences() }
            for _ in 0..<100 where release == nil { await Task.yield() }
            guard let release else { return XCTFail("Export did not reach suspension") }
            try manager.discardPendingRecovery(profileID: profileID)
            release.resume()
            await task.value
            let entry = try XCTUnwrap(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID))
            XCTAssertEqual(entry.lastExportDate, previous)
            XCTAssertEqual(entry.recoveryGeneration, 1)
            XCTAssertTrue(entry.isEnabled)
            XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
            XCTAssertTrue(harness.notificationScheduler.immediateRequests.isEmpty)
            await manager.runDueProfileOccurrences()
            XCTAssertEqual(harness.runnerDates.count, 1, "discard must not replay the current occurrence")
            harness.resultProvider = nil
            let tomorrow = date(year: 2026, month: 8, day: 11, hour: 9)
            let next = harness.makeManager(defaults: defaults, keychain: keychain, now: { tomorrow })
            await next.runDueProfileOccurrences()
            XCTAssertEqual(harness.runnerDates.count, 2)
            XCTAssertEqual(harness.notificationScheduler.allScheduledRequests.last?.recoveryGeneration, 1)
        }
    }

    func testDiscardRevokesConnectedMacTransferAdmission() throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(
            defaults: defaults, keychain: keychain, now: now, target: .connectedMac
        )
        let request = PendingExportRequest(
            dates: [date(year: 2026, month: 8, day: 9)], source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
            exportTarget: .connectedMac, profileID: profileID, attemptedAt: now
        )
        try harness.pendingStore.upsert(request)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        XCTAssertTrue(manager.isScheduledRecoveryAuthorized(jobID: request.id))

        try manager.discardPendingRecovery(profileID: profileID)

        XCTAssertFalse(manager.isScheduledRecoveryAuthorized(jobID: request.id))
        XCTAssertTrue(harness.runnerDates.isEmpty, "discard must not start a replacement transfer")
    }

    func testDiscardIsProfileScopedAndPreservesCredentialsConfigurationAndHistory() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let first = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        let second = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now, profileName: "Other")
        let destinations = ProfileDestinationStore(userDefaults: defaults, keychain: keychain)
        let endpoint = destinations.upsertAPIEndpoint(name: "Synthetic", endpointURLString: "https://api.example.com/ingest",
            bearerToken: "synthetic-preserved-credential")
        let profiles = ExportProfileStore(userDefaults: defaults)
        XCTAssertTrue(profiles.setAPIEndpointBinding(profileID: first, endpointID: endpoint.id))
        let profile = try XCTUnwrap(profiles.profile(id: first))
        let originalEntries = ScheduledExportEntryStore(userDefaults: defaults).allEntries()
        let originalHistory = ExportHistoryManager.shared.history
        let firstRequest = PendingExportRequest(dates: [now], source: .scheduled, profileID: first, attemptedAt: now)
        let secondRequest = PendingExportRequest(dates: [now], source: .scheduled, profileID: second, attemptedAt: now)
        let shortcut = PendingExportRequest(dates: [now], source: .shortcut)
        for request in [firstRequest, secondRequest, shortcut] { try harness.pendingStore.upsert(request) }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        XCTAssertEqual(manager.pendingRecoveryProfileIDs, Set([first, second]))
        try manager.discardPendingRecovery(profileID: first)
        XCTAssertEqual(Set(try harness.pendingStore.loadAll().map(\.id)), Set([secondRequest.id, shortcut.id]))
        XCTAssertEqual(profiles.profile(id: first), profile)
        XCTAssertEqual(destinations.token(for: endpoint.id), "synthetic-preserved-credential")
        XCTAssertEqual(ExportHistoryManager.shared.history.map(\.id), originalHistory.map(\.id))
        XCTAssertEqual(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: second), originalEntries.first { $0.profileID == second })
        XCTAssertTrue(harness.runnerDates.isEmpty)
        XCTAssertEqual(manager.pendingRecoveryProfileIDs, Set([second]))
    }

    func testFolderWaiterRechecksDisabledScheduleAfterAcquiringPermit() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let first = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now,
            profileName: "First Folder", target: .localIPhoneFolder)
        let second = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now,
            profileName: "Waiting Folder", target: .localIPhoneFolder)
        func request(_ profileID: UUID) -> PendingExportRequest {
            PendingExportRequest(dates: [date(year: 2026, month: 8, day: 9)], source: .scheduled,
                scheduledFireDate: date(year: 2026, month: 8, day: 10, hour: 8),
                exportTarget: .localIPhoneFolder,
                sleepCaptureContext: AppleSleepCaptureContext(timeZone: calendar.timeZone, sleepDayAttribution: .nightBegins),
                profileID: profileID, calendar: calendar)
        }
        let running = request(first)
        let waiting = request(second)
        try harness.pendingStore.upsert(running)
        try harness.pendingStore.upsert(waiting)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        let entered = expectation(description: "first folder holds permit")
        var release: CheckedContinuation<Void, Never>?
        harness.resultProvider = { dates, _ in
            await withCheckedContinuation {
                release = $0
                entered.fulfill()
            }
            return ExportOrchestrator.ExportResult(successCount: dates.count, totalCount: dates.count,
                failedDateDetails: [], completedDates: dates)
        }
        let firstTask = Task { @MainActor in await manager.performPendingExport(requestId: running.id) }
        await fulfillment(of: [entered], timeout: 5)
        let waitingTask = Task { @MainActor in await manager.performPendingExport(requestId: waiting.id) }
        for _ in 0..<100 where !harness.notificationScheduler.armedCanceledRequestIDs.contains(waiting.id) {
            await Task.yield()
        }
        XCTAssertTrue(harness.notificationScheduler.armedCanceledRequestIDs.contains(waiting.id), "second request reached its folder wait")
        ScheduledExportEntryStore(userDefaults: defaults).update(profileID: second) { $0.isEnabled = false }
        manager.refreshScheduledAutomation()
        release?.resume()
        await firstTask.value
        await waitingTask.value
        XCTAssertEqual(harness.runnerDates.count, 1)
        XCTAssertFalse(harness.adoptedProfiles.contains("Waiting Folder"))
        XCTAssertNil(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: second)?.lastExportDate)
    }

    func testDiscardDisabledProfilePreservesOtherArmedFallbackDuringRearm() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let disabled = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now,
            profileName: "Disabled") { $0.isEnabled = false }
        let other = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now,
            profileName: "Enabled")
        let recovery = PendingExportRequest(dates: [now], source: .scheduled,
            exportTarget: .apiEndpoint, profileID: disabled, attemptedAt: now)
        let future = PendingExportRequest(dates: [now], source: .scheduled,
            scheduledFireDate: date(year: 2026, month: 8, day: 11, hour: 8),
            exportTarget: .apiEndpoint, profileID: other,
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil))
        try harness.pendingStore.upsert(recovery)
        try harness.pendingStore.upsert(future)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        XCTAssertEqual(manager.pendingRecoveryProfileIDs, Set([disabled]), "future fallbacks are not recovery UI")
        try manager.discardPendingRecovery(profileID: disabled)
        manager.scheduleBackgroundTask(cancelPendingFallbacks: false)
        for _ in 0..<100 where harness.notificationScheduler.allScheduledRequests.isEmpty { await Task.yield() }
        XCTAssertTrue(try harness.pendingStore.loadAll().contains(future))
        XCTAssertFalse(harness.notificationScheduler.canceledRequestIDs.contains(future.id))
        XCTAssertFalse(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: disabled)?.isEnabled ?? true)
        XCTAssertTrue(harness.runnerDates.isEmpty)
    }

    func testRemovedProfileRequestCannotFallBackToActiveAPIDestination() async throws {
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 12)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now)
        harness.onAdopt = { _ in
            for request in (try? harness.pendingStore.loadAll()) ?? [] {
                try? harness.pendingStore.remove(id: request.id)
            }
        }
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.runDueProfileOccurrences()
        XCTAssertTrue(harness.runnerDates.isEmpty, "missing durable authority must not select the global endpoint")
        XCTAssertNil(ScheduledExportEntryStore(userDefaults: defaults).entry(profileID: profileID)?.lastExportDate)
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }

    func testTodayRefreshEligibilityUsesFrozenOwnerTimezone() async throws {
        calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let harness = ProfileSchedulingHarness()
        let now = date(year: 2026, month: 8, day: 10, hour: 5)
        let profileID = seedDueDailyProfile(defaults: defaults, keychain: keychain, now: now) {
            $0.todayRefreshEnabled = true
        }
        var ownerCalendar = calendar!
        ownerCalendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Pacific/Honolulu"))
        let fire = date(year: 2026, month: 8, day: 9, hour: 22)
        let request = PendingExportRequest(dates: [fire], source: .scheduled,
            scheduledFireDate: fire, scheduledKind: .todayRefresh,
            exportTarget: .apiEndpoint,
            sleepCaptureContext: AppleSleepCaptureContext(timeZone: ownerCalendar.timeZone, sleepDayAttribution: .nightBegins),
            profileID: profileID,
            apiDestinationIdentity: ScheduledAPIEndpointIdentity(destination: syntheticScheduledAPIDestination(), bindingID: nil),
            calendar: ownerCalendar)
        try harness.pendingStore.upsert(request)
        let manager = harness.makeManager(defaults: defaults, keychain: keychain, now: { now })
        await manager.drainPendingExportsIfNeeded()
        XCTAssertEqual(harness.runnerDates, [request.dates], "UTC midnight must not expire the owner's still-current day")
        XCTAssertTrue(try harness.pendingStore.loadAll().isEmpty)
    }
}
private final class ScriptedIncrementalChangeSource: IncrementalHealthChangeSource {
    var next: [IncrementalTypeChanges]?
    var receivedAnchors: [[String: Data]] = []

    func sampleTypeIdentifiers(for settings: ExportSettingsSnapshot) -> [String] { ["steps"] }

    func changes(typeIdentifiers: [String], anchors: [String: Data], windowStart: Date) async throws -> [IncrementalTypeChanges] {
        receivedAnchors.append(anchors)
        guard let next else { throw UnavailableIncrementalHealthChangeSource.Unavailable() }
        return next
    }
}
#endif
