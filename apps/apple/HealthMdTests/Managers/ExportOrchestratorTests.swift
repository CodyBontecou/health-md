//
//  ExportOrchestratorTests.swift
//  HealthMdTests
//
//  TDD tests for ExportOrchestrator date range generation and ExportResult
//  computed properties.
//

import XCTest
import HealthKit
@testable import HealthMd

final class ExportOrchestratorTests: XCTestCase {

    // STATIC RETENTION JUSTIFICATION: VaultManager and AdvancedExportSettings are
    // ObservableObjects with nested observable properties. Static retention avoids
    // macOS 26 / Swift 6 deinit crash. See docs/testing/lifecycle-audit.md.
    private static var retainedManagers: [VaultManager] = []
    private static var retainedSettings: [AdvancedExportSettings] = []

    // MARK: - dateRange

    func testDateRange_singleDay() {
        let date = makeDate(2026, 3, 15)
        let range = ExportOrchestrator.dateRange(from: date, to: date, calendar: Calendar.current)
        XCTAssertEqual(range.count, 1)
    }

    func testDateRange_threeDays() {
        let start = makeDate(2026, 3, 15)
        let end = makeDate(2026, 3, 17)
        let range = ExportOrchestrator.dateRange(from: start, to: end, calendar: Calendar.current)
        XCTAssertEqual(range.count, 3)
    }

    func testDateRange_crossesMonthBoundary() {
        let start = makeDate(2026, 3, 30)
        let end = makeDate(2026, 4, 2)
        let range = ExportOrchestrator.dateRange(from: start, to: end, calendar: Calendar.current)
        XCTAssertEqual(range.count, 4) // Mar 30, 31, Apr 1, 2
    }

    func testDateRange_endBeforeStart_returnsEmpty() {
        let start = makeDate(2026, 3, 15)
        let end = makeDate(2026, 3, 14)
        let range = ExportOrchestrator.dateRange(from: start, to: end, calendar: Calendar.current)
        XCTAssertTrue(range.isEmpty)
    }

    func testDateRange_datesAreStartOfDay() {
        // Even if we pass mid-day dates, the range should normalize to start of day
        let calendar = Calendar.current
        var comps = DateComponents()
        comps.year = 2026; comps.month = 3; comps.day = 15
        comps.hour = 14; comps.minute = 30
        let midDay = calendar.date(from: comps)!

        let range = ExportOrchestrator.dateRange(from: midDay, to: midDay, calendar: Calendar.current)
        XCTAssertEqual(range.count, 1)
        let resultComps = calendar.dateComponents([.hour, .minute], from: range[0])
        XCTAssertEqual(resultComps.hour, 0)
        XCTAssertEqual(resultComps.minute, 0)
    }

    func testDateRange_fullWeek() {
        let start = makeDate(2026, 3, 1)
        let end = makeDate(2026, 3, 7)
        let range = ExportOrchestrator.dateRange(from: start, to: end, calendar: Calendar.current)
        XCTAssertEqual(range.count, 7)
    }

    func testRollupSourceDates_expandsToFullWeeklyWindow() {
        let selectedDate = makeDate(2026, 3, 15)
        let dates = ExportOrchestrator.rollupSourceDates(
            for: [selectedDate],
            periods: [.weekly],
            calendar: Calendar.current,
            latestAllowedDate: makeDate(2026, 12, 31)
        )

        XCTAssertEqual(dates.count, 7)
        XCTAssertEqual(dates.first, makeDate(2026, 3, 9))
        XCTAssertEqual(dates.last, makeDate(2026, 3, 15))
    }

    func testRollupSourceDates_expandsToFullMonthlyWindow() {
        let selectedDate = makeDate(2026, 3, 15)
        let dates = ExportOrchestrator.rollupSourceDates(
            for: [selectedDate],
            periods: [.monthly],
            calendar: Calendar.current,
            latestAllowedDate: makeDate(2026, 12, 31)
        )

        XCTAssertEqual(dates.count, 31)
        XCTAssertEqual(dates.first, makeDate(2026, 3, 1))
        XCTAssertEqual(dates.last, makeDate(2026, 3, 31))
    }

    // MARK: - ExportResult computed properties

    func testExportResult_fullSuccess() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 5,
            totalCount: 5,
            failedDateDetails: []
        )
        XCTAssertTrue(result.isFullSuccess)
        XCTAssertFalse(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure)
        XCTAssertNil(result.primaryFailureReason)
    }

    func testExportResult_partialSuccess() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 3,
            totalCount: 5,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .noHealthData)
            ]
        )
        XCTAssertFalse(result.isFullSuccess)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure)
        XCTAssertEqual(result.primaryFailureReason, .noHealthData)
    }

    func testExportResult_reportedFailureMetadataCanCompleteRequestWithoutFullSuccess() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 2,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .noHealthData)
            ],
            completedDateCount: 2
        )

        XCTAssertTrue(result.didCompleteAllRequestedDates)
        XCTAssertFalse(result.isFullSuccess)
        XCTAssertTrue(result.isPartialSuccess)
    }

    func testExportResult_partialMetricFailures_warnWithoutFailedDates() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 1,
            failedDateDetails: [],
            partialFailures: [
                ExportPartialFailure(
                    date: makeDate(2026, 3, 15),
                    dataType: "workouts",
                    dateRangeDescription: "2026-03-15 00:00:00 - 2026-03-15 23:59:59",
                    errorDescription: "HealthKit query failed"
                )
            ]
        )

        XCTAssertFalse(result.isFullSuccess)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure)
        XCTAssertTrue(result.partialFailureSummary.contains("workouts"))
        XCTAssertTrue(result.partialFailureSummary.contains("2026-03-15"))
    }

    func testExportResult_totalFailure() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 5,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .accessDenied)
            ]
        )
        XCTAssertFalse(result.isFullSuccess)
        XCTAssertFalse(result.isPartialSuccess)
        XCTAssertTrue(result.isFailure)
        XCTAssertEqual(result.primaryFailureReason, .accessDenied)
    }

    func testExportResult_cancelledAfterConfirmedDerivedFileIsPartial() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 2,
            failedDateDetails: [],
            formatsPerDate: 0,
            rollupFileCount: 1,
            wasCancelled: true
        )

        XCTAssertEqual(result.totalFilesWritten, 1)
        XCTAssertFalse(result.isFullSuccess)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure)
        XCTAssertTrue(result.localizedGeneratedFileAndDataDayDescription.contains("1 generated file"))
        XCTAssertTrue(result.localizedGeneratedFileAndDataDayDescription.contains("0"))
        XCTAssertTrue(result.localizedGeneratedFileAndDataDayDescription.contains("2"))
    }

    @MainActor
    func testExportDates_foregroundMapsDeviceLockedHealthKitError() async {
        let store = FakeHealthStore()
        store.errorsForCategorySamples[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = HealthKitFixtures.deviceLockedError
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/DeviceLockedExportVault")
        let settings = AdvancedExportSettings(userDefaults: makeIsolatedDefaults())
        Self.retainedManagers.append(vaultManager)
        Self.retainedSettings.append(settings)

        let result = await ExportOrchestrator.exportDates(
            [makeDate(2026, 3, 15)],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertTrue(result.isFailure)
        XCTAssertEqual(result.primaryFailureReason, .deviceLocked)
        XCTAssertEqual(result.failedDateDetails.first?.reason, .deviceLocked)
    }

    @MainActor
    func testScheduledFolderDefersTransientRecordFailuresBeforeWritingAndRecovers() async throws {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vault, files) = makeVaultManager()
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [])
        settings.includeGranularData = true
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps"]
        let identifier = HKQuantityTypeIdentifier.stepCount.rawValue

        func run() async -> ExportOrchestrator.ExportResult {
            await ExportOrchestrator.exportDatesBackground(
                [date], healthKitManager: manager, vaultManager: vault, settings: settings,
                scheduledFolder: true
            )
        }

        let initial = await run()
        XCTAssertTrue(initial.didCompleteAllRequestedDates)
        let path = try XCTUnwrap(files.files.keys.first { $0.hasSuffix(".md") })
        let previous = files.files[path]
        let writes = files.writeCounts[path]
        let cases: [(NSError, ExportFailureReason)] = [
            (NSError(domain: HKError.errorDomain, code: HKError.Code.errorDatabaseInaccessible.rawValue), .deviceLocked),
            (HealthKitQueryExecutionError.make(.timedOut), .healthKitError),
            (HealthKitQueryExecutionError.make(.circuitOpen), .healthKitError),
            (HealthKitQueryExecutionError.make(.unresolvedQueryBudgetExceeded), .healthKitError)
        ]
        for (error, reason) in cases {
            store.errorsForQuantityRecords[identifier] = error
            let deferred = await run()
            XCTAssertEqual(deferred.failedDateDetails.map(\.reason), [reason])
            XCTAssertEqual(deferred.successCount, 0)
            XCTAssertEqual(deferred.completedDates, [])
            XCTAssertFalse(deferred.didCompleteAllRequestedDates)
            XCTAssertEqual(deferred.remainingDates(from: [date]), [Calendar.current.startOfDay(for: date)])
            XCTAssertEqual(files.files[path], previous)
            XCTAssertEqual(files.writeCounts[path], writes)
        }

        store.errorsForQuantityRecords.removeAll()
        let recovered = await run()
        XCTAssertEqual(recovered.completedDates, [date])
        XCTAssertEqual(recovered.successCount, 1)
    }

    @MainActor
    func testScheduledFolderDoesNotRetryUndeterminedAuthorization() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        store.errorsForQuantityRecords[HKQuantityTypeIdentifier.stepCount.rawValue] = NSError(
            domain: HKError.errorDomain, code: HKError.Code.errorAuthorizationNotDetermined.rawValue
        )
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vault, _) = makeVaultManager()
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [])
        settings.includeGranularData = true
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps"]

        let result = await ExportOrchestrator.exportDatesBackground(
            [date], healthKitManager: manager, vaultManager: vault, settings: settings,
            scheduledFolder: true
        )
        XCTAssertTrue(result.hasDegradingPartialFailures)
        XCTAssertEqual(result.completedDates, [date])
        XCTAssertEqual(result.successCount, 1)
    }

    @MainActor
    func testScheduledFolderKeepsOnlyInterruptedDayPending() async throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let first = calendar.startOfDay(for: HealthKitFixtures.referenceDate)
        let second = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))
        let store = FakeHealthStore()
        HealthKitFixtures.populateFullActivity(store, date: first)
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vault, _) = makeVaultManager()
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.detailPolicy = .lossless
        settings.metricSelection.enabledMetrics = ["steps"]

        let result = await ExportOrchestrator.exportDatesBackground(
            [first, second], healthKitManager: manager, vaultManager: vault,
            settings: settings, scheduledFolder: true,
            onProgress: { processed, _, _ in
                if processed == 1 {
                    store.errorsForQuantityRecords[HKQuantityTypeIdentifier.stepCount.rawValue] =
                        NSError(domain: HKError.errorDomain, code: HKError.Code.errorDatabaseInaccessible.rawValue)
                }
            }
        )

        XCTAssertEqual(result.completedDates, [first])
        XCTAssertEqual(result.failedDateDetails.map(\.reason), [.deviceLocked])
        XCTAssertEqual(result.remainingDates(from: [first, second], calendar: calendar), [second])
    }

    @MainActor
    func testPinnedScheduledFolderDefersInterruptedDayBeforeStaging() async throws {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateFullActivity(store, date: date)
        store.errorsForQuantityRecords[HKQuantityTypeIdentifier.stepCount.rawValue] =
            HealthKitQueryExecutionError.make(.timedOut)
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vault, files) = makeVaultManager()
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.executionSleepCaptureContext = AppleSleepCaptureContext(timeZone: .gmt, sleepDayAttribution: .morningEnds)
        settings.exportTimeZoneOverride = .gmt
        settings.detailPolicy = .lossless
        settings.metricSelection.enabledMetrics = ["steps"]
        var snapshot = await ExportSettingsSnapshot.forNewAppleOperation(
            settings, healthSubfolder: "Health", calendarTimeZone: .gmt,
            surface: .localVaultRangeWithoutSideEffects
        )
        snapshot.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
        XCTAssertTrue(try XCTUnwrap(snapshot.appleExportEnginePin).isWakeDate)

        let result = await ExportOrchestrator.exportDatesBackground(
            [date], healthKitManager: manager, vaultManager: vault,
            settings: snapshot.makeAdvancedExportSettings(), frozenSettingsSnapshot: snapshot,
            operationSurface: .localVaultRangeWithoutSideEffects, scheduledFolder: true
        )

        XCTAssertEqual(result.completedDates, [])
        XCTAssertEqual(result.failedDateDetails.map(\.reason), [.healthKitError])
        XCTAssertTrue(files.files.isEmpty)
    }

    @MainActor
    func testExportDatesBackground_marksNoDataDatesComplete() async {
        let firstDate = HealthKitFixtures.referenceDate
        let secondDate = Calendar.current.date(byAdding: .day, value: 1, to: firstDate)!
        let store = FakeHealthStore()
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/ExportOrchestratorCompletionVault")
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [])
        settings.includeGranularData = false
        var progress: [(Int, Int, String)] = []

        let result = await ExportOrchestrator.exportDatesBackground(
            [firstDate, secondDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings,
            onProgress: { processed, total, date in
                progress.append((processed, total, date))
            }
        )

        XCTAssertEqual(progress.map(\.0), [0, 1, 2])
        XCTAssertEqual(progress.map(\.1), [2, 2, 2])
        XCTAssertEqual(progress.map(\.2), ["2026-03-15", "2026-03-16", "2026-03-16"])
        XCTAssertEqual(result.successCount, 0)
        XCTAssertEqual(result.completedDateCount, 2)
        XCTAssertEqual(Set(result.completedDates ?? []), Set([firstDate, secondDate]))
        XCTAssertTrue(result.didCompleteAllRequestedDates)
        XCTAssertEqual(result.failedDateDetails.map(\.reason), [.noHealthData, .noHealthData])
    }

    /// Post-export surfaces separate degrading warnings from informational
    /// notes: a full-success export with notes must never announce "Warning:".
    func testExportResultSeparatesDegradingWarningsFromInformationalNotes() {
        let informational = ExportPartialFailure(
            date: HealthKitFixtures.referenceDate,
            dataType: "HealthKit workout child 5F0741E3-68B1-4545-8549-48F6127F7F1F:workoutPlan",
            dateRangeDescription: "2026-08-31",
            errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
            isInformational: true
        )
        let degrading = ExportPartialFailure(
            date: HealthKitFixtures.referenceDate,
            dataType: "workouts",
            dateRangeDescription: "2026-08-31",
            errorDescription: "HealthKit query failed"
        )

        let notesOnly = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 1,
            failedDateDetails: [],
            partialFailures: [informational]
        )
        XCTAssertTrue(notesOnly.hasPartialFailures)
        XCTAssertFalse(notesOnly.hasDegradingPartialFailures)
        XCTAssertEqual(notesOnly.partialFailureSummary, "")
        XCTAssertEqual(
            notesOnly.informationalNoteSummary,
            "Note: \(informational.summary)"
        )
        XCTAssertNotNil(notesOnly.localizedInformationalNoteSummary)

        let mixed = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 1,
            failedDateDetails: [],
            partialFailures: [informational, degrading]
        )
        XCTAssertTrue(mixed.hasDegradingPartialFailures)
        XCTAssertEqual(
            mixed.partialFailureSummary,
            "Warning: \(degrading.summary)"
        )
        XCTAssertEqual(
            mixed.informationalNoteSummary,
            "Note: \(informational.summary)"
        )

        let clean = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 1,
            failedDateDetails: []
        )
        XCTAssertNil(clean.informationalNoteSummary)
        XCTAssertEqual(clean.partialFailureSummary, "")
    }

    /// Scheduled local exports must report an authoritative generated-file
    /// count so Export History can distinguish a run that wrote files from one
    /// that wrote none (user report 2026-09-05: scheduled runs showed the legacy
    /// "Exported 1 of 1 data day(s)" summary while no file appeared).
    @MainActor
    func testExportDatesBackground_localVaultRunReportsAuthoritativeFileAccounting() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorScheduledFileAccountingVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.includeGranularData = false
        let snapshot = ExportSettingsSnapshot.from(
            settings,
            healthSubfolder: "Health",
            appleExportEngineAuthorityIsFrozen: true,
            calendarTimeZoneIdentifier: settings.executionSleepCaptureContext?.calendarTimeZoneIdentifier
        )

        let result = await ExportOrchestrator.exportDatesBackground(
            [date],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: snapshot.makeAdvancedExportSettings(),
            frozenSettingsSnapshot: snapshot,
            operationSurface: .localVaultRangeWithoutSideEffects
        )

        XCTAssertEqual(result.successCount, 1)
        let writtenLooseFiles = fileSystem.files.keys.filter {
            !$0.contains("/Rollups/") && !$0.hasSuffix("data_dictionary.json")
        }
        XCTAssertFalse(writtenLooseFiles.isEmpty, "scheduled run must write daily files")
        XCTAssertTrue(
            result.hasAuthoritativeFileCount,
            "scheduled background results must carry an authoritative file count"
        )
        XCTAssertEqual(result.totalFilesWritten, fileSystem.files.count)
        XCTAssertEqual(result.looseAggregateFileCount, writtenLooseFiles.count)
    }

    @MainActor
    func testBackgroundRecoveryHonorsFrozenEmptyProviderSelectionAndRejectsUnsupportedBinding() async throws {
        for unavailable in [false, true] {
            let date = HealthKitFixtures.referenceDate
            let store = FakeHealthStore()
            HealthKitFixtures.populateAllCategories(store, date: date)
            let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
            let (vault, files) = makeVaultManager(vaultPath: "/tmp/FrozenProviderRecovery-\(unavailable)")
            let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
            settings.includeDataDictionary = false
            var snapshot = ExportSettingsSnapshot.from(settings)
            snapshot.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(
                connections: unavailable ? ["unknown-future-provider": UUID()] : [:])
            let providers = BoundProviderAdapterProbe()
            let result = await ExportOrchestrator.exportDatesBackground([date], healthKitManager: manager,
                vaultManager: vault, settings: snapshot.makeAdvancedExportSettings(),
                frozenSettingsSnapshot: snapshot, externalIntegrations: providers)
            XCTAssertEqual(providers.bindCount, 0, "Recovery cannot select current connections")
            XCTAssertEqual(providers.fetchCount, 0)
            XCTAssertEqual(providers.bound.fetchCount, 0)
            if unavailable {
                XCTAssertEqual(result.successCount, 0)
                XCTAssertTrue(files.files.isEmpty)
            } else {
                XCTAssertEqual(result.successCount, 1, "\(result.failedDateDetails)")
                XCTAssertEqual(files.files.count, 1)
            }
        }
    }

    @MainActor
    func testBackgroundExportUsesFrozenSnapshotAndAsyncEnginePlanner() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let planner = RecordingBackgroundAppleExportPlanner()
        let (vaultManager, _) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorFrozenBackgroundVault",
            planner: planner
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.includeGranularData = false
        let snapshot = ExportSettingsSnapshot.from(
            settings,
            healthSubfolder: "Health",
            appleExportEngineAuthorityIsFrozen: true,
            calendarTimeZoneIdentifier: settings.executionSleepCaptureContext?.calendarTimeZoneIdentifier
        )

        let result = await ExportOrchestrator.exportDatesBackground(
            [date],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: snapshot.makeAdvancedExportSettings(),
            frozenSettingsSnapshot: snapshot,
            operationSurface: .localVaultWithoutSideEffects
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(planner.calls.count, 1)
        XCTAssertEqual(planner.calls.first?.snapshot, snapshot)
        XCTAssertEqual(planner.calls.first?.surface, .localVaultWithoutSideEffects)
    }

    @MainActor
    func testPinnedBackgroundRangeCommitsDailyAndRollupFromOnePlan() async {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorPinnedBackgroundRangeVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.weekly])
        settings.includeGranularData = false
        let timezone = TimeZone(identifier: "UTC")!
        settings.exportTimeZoneOverride = timezone
        let snapshot = await ExportSettingsSnapshot.forNewAppleOperation(
            settings,
            healthSubfolder: "Health",
            calendarTimeZone: timezone,
            surface: .localVaultRangeWithoutSideEffects
        )
        XCTAssertNotNil(snapshot.appleExportEnginePin)

        let result = await ExportOrchestrator.exportDatesBackground(
            [date],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: snapshot.makeAdvancedExportSettings(),
            frozenSettingsSnapshot: snapshot,
            operationSurface: .localVaultRangeWithoutSideEffects
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.rollupFileCount, 1)
        XCTAssertTrue(fileSystem.files.keys.contains { $0.contains("/Rollups/") })
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("2026-03-15.json") })
    }

    @MainActor
    func testManualProviderOnlyDaysKeepSidecarsAndNormalizedSections() async throws {
        guard ConnectedAppsFeature.isEnabled else { throw XCTSkip("Requires Connected Apps test host") }
        let date = HealthKitFixtures.referenceDate
        let zone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let next = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: date))
        for attribution in [SleepDayAttribution.nightBegins, .morningEnds] {
            for includesRange in [false, true] {
                let dates = includesRange ? [date, next] : [date]
                let store = FakeHealthStore()
                let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
                manager.setSleepDayAttribution(attribution)
                let (vault, files) = makeVaultManager(vaultPath: "/tmp/ProviderOnly-\(UUID())")
                let settings = makeExportSettings(formats: [.json], rollupPeriods: includesRange ? [.range] : [])
                settings.executionSleepCaptureContext = nil
                settings.exportTimeZoneOverride = zone
                settings.includeGranularData = true
                settings.metricSelection.deselectAll()
                settings.metricSelection.enabledMetrics = ["steps"]
                settings.includeDataDictionary = false
                let providers = MorningProviderRangeProbe()
                let result = await ExportOrchestrator.exportDates(dates, healthKitManager: manager,
                    vaultManager: vault, settings: settings, externalIntegrations: providers)

                XCTAssertEqual(providers.accepted?.calendars.count, dates.count, "Provider admission must precede empty-day filtering")
                XCTAssertEqual(result.successCount, dates.count, "\(result.failedDateDetails)")
                XCTAssertEqual(result.externalRecordFileCount, dates.count)
                XCTAssertEqual(result.rollupFileCount, 0, "Provider values have no native roll-up rule")
                XCTAssertEqual(result.looseAggregateFileCount, dates.count)
                XCTAssertEqual(files.files.count, dates.count * 2)
                XCTAssertEqual(providers.bindCount, 1)
                XCTAssertEqual(providers.liveFetchCount, 0)
                let accepted = try XCTUnwrap(providers.accepted)
                XCTAssertEqual(accepted.calendars, Array(repeating: zone.identifier, count: dates.count))
                XCTAssertFalse(accepted.completionSignals.isEmpty)
                XCTAssertTrue(accepted.completionSignals.allSatisfy { $0 })
                for day in dates {
                    let owner = HealthKitDailyOwnershipMetadata.ownerDate(for: day, calendarTimeZoneIdentifier: zone.identifier)
                    let daily = try XCTUnwrap(files.files.first {
                        $0.key.hasSuffix("/" + owner + ".json") && !$0.key.contains("/integrations/")
                    }?.value)
                    let document = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(daily.utf8)) as? [String: Any])
                    XCTAssertNotNil((document["providers"] as? [String: Any])?["whoop"])
                    XCTAssertNil((document["activity"] as? [String: Any])?["steps"])
                    XCTAssertEqual(document["schema_version"] as? Int, attribution == .morningEnds ? 11 : 8)
                    let sidecar = try XCTUnwrap(files.files.first {
                        $0.key.contains("/integrations/") && $0.key.hasSuffix("/" + owner + ".json")
                    }?.value)
                    let decoder = JSONDecoder()
                    decoder.dateDecodingStrategy = .iso8601
                    let record = try decoder.decode(ExternalDailyRecord.self, from: Data(sidecar.utf8))
                    XCTAssertEqual(record.date, owner)
                    XCTAssertEqual(record.provider, .whoop)
                    XCTAssertEqual(record.payloads.count, 1)
                    XCTAssertFalse(sidecar.contains("morning_ends"), "Sidecars retain independent capture semantics")
                }
            }
        }
    }

    @MainActor
    func testManualLosslessEmptyDaysProduceNoDailyFiles() async throws {
        for periods: Set<HealthRollupPeriod> in [[], [.range]] {
            let date = HealthKitFixtures.referenceDate
            let manager = HealthKitManager(store: FakeHealthStore(), userDefaults: makeIsolatedDefaults())
            let (vault, files) = makeVaultManager(vaultPath: "/tmp/ManualEmptyDays-\(UUID().uuidString)")
            let settings = makeExportSettings(formats: [.json], rollupPeriods: periods)
            settings.includeGranularData = true
            settings.metricSelection.deselectAll()
            settings.metricSelection.enabledMetrics = ["steps"]
            settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")

            let result = await ExportOrchestrator.exportDates([date], healthKitManager: manager,
                vaultManager: vault, settings: settings)

            XCTAssertEqual(result.successCount, 0)
            XCTAssertEqual(result.failedDateDetails.map(\.reason), [.noHealthData])
            XCTAssertEqual(result.completedDates, [date])
            XCTAssertFalse(files.files.keys.contains { $0.hasSuffix("/2026-03-15.json") })
            if periods.isEmpty { XCTAssertTrue(files.files.isEmpty) }
        }
    }

    @MainActor
    func testManualDailyEmptinessPreservesArchiveEvidenceAndFailures() {
        let date = HealthKitFixtures.referenceDate
        let ownership = HealthKitDailyOwnershipMetadata(ownerDate: "2026-03-15",
            intervalStart: date, intervalEnd: date.addingTimeInterval(86_400),
            calendarTimeZoneIdentifier: "UTC")
        for status in HealthKitQueryResultStatus.allCases {
            let archive = HealthKitRecordArchive(captureStatus: status == .success ? .complete : .partial,
                dailyOwnership: ownership, queryManifest: HealthKitQueryManifest(results: [
                    HealthKitQueryResult(identifier: "steps", operation: "sample_query", metricIDs: ["steps"],
                        interval: HealthKitQueryInterval(startDate: date, endDate: date.addingTimeInterval(86_400)),
                        status: status, recordCount: 0)
                ]))
            var data = HealthData(date: date, healthKitRecordArchive: archive)
            XCTAssertTrue(data.hasAnyData, "Archive/transfer evidence must remain exportable")
            XCTAssertEqual(ExportOrchestrator.hasManualDailyOutput(data), status != .success)
            data.activity.steps = 0
            XCTAssertTrue(ExportOrchestrator.hasManualDailyOutput(data), "Explicit zero is data")
        }
    }

    @MainActor
    func testPinnedForegroundLosslessRangeRetainsSuccessfulEmptyCaptureWithoutDailyArtifact() async throws {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let populatedDate = HealthKitFixtures.referenceDate
        let emptyDate = Calendar.current.date(byAdding: .day, value: 1, to: populatedDate)!
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in
            guard identifier == .stepCount else { return nil }
            return store.queriedSumIdentifiers.count == 1 ? 8_642 : nil
        }
        let healthKitManager = HealthKitManager(
            store: store,
            userDefaults: makeIsolatedDefaults()
        )
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorPinnedEmptyRangeVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.includeGranularData = true
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps"]
        let timezone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        settings.exportTimeZoneOverride = timezone
        let result = await ExportOrchestrator.exportDates(
            [populatedDate, emptyDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.rollupFileCount, 1)
        XCTAssertEqual(result.failedDateDetails.map(\.reason), [.noHealthData])
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("/2026-03-15.json") })
        XCTAssertFalse(fileSystem.files.keys.contains { $0.hasSuffix("/2026-03-16.json") })
        let rangeJSON = try XCTUnwrap(fileSystem.files.first { path, _ in
            path.contains("/Rollups/Range/") && path.hasSuffix(".json")
        }?.value)
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(rangeJSON.utf8)) as? [String: Any]
        )
        XCTAssertEqual(object["days_counted"] as? Int, 2)
        XCTAssertEqual(object["source_dates"] as? [String], ["2026-03-15", "2026-03-16"])
    }

    @MainActor
    func testPinnedForegroundSummaryOnlyRangeRetainsSuccessfulEmptyCaptureWithoutDailyArtifacts() async throws {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let populatedDate = HealthKitFixtures.referenceDate
        let emptyDate = Calendar.current.date(byAdding: .day, value: 1, to: populatedDate)!
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in
            guard identifier == .stepCount else { return nil }
            return store.queriedSumIdentifiers.count == 1 ? 8_642 : nil
        }
        let healthKitManager = HealthKitManager(
            store: store,
            userDefaults: makeIsolatedDefaults()
        )
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorPinnedEmptySummaryOnlyRangeVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.summaryOnlyExport = true
        settings.includeGranularData = false
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps"]
        let timezone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        settings.exportTimeZoneOverride = timezone

        let result = await ExportOrchestrator.exportDates(
            [populatedDate, emptyDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 2)
        XCTAssertEqual(result.rollupFileCount, 1)
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertFalse(fileSystem.files.keys.contains { $0.hasSuffix("/2026-03-15.json") })
        XCTAssertFalse(fileSystem.files.keys.contains { $0.hasSuffix("/2026-03-16.json") })
        let rangeJSON = try XCTUnwrap(fileSystem.files.first { path, _ in
            path.contains("/Rollups/Range/") && path.hasSuffix(".json")
        }?.value)
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(rangeJSON.utf8)) as? [String: Any]
        )
        XCTAssertEqual(object["days_counted"] as? Int, 2)
        XCTAssertEqual(object["source_dates"] as? [String], ["2026-03-15", "2026-03-16"])
    }

    @MainActor
    func testPinnedBackgroundDailyExportContinuesWhenRangeSummaryExceedsTenThousandDays() async throws {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorRangeLimitVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.summaryOnlyExport = true
        settings.includeGranularData = false
        let timezone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        settings.exportTimeZoneOverride = timezone
        let snapshot = await ExportSettingsSnapshot.forNewAppleOperation(
            settings,
            healthSubfolder: "Health",
            calendarTimeZone: timezone,
            surface: .localVaultRangeWithoutSideEffects
        )
        XCTAssertNotNil(snapshot.appleExportEnginePin)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timezone
        let originalStart = try XCTUnwrap(calendar.date(from: DateComponents(
            year: 2000,
            month: 1,
            day: 1
        )))
        let originalEnd = try XCTUnwrap(calendar.date(from: DateComponents(
            year: 2027,
            month: 5,
            day: 19
        )))

        let result = await ExportOrchestrator.exportDatesBackground(
            [date],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: snapshot.makeAdvancedExportSettings(),
            frozenSettingsSnapshot: snapshot,
            requestedRollupDates: [originalStart, originalEnd],
            operationSurface: .localVaultRangeWithoutSideEffects
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.rollupFileCount, 0)
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertEqual(result.partialFailures.map(\.dataType), ["Range Summary"])
        XCTAssertTrue(result.partialFailureSummary.contains("10,000 days"))
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("2026-03-15.json") })
        XCTAssertFalse(fileSystem.files.keys.contains { $0.contains("/Rollups/") })
    }

    @MainActor
    func testForegroundRangeReusesOneFrozenAuthoritySnapshotAndTimezone() async {
        let firstDate = HealthKitFixtures.referenceDate
        let secondDate = Calendar.current.date(byAdding: .day, value: 1, to: firstDate)!
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: firstDate)
        HealthKitFixtures.populateAllCategories(store, date: secondDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let planner = RecordingBackgroundAppleExportPlanner()
        let (vaultManager, _) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorFrozenForegroundVault",
            planner: planner
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.includeGranularData = false
        // This is fresh foreground work, not the helper's accepted UTC job.
        // A supplied immutable capture context correctly outranks this override.
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = TimeZone(identifier: "America/Los_Angeles")!

        let result = await ExportOrchestrator.exportDates(
            [firstDate, secondDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 2)
        XCTAssertEqual(planner.calls.count, 2)
        XCTAssertEqual(planner.calls[0].snapshot, planner.calls[1].snapshot)
        XCTAssertTrue(planner.calls[0].snapshot.appleExportEngineAuthorityIsFrozen)
        XCTAssertEqual(
            planner.calls[0].snapshot.calendarTimeZoneIdentifier,
            "America/Los_Angeles"
        )
        XCTAssertEqual(
            Set(planner.calls.map(\.surface)),
            [.localVaultRangeWithoutSideEffects]
        )
    }

    @MainActor
    func testForegroundShadowRangeCommitsDailyAndRollupFromOnePlan() async {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorShadowRollupVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.weekly])
        settings.includeGranularData = false
        settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")!

        let result = await ExportOrchestrator.exportDates(
            [date],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.rollupFileCount, 1)
        XCTAssertTrue(fileSystem.files.keys.contains { $0.contains("/Rollups/") })
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("2026-03-15.json") })
    }

    @MainActor
    func testExportDates_multiDayCompletesAndReportsProgressPerDay() async {
        let baseDate = HealthKitFixtures.referenceDate
        let calendar = Calendar.current
        let dates = [0, 1, 2].compactMap {
            calendar.date(byAdding: .day, value: $0, to: baseDate)
        }
        let store = FakeHealthStore()
        for date in dates {
            HealthKitFixtures.populateAllCategories(store, date: date)
        }
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/ExportOrchestratorMultiDayProgressVault")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.includeGranularData = false
        var progress: [(processed: Int, total: Int, label: String)] = []

        let result = await ExportOrchestrator.exportDates(
            dates,
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings,
            onProgress: { processed, total, label in
                progress.append((processed, total, label))
            }
        )

        let failures = result.failedDateDetails.map {
            "\($0.reason): \($0.errorDetails ?? "no details")"
        }.joined(separator: "; ")
        XCTAssertEqual(result.successCount, 3, failures)
        XCTAssertTrue(result.didCompleteAllRequestedDates)
        // Cooperative yields between days must not change onProgress delivery:
        // one call per day plus the terminal completion call.
        XCTAssertEqual(progress.map(\.0), [0, 1, 2, 3])
        XCTAssertTrue(progress.allSatisfy { $0.total == 3 })
        XCTAssertEqual(progress.dropLast().map(\.2), ["2026-03-15", "2026-03-16", "2026-03-17"])
        XCTAssertEqual(progress.last?.processed, 3)
        XCTAssertEqual(progress.last?.label, "2026-03-17")
    }

    @MainActor
    func testExportDates_midLoopCancellationKeepsPartialResults() async {
        let firstDate = HealthKitFixtures.referenceDate
        let calendar = Calendar.current
        let remainingDates = [1, 2].compactMap {
            calendar.date(byAdding: .day, value: $0, to: firstDate)
        }
        let dates = [firstDate] + remainingDates
        let store = FakeHealthStore()
        for date in dates {
            HealthKitFixtures.populateAllCategories(store, date: date)
        }
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/ExportOrchestratorMidLoopCancelVault")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.includeGranularData = false
        var progressIndexes: [Int] = []

        var exportTask: Task<ExportOrchestrator.ExportResult, Never>?
        let task = Task { @MainActor in
            await ExportOrchestrator.exportDates(
                dates,
                healthKitManager: healthKitManager,
                vaultManager: vaultManager,
                settings: settings,
                onProgress: { processed, _, _ in
                    progressIndexes.append(processed)
                    if processed == 1 {
                        exportTask?.cancel()
                    }
                }
            )
        }
        exportTask = task
        let result = await task.value

        // Cancellation lands either in day 1's write (CancellationError) or at
        // day 2's loop check; both paths must preserve day 0's partial output.
        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(progressIndexes, [0, 1], "Progress stops at the cancelled day")
        XCTAssertGreaterThanOrEqual(result.successCount, 1)
        XCTAssertLessThanOrEqual(result.successCount, 2)
        XCTAssertEqual(result.completedDates?.first, firstDate)
        XCTAssertEqual(result.completedDates?.count, result.successCount)
    }

    @MainActor
    func testExportDates_finalDayCancellationStopsBeforeDerivedCommit() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorFinalForegroundCancelVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.includeGranularData = false

        var exportTask: Task<ExportOrchestrator.ExportResult, Never>?
        let task = Task { @MainActor in
            await ExportOrchestrator.exportDates(
                [date],
                healthKitManager: healthKitManager,
                vaultManager: vaultManager,
                settings: settings,
                onProgress: { processed, total, _ in
                    if processed == total { exportTask?.cancel() }
                }
            )
        }
        exportTask = task
        let result = await task.value

        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(result.successCount, 1, "The committed daily file remains accounted")
        XCTAssertEqual(result.rollupFileCount, 0)
        XCTAssertEqual(result.completedDates, [date])
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("2026-03-15.json") })
        XCTAssertFalse(fileSystem.files.keys.contains { $0.contains("/Rollups/") })
    }

    @MainActor
    func testExportDatesBackground_finalDayCancellationStopsBeforeDerivedCommit() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(
            vaultPath: "/tmp/ExportOrchestratorFinalBackgroundCancelVault"
        )
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.includeGranularData = false

        var exportTask: Task<ExportOrchestrator.ExportResult, Never>?
        let task = Task { @MainActor in
            await ExportOrchestrator.exportDatesBackground(
                [date],
                healthKitManager: healthKitManager,
                vaultManager: vaultManager,
                settings: settings,
                onProgress: { processed, total, _ in
                    if processed == total { exportTask?.cancel() }
                }
            )
        }
        exportTask = task
        let result = await task.value

        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(result.successCount, 1, "The committed daily file remains accounted")
        XCTAssertEqual(result.rollupFileCount, 0)
        XCTAssertEqual(result.completedDates, [date])
        XCTAssertTrue(fileSystem.files.keys.contains { $0.hasSuffix("2026-03-15.json") })
        XCTAssertFalse(fileSystem.files.keys.contains { $0.contains("/Rollups/") })
    }

    @MainActor
    func testDetailedPinnedDailyExportsCommitBeforeNextCaptureWithOneAcceptedPin() async throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 15)))
        let dates = (0..<3).map { first.addingTimeInterval(Double($0) * 86400) }
        for background in [false, true] {
            let store = FakeHealthStore()
            store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = dates.flatMap { owner in
                let start = owner.addingTimeInterval(-2 * 3600)
                return (0..<2000).map { ordinal in
                    CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue,
                        startDate: start.addingTimeInterval(Double(ordinal) * 28.8),
                        endDate: start.addingTimeInterval(Double(ordinal + 1) * 28.8))
                }
            }
            let probe = DetailedPinnedDayProbe()
            let planner = DetailedPinnedDayPlanner(probe: probe)
            let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/DetailedPinned-\(background)", planner: planner)
            vault.dailyExportDidCommitForTesting = { probe.commits += 1 }
            store.beforeQueryCategorySamples = { identifier in
                guard identifier == .sleepAnalysis else { return }
                await MainActor.run {
                    XCTAssertEqual(probe.commits, probe.captures, "Each completed source day must leave the capture working set before the next read")
                    probe.captures += 1
                }
            }
            let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
            manager.setSleepDayAttribution(.morningEnds)
            let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [])
            settings.executionSleepCaptureContext = AppleSleepCaptureContext(timeZone: .gmt, sleepDayAttribution: .morningEnds)
            settings.exportTimeZoneOverride = .gmt
            settings.detailPolicy = .detailedTimeSeries
            settings.includeDataDictionary = false
            settings.metricSelection.enabledMetrics = ["sleep_total", "sleep_core", "sleep_bedtime", "sleep_wake"]
            let progress: (Int, Int, String) -> Void = { _, _, _ in
                settings.filenameFormat = "'changed-'yyyy-MM-dd"
                settings.exportTimeZoneOverride = TimeZone(identifier: "Asia/Tokyo")!
                settings.detailPolicy = .summary
                manager.setSleepDayAttribution(.nightBegins)
            }
            let result: ExportOrchestrator.ExportResult
            if background {
                var snapshot = await ExportSettingsSnapshot.forNewAppleOperation(settings, healthSubfolder: "Health",
                    calendarTimeZone: .gmt, surface: .localVaultRangeWithoutSideEffects)
                snapshot.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
                manager.setSleepDayAttribution(.nightBegins)
                result = await ExportOrchestrator.exportDatesBackground(dates, healthKitManager: manager,
                    vaultManager: vault, settings: settings, frozenSettingsSnapshot: snapshot,
                    operationSurface: .localVaultRangeWithoutSideEffects, onProgress: progress)
            } else {
                result = await ExportOrchestrator.exportDates(dates, healthKitManager: manager,
                    vaultManager: vault, settings: settings, onProgress: progress)
            }
            XCTAssertEqual(result.successCount, 3, "\(result.failedDateDetails)")
            XCTAssertEqual(probe.captures, 3)
            XCTAssertEqual(probe.commits, 3)
            XCTAssertEqual(probe.stageCounts, [2000, 2000, 2000])
            XCTAssertTrue(probe.rangeBatchSizes.isEmpty)
            XCTAssertEqual(probe.pins.count, 3)
            let pin = try XCTUnwrap(probe.pins.first)
            XCTAssertTrue(pin.hasExplicitWakeDateContracts)
            XCTAssertTrue(probe.pins.allSatisfy { $0 == pin })
            XCTAssertEqual(fileSystem.files.count, 12)
            for (path, text) in fileSystem.files {
                XCTAssertFalse(path.contains("changed-"))
                XCTAssertTrue(text.contains("morning_ends"))
                if path.hasSuffix(".json") {
                    let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
                    let sleep = try XCTUnwrap(root["sleep"] as? [String: Any])
                    XCTAssertEqual((sleep["sleepStages"] as? [[String: Any]])?.count, 2000)
                    XCTAssertEqual(sleep["totalDuration"] as? Double, 57600)
                }
            }
        }
    }

    @MainActor
    func testDetailedPinnedRollupsMaterializeBeforeNextCaptureAndRetainOnlySummaries() async throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 15)))
        let dates = (0..<3).map { first.addingTimeInterval(Double($0) * 86400) }
        for background in [false, true] {
            for policy: AppleExportDetailPolicy in [.detailedTimeSeries, .lossless] {
                let outcomes = policy.includesCanonicalArchive ? ["success"] :
                    ["success", "reject", "corrupt", "identity", "destination"] + (background ? ["range_unavailable"] : [])
                for outcome in outcomes {
                    let store = FakeHealthStore()
                    store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = dates.flatMap { owner in
                        let start = owner.addingTimeInterval(-2 * 3600)
                        return (0..<2000).map { ordinal in
                            CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue,
                                startDate: start.addingTimeInterval(Double(ordinal) * 28.8),
                                endDate: start.addingTimeInterval(Double(ordinal + 1) * 28.8))
                        }
                    }
                    let probe = DetailedPinnedDayProbe()
                    probe.failOnRangeCall = outcome == "reject" ? 2 : nil
                    probe.changeRangeIdentity = outcome == "identity"
                    let planner = DetailedPinnedDayPlanner(probe: probe)
                    let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/DetailedPinnedRollup-\(background)-\(policy)-\(outcome)", planner: planner)
                    vault.dailyExportDidCommitForTesting = { probe.commits += 1 }
                    store.beforeQueryCategorySamples = { identifier in
                        guard identifier == .sleepAnalysis else { return }
                        await MainActor.run {
                            if outcome != "range_unavailable" {
                            XCTAssertEqual(probe.rangeBatchSizes.count, probe.captures, "Each detailed day must materialize before the next source capture")
                        }
                            XCTAssertTrue(fileSystem.files.isEmpty, "The entire range must prepare before destination effects")
                            if outcome == "corrupt", probe.captures == 1 {
                                do {
                                    let url = try XCTUnwrap(probe.firstArtifactURL)
                                    var bytes = try Data(contentsOf: url)
                                    XCTAssertFalse(bytes.isEmpty)
                                    bytes[bytes.count - 1] ^= 1
                                    try bytes.write(to: url)
                                } catch { XCTFail("Could not corrupt the private synthetic staged file: \(error)") }
                            }
                            probe.captures += 1
                        }
                    }
                    let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
                    manager.setSleepDayAttribution(.morningEnds)
                    let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [.range])
                    settings.executionSleepCaptureContext = AppleSleepCaptureContext(timeZone: .gmt, sleepDayAttribution: .morningEnds)
                    settings.exportTimeZoneOverride = .gmt
                    settings.detailPolicy = policy
                    settings.includeDataDictionary = false
                    settings.metricSelection.enabledMetrics = ["sleep_total", "sleep_core", "sleep_bedtime", "sleep_wake"]
                    let progress: (Int, Int, String) -> Void = { _, _, _ in
                        settings.filenameFormat = "'changed-'yyyy-MM-dd"
                        settings.exportTimeZoneOverride = TimeZone(identifier: "Asia/Tokyo")!
                        settings.detailPolicy = .summary
                        manager.setSleepDayAttribution(.nightBegins)
                        if outcome == "destination" { vault.vaultURL = URL(fileURLWithPath: "/tmp/ChangedPinnedRangeDestination") }
                    }
                    let result: ExportOrchestrator.ExportResult
                    if background {
                        var snapshot = await ExportSettingsSnapshot.forNewAppleOperation(settings, healthSubfolder: "Health",
                            calendarTimeZone: .gmt, surface: .localVaultRangeWithoutSideEffects)
                        snapshot.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
                        manager.setSleepDayAttribution(.nightBegins)
                        result = await ExportOrchestrator.exportDatesBackground(dates, healthKitManager: manager,
                            vaultManager: vault, settings: settings, frozenSettingsSnapshot: snapshot,
                            requestedRollupDates: outcome == "range_unavailable" ? [first, first.addingTimeInterval(10_000 * 86400)] : nil,
                        operationSurface: .localVaultRangeWithoutSideEffects, onProgress: progress)
                    } else {
                        result = await ExportOrchestrator.exportDates(dates, healthKitManager: manager,
                            vaultManager: vault, settings: settings, onProgress: progress)
                    }
                    if outcome != "success" && outcome != "range_unavailable" {
                        XCTAssertEqual(result.successCount, 0)
                        XCTAssertTrue(fileSystem.files.isEmpty, "Preparation or integrity failure must precede every destination write")
                        XCTAssertEqual(result.failedDateDetails.count, 3)
                        XCTAssertEqual(Set(result.failedDateDetails.map(\.date)).count, 3)
                        XCTAssertEqual(result.completedDates?.count, 0)
                        XCTAssertEqual(probe.captures, outcome == "reject" ? 2 : 3)
                        XCTAssertNotNil(probe.firstArtifactURL)
                        continue
                    }
                    XCTAssertEqual(result.successCount, 3, "\(result.failedDateDetails)")
                    XCTAssertEqual(probe.captures, 3)
                    XCTAssertEqual(probe.commits, 0)
                    XCTAssertEqual(probe.rangeStageCounts, outcome == "range_unavailable" ? [[2000, 2000, 2000]] : [[2000], [2000], [2000], [0, 0, 0]])
                    XCTAssertEqual(probe.rangeBatchSizes, outcome == "range_unavailable" ? [3] : [1, 1, 1, 3])
                    let archive = policy.includesCanonicalArchive ? 1 : 0
                    XCTAssertEqual(probe.rangeArchiveCounts, outcome == "range_unavailable" ? [[0, 0, 0]] : [[archive], [archive], [archive], [0, 0, 0]])
                    if policy.includesCanonicalArchive { XCTAssertFalse(store.completedCanonicalQueryIdentifiers.isEmpty) }
                    XCTAssertEqual(probe.pins.count, outcome == "range_unavailable" ? 1 : 4)
                    let pin = try XCTUnwrap(probe.pins.first)
                    XCTAssertTrue(pin.hasExplicitWakeDateContracts)
                    XCTAssertTrue(probe.pins.allSatisfy { $0 == pin })
                    XCTAssertEqual(fileSystem.files.count, outcome == "range_unavailable" ? 12 : 16)
                    if outcome == "range_unavailable" { XCTAssertEqual(result.partialFailures.count, 1) }
                    for (path, text) in fileSystem.files {
                        XCTAssertFalse(path.contains("changed-"))
                        XCTAssertTrue(text.contains("morning_ends"))
                        if path.hasSuffix(".json") && !path.contains("/Rollups/") {
                            let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
                            let sleep = try XCTUnwrap(root["sleep"] as? [String: Any])
                            XCTAssertEqual((sleep["sleepStages"] as? [[String: Any]])?.count, 2000)
                            XCTAssertEqual(sleep["totalDuration"] as? Double, 57600)
                            XCTAssertEqual(root["healthkit_record_archive"] != nil, policy.includesCanonicalArchive)
                        }
                    }
                }
            }
        }
    }

    @MainActor
    func testDerivedOutputRetention_releasesLooseDaysAndStripsRollupArchives() {
        let date = HealthKitFixtures.referenceDate
        let end = Calendar.current.date(byAdding: .day, value: 1, to: date)!
        var healthData = HealthData(date: date)
        healthData.healthKitRecordArchive = HealthKitRecordArchive(
            captureStatus: .complete,
            dailyOwnership: HealthKitDailyOwnershipMetadata(
                ownerDate: "2026-03-15",
                intervalStart: date,
                intervalEnd: end,
                calendarTimeZoneIdentifier: TimeZone.current.identifier
            )
        )

        let looseSettings = makeExportSettings(formats: [.json], rollupPeriods: [])
        XCTAssertNil(ExportOrchestrator.retainedHealthDataForDerivedOutputs(
            healthData,
            settings: looseSettings
        ))

        let rollupSettings = makeExportSettings(formats: [.json], rollupPeriods: [.weekly])
        let rollupRecord = ExportOrchestrator.retainedHealthDataForDerivedOutputs(
            healthData,
            settings: rollupSettings
        )
        XCTAssertNil(rollupRecord?.healthKitRecordArchive)
        XCTAssertEqual(rollupRecord?.healthKitRecordCaptureStatus, .notRequested)

        let archiveSettings = makeExportSettings(formats: [.json], rollupPeriods: [])
        archiveSettings.archiveExportFiles = true
        let archiveRecord = ExportOrchestrator.retainedHealthDataForDerivedOutputs(
            healthData,
            settings: archiveSettings
        )
        XCTAssertNil(archiveRecord, "Archive source days are disk-backed instead of retained in memory")
    }

    @MainActor
    func testDerivedOutputRetention_sanitizesGranularDayBeforeRollupRetention() {
        let date = HealthKitFixtures.referenceDate
        var healthData = HealthData(date: date)
        healthData.activity.steps = 12_500
        healthData.heart.heartRateSamples = [
            TimeSample(timestamp: date, value: 72),
            TimeSample(timestamp: date.addingTimeInterval(60), value: 75),
        ]
        healthData.heart.hrvSamples = [
            TimeSample(timestamp: date, value: 42)
        ]
        healthData.vitals.bloodOxygenSamples = [
            TimeSample(timestamp: date, value: 0.97)
        ]
        healthData.sleep.stages = [
            SleepStageSample(
                stage: "deep",
                startDate: date,
                endDate: date.addingTimeInterval(5_400)
            )
        ]

        let rollupSettings = makeExportSettings(formats: [.json], rollupPeriods: [.weekly])
        let retained = ExportOrchestrator.retainedHealthDataForDerivedOutputs(
            healthData,
            settings: rollupSettings
        )

        // Roll-ups only need daily aggregates; granular time-series must be
        // sanitized before the day is retained for the whole-run window.
        XCTAssertEqual(
            retained?.activity.steps,
            12_500,
            "Aggregate metrics must survive retention for roll-up summaries"
        )
        XCTAssertTrue(retained?.heart.heartRateSamples.isEmpty == true)
        XCTAssertTrue(retained?.heart.hrvSamples.isEmpty == true)
        XCTAssertTrue(retained?.vitals.bloodOxygenSamples.isEmpty == true)
        XCTAssertTrue(retained?.sleep.stages.isEmpty == true)
        XCTAssertNil(retained?.healthKitRecordArchive)
        XCTAssertEqual(retained?.healthKitRecordCaptureStatus, .notRequested)
    }

    @MainActor
    func testExportDates_writesDataDictionaryOncePerRun() async {
        let firstDate = HealthKitFixtures.referenceDate
        let secondDate = Calendar.current.date(byAdding: .day, value: 1, to: firstDate)!
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: firstDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(vaultPath: "/tmp/DictionaryOnceVault")
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [.weekly])
        settings.includeGranularData = false

        let result = await ExportOrchestrator.exportDates(
            [firstDate, secondDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 2)
        XCTAssertEqual(
            fileSystem.writeCounts["/tmp/DictionaryOnceVault/Health/_healthmd_data_dictionary.json"],
            1
        )
    }

    @MainActor
    func testExportDates_archiveModePacksRollupsIntoZip() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorArchiveTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }

        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.healthSubfolder = "Health"
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)
        let settings = makeExportSettings(formats: [.markdown, .json], rollupPeriods: [.weekly])
        settings.archiveExportFiles = true

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.rollupFileCount, 0)
        XCTAssertEqual(result.archiveCount, 1)
        XCTAssertEqual(result.totalFilesWritten, 1)
        let archiveURL = vaultURL.appendingPathComponent("Health/Health.md Export 2026-03-15.zip")
        XCTAssertTrue(FileManager.default.fileExists(atPath: archiveURL.path))
        XCTAssertEqual(
            vaultManager.lastExportPresentationTarget,
            ExportPresentationTarget(
                fileURL: archiveURL,
                securityScopedRootURL: vaultURL
            )
        )
        let archiveData = try Data(contentsOf: archiveURL)
        XCTAssertNotNil(archiveData.range(of: Data("2026-03-15.md".utf8)))
        XCTAssertNotNil(archiveData.range(of: Data("Rollups/Range/2026-03-15_to_2026-03-15.md".utf8)))
        XCTAssertNotNil(archiveData.range(of: Data("Rollups/Range/2026-03-15_to_2026-03-15.json".utf8)))
        XCTAssertFalse(FileManager.default.fileExists(
            atPath: vaultURL.appendingPathComponent("Health/Rollups/Range/2026-03-15_to_2026-03-15.md").path
        ))
    }

    @MainActor
    func testBackgroundArchiveRetryPreservesOriginalRangeIdentity() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorOriginalArchiveRange-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let originalStart = try XCTUnwrap(utc.date(from: DateComponents(
            year: 2026,
            month: 3,
            day: 14
        )))
        let originalEnd = try XCTUnwrap(utc.date(from: DateComponents(
            year: 2026,
            month: 3,
            day: 15
        )))
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: originalStart)
        HealthKitFixtures.populateAllCategories(store, date: originalEnd)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.healthSubfolder = "Health"
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.archiveExportFiles = true
        settings.includeGranularData = false
        settings.exportTimeZoneOverride = utc.timeZone

        let result = await ExportOrchestrator.exportDatesBackground(
            [originalEnd],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings,
            requestedRollupDates: [originalStart, originalEnd]
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.archiveCount, 1)
        let archiveURL = vaultURL.appendingPathComponent(
            "Health/Health.md Export 2026-03-14_to_2026-03-15.zip"
        )
        let archiveData = try Data(contentsOf: archiveURL)
        XCTAssertNotNil(archiveData.range(of: Data("2026-03-14.json".utf8)))
        XCTAssertNotNil(archiveData.range(of: Data("2026-03-15.json".utf8)))
        XCTAssertNotNil(archiveData.range(of: Data(
            "Rollups/Range/2026-03-14_to_2026-03-15.json".utf8
        )))
    }

    @MainActor
    func testExportDates_archiveCancellationIsTerminalAndNotAPartialFailure() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorArchiveCancellation-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }

        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.healthSubfolder = "Health"
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.archiveExportFiles = true

        var exportTask: Task<ExportOrchestrator.ExportResult, Never>?
        vaultManager.archiveEntryWillAppendForTesting = {
            exportTask?.cancel()
        }
        let task = Task { @MainActor in
            await ExportOrchestrator.exportDates(
                [HealthKitFixtures.referenceDate],
                healthKitManager: healthKitManager,
                vaultManager: vaultManager,
                settings: settings
            )
        }
        exportTask = task
        let result = await task.value

        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(result.archiveCount, 0)
        XCTAssertTrue(result.completedDates?.isEmpty == true)
        XCTAssertFalse(result.partialFailures.contains { $0.dataType == "ZIP archive" })
        XCTAssertFalse(FileManager.default.fileExists(
            atPath: vaultURL.appendingPathComponent("Health/Health.md Export 2026-03-15.zip").path
        ))
        XCTAssertNil(vaultManager.lastExportPresentationTarget)
    }

    @MainActor
    func testExportDates_dailyNotesOnlyUpdatesNoteWithoutAdditionalFiles() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorDailyNotesOnly-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }

        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)

        let settings = makeExportSettings(formats: [], rollupPeriods: [.weekly, .monthly])
        settings.archiveExportFiles = true
        settings.summaryOnlyExport = true
        settings.dailyNoteInjection.enabled = true
        settings.dailyNoteInjection.dailyNotesOnly = true
        settings.dailyNoteInjection.createIfMissing = true
        settings.dailyNoteInjection.folderPath = "Daily"
        let accepted = await ExportSettingsSnapshot.forNewAppleOperation(settings,
            healthSubfolder: vaultManager.healthSubfolder,
            calendarTimeZone: settings.exportTimeZoneOverride,
            surface: .localVaultRangeWithoutSideEffects)
        XCTAssertNil(accepted.appleExportEnginePin, "Daily-note-only work must preserve native authority")
        XCTAssertTrue(accepted.dailyNotesOnlyModeEnabled)
        XCTAssertTrue(accepted.makeAdvancedExportSettings().dailyNotesOnlyModeEnabled)

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1, "\(result.failedDateDetails)")
        XCTAssertEqual(result.formatsPerDate, 0)
        XCTAssertEqual(result.totalFilesWritten, 0)
        XCTAssertEqual(result.dailyNoteUpdateCount, 1)
        XCTAssertEqual(result.dailyNoteSkipCount, 0)
        XCTAssertTrue(result.isFullSuccess)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: vaultURL.path), ["Daily"])
    }

    @MainActor
    func testExportDates_dailyNotesOnlyMissingNoteIsTerminalSkip() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorDailyNotesOnlySkip-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }

        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)

        let settings = makeExportSettings(formats: [], rollupPeriods: [])
        settings.dailyNoteInjection.enabled = true
        settings.dailyNoteInjection.dailyNotesOnly = true
        settings.dailyNoteInjection.createIfMissing = false

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 0)
        XCTAssertEqual(result.dailyNoteSkipCount, 1)
        XCTAssertEqual(result.failedDateDetails.first?.reason, .noHealthData)
        XCTAssertEqual(result.completedDates, [HealthKitFixtures.referenceDate])
        XCTAssertTrue(result.didCompleteAllRequestedDates)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: vaultURL.path).isEmpty)
    }

    @MainActor
    func testExportDates_summaryOnlyWritesRollupsWithoutDailyFiles() async throws {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager(vaultPath: "/tmp/SummaryOnlyVault")
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [.monthly])
        settings.summaryOnlyExport = true
        settings.includeGranularData = false
        settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")!
        var progress: [(processed: Int, total: Int, date: String)] = []

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings,
            onProgress: { processed, total, date in
                progress.append((processed, total, date))
            }
        )

        XCTAssertEqual(progress.count, 2)
        XCTAssertEqual(progress.first?.processed, 1)
        XCTAssertEqual(progress.last?.processed, 2)
        XCTAssertEqual(progress.last?.date, "summary files")
        XCTAssertTrue(progress.allSatisfy { $0.total == 2 })
        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.formatsPerDate, 0)
        XCTAssertEqual(result.rollupFileCount, 1)
        // Range roll-up + data dictionary (asserted below).
        XCTAssertEqual(result.totalFilesWritten, 2)
        XCTAssertTrue(result.isFullSuccess)
        XCTAssertNil(fileSystem.files.first { path, _ in
            path.hasSuffix("/Health/2026-03-15.md")
        }, "Summary-only mode must not write daily aggregate files")

        let rangeRollup = try XCTUnwrap(
            fileSystem.files.first { path, _ in
                path.hasSuffix("/Health/Rollups/Range/2026-03-15_to_2026-03-15.md")
            }?.value,
            "Expected range-v9 summary"
        )
        XCTAssertTrue(rangeRollup.contains("schema: healthmd.rollup_summary"))
        XCTAssertTrue(rangeRollup.contains("schema_version: 9"))
        XCTAssertTrue(rangeRollup.contains("rollup_period: range"))
        XCTAssertNotNil(fileSystem.files.first { path, _ in
            path.hasSuffix("/Health/_healthmd_data_dictionary.json")
        }, "Summary-only roll-up exports should still write the data dictionary")
        XCTAssertEqual(
            vaultManager.lastExportPresentationTarget,
            ExportPresentationTarget(
                fileURL: URL(fileURLWithPath: "/tmp/SummaryOnlyVault/Health/Rollups/Range/2026-03-15_to_2026-03-15.md"),
                securityScopedRootURL: URL(fileURLWithPath: "/tmp/SummaryOnlyVault")
            )
        )
    }

    @MainActor
    func testExportDates_summaryOnlyNoDataCompletesTerminalDates() async {
        UserDefaults.standard.set(
            "shadow",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }
        let dates = [
            makeDate(2026, 3, 15),
            makeDate(2026, 3, 16)
        ]
        let store = FakeHealthStore()
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/SummaryOnlyNoDataVault")
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [.monthly])
        settings.summaryOnlyExport = true
        settings.includeGranularData = false
        settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")!

        let result = await ExportOrchestrator.exportDates(
            dates,
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 0)
        XCTAssertEqual(result.failedDateDetails.map(\.reason), [.noHealthData, .noHealthData])
        XCTAssertEqual(result.failedDateDetails.map(\.date), dates)
        XCTAssertEqual(Set(result.completedDates ?? []), Set(dates))
        XCTAssertTrue(result.didCompleteAllRequestedDates)
    }

    @MainActor
    func testExportDates_legacySummaryOnlyProgressIncludesFinalization() async {
        UserDefaults.standard.set(
            "legacy",
            forKey: AppleExportEnginePolicyResolver.userDefaultsKey
        )
        defer {
            UserDefaults.standard.removeObject(
                forKey: AppleExportEnginePolicyResolver.userDefaultsKey
            )
        }

        let store = FakeHealthStore()
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, _) = makeVaultManager(vaultPath: "/tmp/LegacySummaryProgressVault")
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [.weekly])
        settings.summaryOnlyExport = true
        settings.includeGranularData = false
        settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")!
        var progress: [(processed: Int, total: Int, label: String)] = []

        _ = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings,
            onProgress: { processed, total, label in
                progress.append((processed, total, label))
            }
        )

        XCTAssertEqual(progress.count, 2)
        XCTAssertTrue(progress.allSatisfy { $0.total == 2 })
        XCTAssertEqual(progress.last?.processed, 2)
        XCTAssertEqual(progress.last?.label, "summary files")
    }

    @MainActor
    func testExportDates_summaryOnlyArchivePacksRollupsWithoutDailyFiles() async throws {
        let vaultURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExportOrchestratorSummaryOnlyArchiveTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: vaultURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: vaultURL) }

        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.accessGranted = true
        let vaultManager = VaultManager(
            defaults: FakeUserDefaults(),
            fileSystem: SystemFileSystem(),
            bookmarkResolver: bookmarkResolver
        )
        vaultManager.healthSubfolder = "Health"
        vaultManager.setVaultFolder(vaultURL)
        Self.retainedManagers.append(vaultManager)
        let settings = makeExportSettings(formats: [.markdown, .json], rollupPeriods: [.weekly])
        settings.summaryOnlyExport = true
        settings.archiveExportFiles = true

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.formatsPerDate, 0)
        XCTAssertEqual(result.rollupFileCount, 0)
        XCTAssertEqual(result.archiveCount, 1)
        XCTAssertEqual(result.totalFilesWritten, 1)
        let archiveURL = vaultURL.appendingPathComponent("Health/Health.md Export 2026-03-15.zip")
        XCTAssertTrue(FileManager.default.fileExists(atPath: archiveURL.path))
        let archiveData = try Data(contentsOf: archiveURL)
        XCTAssertNotNil(archiveData.range(of: Data("Rollups/Range/2026-03-15_to_2026-03-15.md".utf8)))
        XCTAssertNotNil(archiveData.range(of: Data("Rollups/Range/2026-03-15_to_2026-03-15.json".utf8)))
    }

    @MainActor
    func testExportDates_partialHealthKitFailure_writesSuccessfulCategoriesAndReturnsWarning() async throws {
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
        store.errorsForCategorySamples[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = HealthKitFixtures.genericQueryError
        let healthKitManager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vaultManager, fileSystem) = makeVaultManager()
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [.weekly])

        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate],
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: settings
        )

        XCTAssertEqual(result.successCount, 1)
        XCTAssertEqual(result.totalCount, 1)
        XCTAssertEqual(result.rollupFileCount, 1)
        // Markdown daily file + data dictionary + range roll-up.
        XCTAssertEqual(result.totalFilesWritten, 3)
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertFalse(result.isFullSuccess)

        let failure = try XCTUnwrap(result.partialFailures.first)
        XCTAssertEqual(failure.dataType, "sleep")
        XCTAssertTrue(failure.summary.contains("Query failed"))
        XCTAssertTrue(result.partialFailureSummary.contains("Warning"))
        XCTAssertTrue(result.partialFailureSummary.contains("sleep"))

        let aggregateOutput = try XCTUnwrap(
            fileSystem.files.first { path, _ in
                path.hasSuffix("/Health/2026-03-15.md")
            }?.value,
            "Expected the aggregate Markdown export"
        )
        XCTAssertTrue(aggregateOutput.contains("Steps"), "Activity data should still export after a sleep fetch failure")
        XCTAssertTrue(aggregateOutput.contains("12,500"), "Successful activity values should be written to the export file")
        XCTAssertTrue(aggregateOutput.contains("Heart"), "Heart data should still export after a sleep fetch failure")
        XCTAssertTrue(aggregateOutput.contains("Average HR"), "Successful heart values should be written to the export file")

        let rangeRollup = try XCTUnwrap(
            fileSystem.files.first { path, _ in
                path.hasSuffix("/Health/Rollups/Range/2026-03-15_to_2026-03-15.md")
            }?.value,
            "Expected range-v9 summary for the successful daily export"
        )
        XCTAssertTrue(rangeRollup.contains("schema: healthmd.rollup_summary"))
        XCTAssertTrue(rangeRollup.contains("schema_version: 9"))
        XCTAssertTrue(rangeRollup.contains("days_counted: 1"))
        XCTAssertTrue(rangeRollup.contains("| Steps | `steps` | 12,500 | steps | 1/1 | sum |"))
    }

    func testExportResult_cancelled_withSomeSuccess() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 2,
            totalCount: 5,
            failedDateDetails: [],
            wasCancelled: true
        )
        XCTAssertFalse(result.isFullSuccess) // cancelled, so not full success
        XCTAssertTrue(result.isPartialSuccess) // has some success + cancelled
    }

    func testExportResult_cancelled_noSuccess() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 5,
            failedDateDetails: [],
            wasCancelled: true
        )
        XCTAssertFalse(result.isFullSuccess)
        XCTAssertFalse(result.isPartialSuccess)
        XCTAssertTrue(result.isFailure)
    }

    func testExportResult_zeroTotal() {
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 0,
            failedDateDetails: []
        )
        XCTAssertFalse(result.isFullSuccess) // totalCount must be > 0
        XCTAssertFalse(result.isPartialSuccess)
        XCTAssertFalse(result.isFailure) // totalCount must be > 0
    }

    @MainActor
    func testSleepAttributionNightOperationSurvivesPreferenceEditBetweenActualDailyFetches() async throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let night = calendar.date(from: DateComponents(year: 2026, month: 8, day: 9))!
        let wake = calendar.date(byAdding: .day, value: 1, to: night)!
        let start = calendar.date(bySettingHour: 23, minute: 45, second: 0, of: night)!
        let end = calendar.date(bySettingHour: 7, minute: 30, second: 0, of: wake)!
        let store = FakeHealthStore()
        for date in [night, wake] { HealthKitFixtures.populateAllCategories(store, date: date) }
        store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = [
            CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, startDate: start, endDate: end)
        ]
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/SleepPinnedOperationVault")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.executionSleepCaptureContext = nil
        let result = await ExportOrchestrator.exportDates([night, wake], healthKitManager: manager,
            vaultManager: vault, settings: settings, onProgress: { index, _, _ in
                if index == 1 { manager.setSleepDayAttribution(.morningEnds) }
            })
        XCTAssertTrue(result.failedDateDetails.isEmpty,
            "Pinned export failures: \(result.failedDateDetails.map { String(describing: $0.reason) + ": " + ($0.errorDetails ?? "") })")
        XCTAssertEqual(result.successCount, 2)
        let records = try fileSystem.files.filter { !$0.key.hasSuffix("data_dictionary.json") }.map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.value.utf8)) as? [String: Any])
        }
        let durations = records.compactMap { ($0["sleep"] as? [String: Any])?["totalDuration"] as? Double }
        XCTAssertEqual(durations, [465 * 60], "Adjacent dates must own the synthetic overnight session exactly once")
        XCTAssertEqual(manager.sleepDayAttribution, .morningEnds)
    }

    @MainActor
    func testMorningSummaryOnlyWritesSuccessorRangeFilesWithoutDailyNotes() async throws {
        for background in [false, true] {
            let store = FakeHealthStore()
            HealthKitFixtures.populateAllCategories(store, date: HealthKitFixtures.referenceDate)
            let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
            manager.setSleepDayAttribution(.morningEnds)
            let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/MorningSummaryOnly-\(background)")
            let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [.range])
            settings.executionSleepCaptureContext = nil
            settings.summaryOnlyExport = true
            settings.dailyNoteInjection.enabled = true
            settings.includeDataDictionary = false
            settings.metricSelection.enabledMetrics = ["steps", "sleep_total"]
            let result: ExportOrchestrator.ExportResult
            if background {
                result = await ExportOrchestrator.exportDatesBackground([HealthKitFixtures.referenceDate],
                    healthKitManager: manager, vaultManager: vault, settings: settings)
            } else {
                result = await ExportOrchestrator.exportDates([HealthKitFixtures.referenceDate],
                    healthKitManager: manager, vaultManager: vault, settings: settings)
            }
            XCTAssertEqual(result.successCount, 1, "\(result.failedDateDetails)")
            XCTAssertEqual(result.totalFilesWritten, 4)
            XCTAssertEqual(result.rollupFileCount, 4)
            XCTAssertEqual(result.looseAggregateFileCount, 0)
            XCTAssertEqual(result.dailyNoteUpdateCount, 0)
            XCTAssertEqual(fileSystem.files.count, 4)
            XCTAssertTrue(fileSystem.files.keys.allSatisfy { $0.contains("/Rollups/Range/") })
            let json = try XCTUnwrap(fileSystem.files.first { $0.key.hasSuffix(".json") }?.value)
            XCTAssertTrue(json.contains("apple-v11"), "Range summaries must retain successor authority")
            XCTAssertTrue(json.contains("morning_ends"))
        }
    }

    @MainActor
    func testForegroundDoesNotAdoptProviderConnectedAfterRendererSelection() async throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 7, day: 1)))
        let wake = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))
        for mode in SleepDayAttribution.allCases {
            let store = FakeHealthStore()
            store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
            let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
            manager.setSleepDayAttribution(mode)
            let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/ProviderConnectedMidExport-\(mode.rawValue)")
            let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [])
            settings.executionSleepCaptureContext = nil
            settings.exportTimeZoneOverride = zone
            settings.metricSelection.enabledMetrics = ["steps"]
            settings.detailPolicy = .summary
            settings.includeDataDictionary = false
            let providers = SuppressedMorningProviderProbe(connectedCount: 0)
            let result = await ExportOrchestrator.exportDates([first, wake], healthKitManager: manager,
                vaultManager: vault, settings: settings, externalIntegrations: providers,
                onProgress: { _, _, _ in providers.connectedCount = 1 })
            XCTAssertEqual(result.successCount, 2, "\(result.failedDateDetails)")
            XCTAssertEqual(result.totalFilesWritten, 8)
            XCTAssertEqual(result.externalRecordFileCount, 0)
            XCTAssertEqual(fileSystem.files.count, 8)
            XCTAssertEqual(providers.fetchCount, 0,
                "A new connection cannot join an already accepted export")
            XCTAssertEqual(providers.connectedProviderCountReads, ConnectedAppsFeature.isEnabled ? 1 : 0)
            for file in fileSystem.files where file.key.hasSuffix(".json") {
                let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(file.value.utf8)) as? [String: Any])
                XCTAssertEqual(root["schema_version"] as? Int, mode == .morningEnds ? 11 : 8)
                XCTAssertNil(root["providers"])
            }
        }
    }

    @MainActor
    func testForegroundBindsProviderAdapterOnceBeforeProgressChangesSelection() async throws {
        guard ConnectedAppsFeature.isEnabled else { throw XCTSkip("Requires Connected Apps test host") }
        let first = HealthKitFixtures.referenceDate
        let next = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: 1, to: first))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.nightBegins)
        let (vault, _) = makeVaultManager(vaultPath: "/tmp/BoundProviderAdapter")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        settings.executionSleepCaptureContext = nil
        settings.includeDataDictionary = false
        let providers = BoundProviderAdapterProbe()
        let result = await ExportOrchestrator.exportDates([first, next], healthKitManager: manager,
            vaultManager: vault, settings: settings, externalIntegrations: providers,
            onProgress: { _, _, _ in providers.connectedCount = 0 })
        XCTAssertEqual(result.successCount, 2, "\(result.failedDateDetails)")
        XCTAssertEqual(providers.bindCount, 1)
        XCTAssertEqual(providers.fetchCount, 0, "The live adapter cannot serve accepted capture")
        XCTAssertEqual(providers.bound.fetchCount, 2)
        XCTAssertEqual(providers.bound.beginCount, 1)
        XCTAssertEqual(providers.bound.endCount, 1)
    }

    @MainActor
    func testMorningSummaryOnlyDoesNotAcquireSuppressedConnectedProviderAuthority() async throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 7, day: 1)))
        let wake = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))
        let start = try XCTUnwrap(calendar.date(bySettingHour: 10, minute: 0, second: 0, of: first))
        let end = try XCTUnwrap(calendar.date(bySettingHour: 13, minute: 0, second: 0, of: wake))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
        store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = [
            CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, startDate: start, endDate: end)
        ]
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/MorningSummaryConnectedProvider")
        let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [.range])
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = zone
        settings.summaryOnlyExport = true
        settings.detailPolicy = .summary
        settings.includeDataDictionary = false
        settings.metricSelection.enabledMetrics = ["steps", "sleep_total", "sleep_core", "sleep_bedtime", "sleep_wake"]
        XCTAssertFalse(settings.writesExternalProviderSidecars)
        let providers = SuppressedMorningProviderProbe()
        let result = await ExportOrchestrator.exportDates([first, wake], healthKitManager: manager,
            vaultManager: vault, settings: settings, externalIntegrations: providers)
        XCTAssertEqual(result.successCount, 2, "\(result.failedDateDetails)")
        XCTAssertEqual(result.rollupFileCount, 4)
        XCTAssertEqual(result.externalRecordFileCount, 0)
        XCTAssertEqual(fileSystem.files.count, 4)
        XCTAssertEqual(providers.fetchCount, 0)
        XCTAssertEqual(providers.connectedProviderCountReads, 0,
            "Suppressed sidecars must not affect fresh renderer admission")
        let json = try XCTUnwrap(fileSystem.files.first { $0.key.hasSuffix(".json") }?.value)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(root["schema_version"] as? Int, 11)
        XCTAssertTrue(json.contains("morning_ends"))
        XCTAssertTrue(json.replacingOccurrences(of: "\\/", with: "/").contains("Asia/Kathmandu"))
        XCTAssertTrue(fileSystem.files.keys.allSatisfy { $0.contains("Rollups") })
    }

    @MainActor
    func testMorningConnectedProviderStagesDailyAndRangeFilesWithFrozenSource() async throws {
        guard ConnectedAppsFeature.isEnabled else { throw XCTSkip("Requires Connected Apps test host") }
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 7, day: 1)))
        let wake = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))
        let start = try XCTUnwrap(calendar.date(bySettingHour: 10, minute: 0, second: 0, of: first))
        let end = try XCTUnwrap(calendar.date(bySettingHour: 13, minute: 0, second: 0, of: wake))
        for background in [false, true] {
            for scenario in ["daily", "range", "primary", "primary_daily", "destination", "cancel", "invalid", "sidecar_corrupt"] {
                let includeRange = !["daily", "primary_daily"].contains(scenario)
                let includesProvider = !["primary", "primary_daily"].contains(scenario)
                let expectedSidecars = includesProvider ? 2 : 0
                let store = FakeHealthStore()
                store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
                store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = [
                    CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, startDate: start, endDate: end)
                ]
                let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
                manager.setSleepDayAttribution(.morningEnds)
                let staging = FileManager.default.temporaryDirectory.appendingPathComponent("MorningProviderSpool-" + UUID().uuidString)
                try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                defer { try? FileManager.default.removeItem(at: staging) }
                var corruptedSidecar = false
                let retention = DetailedPinnedDayProbe()
                let (vault, files) = makeVaultManager(vaultPath: "/tmp/MorningProvider-\(includeRange)",
                    planner: DetailedPinnedDayPlanner(probe: retention), providerStagingDirectory: staging)
                let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: includeRange ? [.range] : [])
                settings.executionSleepCaptureContext = nil
                settings.exportTimeZoneOverride = zone
                settings.metricSelection.enabledMetrics = ["steps", "sleep_total", "sleep_core", "sleep_bedtime", "sleep_wake"]
                settings.detailPolicy = .summary
                settings.includeDataDictionary = false
                settings.includeMetadata = true
                let providers = MorningProviderRangeProbe()
                providers.invalidDate = scenario == "invalid"
                let progress: (Int, Int, String) -> Void = { _, _, _ in
                    if scenario == "sidecar_corrupt", !corruptedSidecar {
                        let urls = FileManager.default.enumerator(at: staging, includingPropertiesForKeys: nil)?.allObjects.compactMap { $0 as? URL } ?? []
                        do {
                            let url = try XCTUnwrap(urls.first { $0.pathExtension == "tmp" })
                            var bytes = try Data(contentsOf: url)
                            XCTAssertFalse(bytes.isEmpty)
                            bytes[bytes.count - 1] ^= 1
                            try bytes.write(to: url)
                            corruptedSidecar = true
                        } catch { XCTFail("Could not corrupt owned synthetic sidecar: \(error)") }
                    }
                    providers.strain = 999
                    vault.healthSubfolder = "Changed"
                    if scenario == "destination" { vault.vaultURL = URL(fileURLWithPath: "/tmp/MorningProviderChanged") }
                    if scenario == "cancel" { withUnsafeCurrentTask { $0?.cancel() } }
                    manager.setSleepDayAttribution(.nightBegins)
                    settings.exportTimeZoneOverride = TimeZone(identifier: "Europe/Berlin")
                }
                let pending = Task {
                    if background {
                        return await ExportOrchestrator.exportDatesBackground([first, wake], healthKitManager: manager,
                            vaultManager: vault, settings: settings, externalIntegrations: includesProvider ? providers : nil, onProgress: progress)
                    }
                    return await ExportOrchestrator.exportDates([first, wake], healthKitManager: manager,
                        vaultManager: vault, settings: settings, externalIntegrations: includesProvider ? providers : nil, onProgress: progress)
                }
                let result = await pending.value
                XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: staging.path).isEmpty,
                              "Completed, cancelled and failed captures must release their private sidecar files")
                if ["destination", "cancel", "invalid", "sidecar_corrupt"].contains(scenario) {
                    XCTAssertEqual(result.successCount, 0, scenario)
                    XCTAssertEqual(result.totalFilesWritten, 0, scenario)
                    XCTAssertTrue(files.files.isEmpty, "Every byte must be staged and preflighted before destination effects: " + scenario)
                    XCTAssertTrue(try XCTUnwrap(providers.accepted).completionSignals.contains(false),
                                  "An uncommitted provider capture must mark the enclosing action unsuccessful")
                    if scenario == "cancel" { XCTAssertTrue(result.wasCancelled) }
                    else { XCTAssertFalse(result.failedDateDetails.isEmpty) }
                    continue
                }
                XCTAssertFalse(files.files.keys.contains { $0.contains("/Changed/") })
                XCTAssertEqual(result.successCount, 2, "\(result.failedDateDetails)")
                if includesProvider && includeRange {
                    XCTAssertEqual(retention.rangeProviderCounts, [[1], [1], [0, 0]],
                                   "Provider collections must leave the retained corpus after daily materialization")
                }
                XCTAssertEqual(result.externalRecordFileCount, expectedSidecars)
                XCTAssertEqual(result.looseAggregateFileCount, 8)
                XCTAssertEqual(result.rollupFileCount, includeRange ? 4 : 0)
                XCTAssertEqual(result.totalFilesWritten, (includeRange ? 12 : 8) + expectedSidecars)
                XCTAssertEqual(files.files.count, (includeRange ? 12 : 8) + expectedSidecars)
                XCTAssertEqual(providers.bindCount, includesProvider ? 1 : 0)
                XCTAssertEqual(providers.liveFetchCount, 0)
                if includesProvider {
                    let child = try XCTUnwrap(providers.accepted)
                    XCTAssertEqual(child.calendars, [zone.identifier, zone.identifier])
                    XCTAssertFalse(child.completionSignals.isEmpty)
                    XCTAssertTrue(child.completionSignals.allSatisfy { $0 })
                }
                let sidecars = files.files.filter { $0.key.contains("/integrations/") }
                XCTAssertEqual(sidecars.count, expectedSidecars)
                for value in sidecars.values {
                    let decoder = JSONDecoder()
                    decoder.dateDecodingStrategy = .iso8601
                    let record = try decoder.decode(ExternalDailyRecord.self, from: Data(value.utf8))
                    XCTAssertEqual(record.schemaVersion, 1)
                    XCTAssertEqual(record.provider, .whoop)
                    XCTAssertFalse(record.payloads.isEmpty)
                    XCTAssertFalse(value.contains("999"))
                    XCTAssertFalse(value.contains("morning_ends"), "Provider-native facts keep independent semantics")
                }
                let dailyFormats = files.files.filter { !$0.key.contains("/integrations/") && !$0.key.contains("Rollups") }
                XCTAssertEqual(dailyFormats.count, 8)
                for content in dailyFormats.values {
                    XCTAssertEqual(content.lowercased().contains("whoop"), includesProvider,
                                   "Provider participation must match the accepted source")
                    XCTAssertTrue(content.contains("morning_ends"))
                    XCTAssertTrue(content.replacingOccurrences(of: "\\/", with: "/").contains(zone.identifier))
                    XCTAssertFalse(content.contains("Europe/Berlin"))
                }
                let daily = try files.files.filter { $0.key.hasSuffix(".json") && !$0.key.contains("/integrations/") }.map {
                    try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.value.utf8)) as? [String: Any])
                }.filter { $0["date"] as? String != nil }
                XCTAssertEqual(daily.count, 2)
                for object in daily {
                    XCTAssertEqual(object["schema_version"] as? Int, 11)
                    if includesProvider {
                        let provider = try XCTUnwrap((object["providers"] as? [String: Any])?["whoop"] as? [String: Any])
                        XCTAssertEqual(provider["schema_version"] as? Int, 1)
                    } else { XCTAssertNil(object["providers"]) }
                }
                let owned = try XCTUnwrap(daily.first { $0["sleep"] != nil })
                XCTAssertEqual(owned["date"] as? String, "2026-07-02")
                XCTAssertEqual((owned["sleep"] as? [String: Any])?["totalDuration"] as? Double, 27 * 60 * 60)
            }
        }
    }

    @MainActor
    func testProviderSidecarsPreserveV1BytesWithBorrowedFileCleanup() throws {
        let parent = FileManager.default.temporaryDirectory.appendingPathComponent("ProviderSidecarLeaseTests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: parent) }
        let (vault, destination) = makeVaultManager(providerStagingDirectory: parent)
        let payload = ExternalProviderPayload(name: "cycles", endpoint: "https://redacted.invalid/cycles", statusCode: 200,
            fetchedAt: Date(timeIntervalSince1970: 0), data: .object(["padding": .string(String(repeating: "x", count: 1_100_000))]))
        let first = ExternalDailyRecord(provider: .whoop, date: "2026-07-01", fetchedAt: Date(timeIntervalSince1970: 0), payloads: [payload])
        var second = first
        second.date = "2026-07-02"
        var files: [AppleLooseDailyProviderSidecar]? = try vault.materializeExternalDailyRecords([first, second], healthSubfolder: "Health")
        XCTAssertEqual(files?.count, 2)
        let urls = try XCTUnwrap(files).map { $0.artifact.url }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        let expected = try encoder.encode(first)
        XCTAssertEqual(files?[0].relativePath, "Health/integrations/whoop/2026-07-01.json")
        XCTAssertEqual(try files?[0].artifact.materializedData(), expected)
        XCTAssertEqual(files?[0].artifact.descriptor.byteCount, UInt64(expected.count))
        XCTAssertEqual(files?[0].artifact.descriptor.mediaType, "application/json")
        XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: urls[0].path)[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: urls[0].deletingLastPathComponent().path)[.posixPermissions] as? NSNumber)?.intValue, 0o700)
        var total = 0
        try files?[0].artifact.forEachChunk(chunkSize: 8192) { chunk in
            XCTAssertLessThanOrEqual(chunk.count, 8192)
            total += chunk.count
        }
        XCTAssertEqual(total, expected.count)
        XCTAssertTrue(destination.files.isEmpty)
        var borrowed = files?[0].artifact
        files = nil
        XCTAssertNotNil(borrowed)
        XCTAssertTrue(FileManager.default.fileExists(atPath: urls[0].path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: urls[1].path))
        XCTAssertNoThrow(try borrowed?.validateIntegrity())
        borrowed = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: urls[0].path))
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: parent.path).isEmpty)
    }

    @MainActor
    func testProviderSidecarBatchFailureRemovesOnlyItsOwnedStagingDirectory() throws {
        let parent = FileManager.default.temporaryDirectory.appendingPathComponent("ProviderSidecarFailureTests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: parent) }
        let sentinel = parent.appendingPathComponent("sentinel")
        try Data("keep".utf8).write(to: sentinel)
        let (vault, destination) = makeVaultManager(providerStagingDirectory: parent)
        let first = ExternalDailyRecord(provider: .whoop, date: "2026-07-01", payloads: [], warnings: ["Synthetic missing resource"])
        var invalid = first
        invalid.date = "2026-13-99"
        XCTAssertThrowsError(try vault.materializeExternalDailyRecords([first, invalid], healthSubfolder: "Health"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: parent.path), ["sentinel"])
        XCTAssertEqual(try Data(contentsOf: sentinel), Data("keep".utf8))
        XCTAssertTrue(destination.files.isEmpty)
    }

    @MainActor
    func testFrozenMorningBackgroundCannotAcquireLiveProviderAuthority() async throws {
        guard ConnectedAppsFeature.isEnabled else { throw XCTSkip("Requires Connected Apps test host") }
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        let (vault, files) = makeVaultManager(vaultPath: "/tmp/FrozenMorningProviderAuthority")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = zone
        settings.includeDataDictionary = false
        let context = AppleSleepCaptureContext(timeZone: zone, sleepDayAttribution: .morningEnds)
        let snapshot = await AppleSleepCaptureContext.pinned.withValue(context) {
            await ExportSettingsSnapshot.forNewAppleOperation(settings, healthSubfolder: vault.healthSubfolder,
                calendarTimeZone: zone, surface: .localVaultRangeWithProviderSidecars)
        }
        XCTAssertTrue(try XCTUnwrap(snapshot.appleExportEnginePin).isWakeDate)
        let originalPin = snapshot.appleExportEnginePin
        manager.setSleepDayAttribution(.nightBegins)
        settings.exportTimeZoneOverride = TimeZone(identifier: "Europe/Berlin")
        settings.summaryOnlyExport = true
        XCTAssertFalse(settings.writesExternalProviderSidecars)
        XCTAssertTrue(snapshot.makeAdvancedExportSettings().writesExternalProviderSidecars)
        for passesSnapshot in [true, false] {
            let providers = MorningProviderRangeProbe()
            let suppliedSettings = passesSnapshot ? settings : snapshot.makeAdvancedExportSettings()
            let result = await ExportOrchestrator.exportDatesBackground([HealthKitFixtures.referenceDate],
                healthKitManager: manager, vaultManager: vault, settings: suppliedSettings,
                frozenSettingsSnapshot: passesSnapshot ? snapshot : nil, operationSurface: .localVaultRangeWithProviderSidecars,
                externalIntegrations: providers)
            XCTAssertEqual(result.successCount, 0)
            XCTAssertEqual(result.totalFilesWritten, 0)
            XCTAssertFalse(result.failedDateDetails.isEmpty)
            XCTAssertTrue(files.files.isEmpty)
            XCTAssertTrue(store.queriedSumIdentifiers.isEmpty)
            XCTAssertTrue(try XCTUnwrap(providers.accepted).calendars.isEmpty)
            XCTAssertEqual(snapshot.appleExportEnginePin, originalPin)
        }
        let withoutCurrentProviders = await ExportOrchestrator.exportDatesBackground([HealthKitFixtures.referenceDate],
            healthKitManager: manager, vaultManager: vault, settings: settings,
            frozenSettingsSnapshot: snapshot, operationSurface: .localVaultRangeWithProviderSidecars)
        XCTAssertEqual(withoutCurrentProviders.successCount, 0,
                       "Missing saved source authority cannot be inferred from today's empty provider list")
        XCTAssertTrue(files.files.isEmpty)
        XCTAssertTrue(store.queriedSumIdentifiers.isEmpty)
    }

    @MainActor
    func testFrozenMorningSummaryIgnoresLiveProviderParticipationChanges() async throws {
        guard ConnectedAppsFeature.isEnabled else { throw XCTSkip("Requires Connected Apps test host") }
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        let (vault, files) = makeVaultManager(vaultPath: "/tmp/FrozenMorningProviderAuthority")
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [.range])
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = zone
        settings.includeDataDictionary = false
        settings.summaryOnlyExport = true
        let context = AppleSleepCaptureContext(timeZone: zone, sleepDayAttribution: .morningEnds)
        let snapshot = await AppleSleepCaptureContext.pinned.withValue(context) {
            await ExportSettingsSnapshot.forNewAppleOperation(settings, healthSubfolder: vault.healthSubfolder,
                calendarTimeZone: zone, surface: .localVaultRangeWithoutSideEffects)
        }
        XCTAssertTrue(try XCTUnwrap(snapshot.appleExportEnginePin).isWakeDate)
        let originalPin = snapshot.appleExportEnginePin
        manager.setSleepDayAttribution(.nightBegins)
        settings.exportTimeZoneOverride = TimeZone(identifier: "Europe/Berlin")
        settings.summaryOnlyExport = false
        XCTAssertTrue(settings.writesExternalProviderSidecars)
        XCTAssertFalse(snapshot.makeAdvancedExportSettings().writesExternalProviderSidecars)
        let providers = MorningProviderRangeProbe()
        let result = await ExportOrchestrator.exportDatesBackground([HealthKitFixtures.referenceDate],
            healthKitManager: manager, vaultManager: vault, settings: settings,
            frozenSettingsSnapshot: snapshot, operationSurface: .localVaultRangeWithoutSideEffects,
            externalIntegrations: providers)
        XCTAssertEqual(result.successCount, 1, "\(result.failedDateDetails)")
        XCTAssertEqual(result.totalFilesWritten, 1)
        XCTAssertEqual(result.rollupFileCount, 1)
        XCTAssertEqual(result.externalRecordFileCount, 0)
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertEqual(files.files.count, 1)
        XCTAssertFalse(store.queriedSumIdentifiers.isEmpty)
        XCTAssertTrue(try XCTUnwrap(providers.accepted).calendars.isEmpty)
        XCTAssertEqual(snapshot.appleExportEnginePin, originalPin)
    }

    @MainActor
    func testFreshMorningForegroundRangeCapturesWholeSessionAndCommitsEveryFormatUnderFrozenV11() async throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 7, day: 1)))
        let wake = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))
        let start = try XCTUnwrap(calendar.date(bySettingHour: 10, minute: 0, second: 0, of: first))
        let end = try XCTUnwrap(calendar.date(bySettingHour: 13, minute: 0, second: 0, of: wake))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 10 : nil }
        store.categorySampleResults[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = [
            CategorySampleValue(value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, startDate: start, endDate: end)
        ]
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/MorningRangeRealPipeline")
        let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [.range])
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = zone
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps", "sleep_total", "sleep_core", "sleep_bedtime", "sleep_wake"]
        settings.detailPolicy = .summary
        settings.includeDataDictionary = false
        let result = await ExportOrchestrator.exportDates([first, wake], healthKitManager: manager,
            vaultManager: vault, settings: settings, onProgress: { _, _, _ in
                manager.setSleepDayAttribution(.nightBegins)
                settings.exportTimeZoneOverride = TimeZone(identifier: "Europe/Berlin")
                settings.generateRangeSummary = false
            })
        XCTAssertEqual(result.successCount, 2, "\(result.failedDateDetails)")
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertEqual(fileSystem.files.count, 12, "Two daily files per format plus one range file per format")
        for content in fileSystem.files.values {
            let normalized = content.replacingOccurrences(of: "\\/", with: "/")
            XCTAssertTrue(normalized.contains("morning_ends"))
            XCTAssertTrue(normalized.contains("Asia/Kathmandu"))
            XCTAssertFalse(normalized.contains("Europe/Berlin"))
        }
        let json = try fileSystem.files.filter { $0.key.hasSuffix(".json") }.map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.value.utf8)) as? [String: Any])
        }
        let daily = json.filter { $0["date"] as? String != nil }
        XCTAssertEqual(daily.count, 2)
        let sleepDays = daily.filter { $0["sleep"] != nil }
        XCTAssertEqual(sleepDays.count, 1)
        let owned = try XCTUnwrap(sleepDays.first)
        XCTAssertEqual(owned["date"] as? String, "2026-07-02")
        let sleep = try XCTUnwrap(owned["sleep"] as? [String: Any])
        XCTAssertEqual(sleep["totalDuration"] as? Double, 27 * 60 * 60)
        XCTAssertTrue(daily.allSatisfy { $0["schema_version"] as? Int == 11 })
        let range = try XCTUnwrap(json.first { $0["rollup_rules_version"] as? Int == 12 })
        XCTAssertEqual(range["schema_version"] as? Int, 11)
    }

    @MainActor
    func testMorningPartialCaptureCommitsSuccessfulMetricsAndFailureFactsAcrossFormats() async throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 15)))
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 42 : nil }
        store.errorsForCategorySamples[HKCategoryTypeIdentifier.sleepAnalysis.rawValue] = HealthKitFixtures.genericQueryError
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/PartialMorningActualPipeline")
        let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: [])
        settings.executionSleepCaptureContext = nil
        settings.exportTimeZoneOverride = zone
        settings.metricSelection.enabledMetrics = ["steps", "sleep_total"]
        settings.detailPolicy = .summary
        settings.includeDataDictionary = false
        let result = await ExportOrchestrator.exportDates([date],
            healthKitManager: manager, vaultManager: vault, settings: settings)
        XCTAssertEqual(result.successCount, 1, "\(result.failedDateDetails)")
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertTrue(result.isPartialSuccess)
        XCTAssertEqual(result.partialFailures.count, 1)
        XCTAssertEqual(result.partialFailures.first?.dataType, "sleep")
        XCTAssertEqual(fileSystem.files.count, 4)
        for content in fileSystem.files.values {
            XCTAssertTrue(content.contains("morning_ends"))
            XCTAssertTrue(content.contains(HealthKitFixtures.genericQueryError.localizedDescription))
        }
        let json = try XCTUnwrap(fileSystem.files.first { $0.key.hasSuffix(".json") }?.value)
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual((root["activity"] as? [String: Any])?["steps"] as? Int, 42)
        let failures = try XCTUnwrap((root["diagnostics"] as? [String: Any])?["partial_failures"] as? [[String: Any]])
        XCTAssertEqual(failures.count, 1)
        XCTAssertEqual(failures.first?["data_type"] as? String, "sleep")
        XCTAssertEqual(failures.first?["date_range_description"] as? String,
            "2026-03-15 00:00:00 - 2026-03-15 23:59:59")
        XCTAssertNil(root["healthkit_record_archive"])
    }

    @MainActor
    func testEmptyMorningOperationsKeepPinnedCaptureAndCompleteEveryDateWithoutFiles() async throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Kathmandu"))
        let expected = AppleSleepCaptureContext(timeZone: zone, sleepDayAttribution: .morningEnds)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let first = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 7, day: 1)))
        let dates = [first, try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: first))]
        for range in [false, true] {
            for background in [false, true] {
                let store = FakeHealthStore()
                store.querySumResult = { _, _ in
                    XCTAssertEqual(AppleSleepCaptureContext.pinned.wrappedValue, expected)
                    return nil
                }
                let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
                manager.setSleepDayAttribution(.morningEnds)
                let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/EmptyMorning-\(range)-\(background)")
                let settings = makeExportSettings(formats: Set(ExportFormat.allCases), rollupPeriods: range ? [.range] : [])
                settings.executionSleepCaptureContext = nil
                settings.exportTimeZoneOverride = zone
                settings.metricSelection.enabledMetrics = ["steps"]
                settings.detailPolicy = .summary
                settings.includeDataDictionary = false
                let progress: (Int, Int, String) -> Void = { processed, _, _ in
                    if processed == 1 {
                        manager.setSleepDayAttribution(.nightBegins)
                        settings.exportTimeZoneOverride = TimeZone(identifier: "Europe/Berlin")
                        settings.metricSelection.enabledMetrics = ["sleep_total"]
                    }
                }
                let result: ExportOrchestrator.ExportResult
                if background {
                    let context = AppleSleepCaptureContext(timeZone: zone, sleepDayAttribution: manager.sleepDayAttribution)
                    settings.executionSleepCaptureContext = context
                    var accepted = await ExportSettingsSnapshot.forNewAppleOperation(settings,
                        healthSubfolder: vault.healthSubfolder, calendarTimeZone: zone,
                        surface: .localVaultRangeWithoutSideEffects)
                    accepted.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
                    XCTAssertTrue(accepted.appleExportEnginePin?.hasExplicitWakeDateContracts == true)
                    let recovered = accepted.makeAdvancedExportSettings()
                    Self.retainedSettings.append(recovered)
                    manager.setSleepDayAttribution(.nightBegins)
                    result = await ExportOrchestrator.exportDatesBackground(dates, healthKitManager: manager,
                        vaultManager: vault, settings: recovered, frozenSettingsSnapshot: accepted,
                        operationSurface: .localVaultRangeWithoutSideEffects, onProgress: progress)
                } else {
                    result = await ExportOrchestrator.exportDates(dates, healthKitManager: manager,
                        vaultManager: vault, settings: settings, onProgress: progress)
                }
                XCTAssertEqual(result.successCount, 0)
                XCTAssertEqual(result.failedDateDetails.map(\.reason), [.noHealthData, .noHealthData])
                XCTAssertEqual(Set(result.completedDates ?? []), Set(dates))
                XCTAssertTrue(result.didCompleteAllRequestedDates)
                XCTAssertFalse(result.wasCancelled)
                XCTAssertEqual(result.totalFilesWritten, 0)
                XCTAssertTrue(fileSystem.files.isEmpty)
                XCTAssertEqual(store.queriedSumIdentifiers.filter { $0 == HKQuantityTypeIdentifier.stepCount.rawValue }.count, 2)
            }
        }
    }

    @MainActor
    func testFrozenMissingMorningRendererWritesNoFormatAndMissingRecoveryContextDoesNotRepin() async {
        let date = HealthKitFixtures.referenceDate
        let store = FakeHealthStore()
        HealthKitFixtures.populateAllCategories(store, date: date)
        let manager = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        manager.setSleepDayAttribution(.morningEnds)
        for format in ExportFormat.allCases {
            let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/SleepUnavailable-\(format.rawValue)")
            let settings = makeExportSettings(formats: [format], rollupPeriods: [])
            settings.executionSleepCaptureContext = AppleSleepCaptureContext(timeZone: settings.exportTimeZoneOverride!,
                sleepDayAttribution: .morningEnds)
            settings.executionSleepCaptureContextIsFrozen = true
            settings.executionAppleExportEngineAuthorityIsFrozen = true
            let result = await ExportOrchestrator.exportDates([date], healthKitManager: manager, vaultManager: vault, settings: settings)
            XCTAssertEqual(result.successCount, 0)
            XCTAssertTrue(fileSystem.files.isEmpty)
            XCTAssertEqual(result.failedDateDetails.first?.errorDetails, AppleSleepCaptureContext.AvailabilityError.incompatibleDurableAuthority.localizedDescription)
        }
        manager.setSleepDayAttribution(.nightBegins)
        let settings = makeExportSettings(formats: [.json], rollupPeriods: [])
        var legacy = ExportSettingsSnapshot.from(settings)
        legacy.sleepCaptureContext = nil
        let (vault, fileSystem) = makeVaultManager(vaultPath: "/tmp/SleepMissingRecoveryContext")
        let result = await ExportOrchestrator.exportDatesBackground([date], healthKitManager: manager,
            vaultManager: vault, settings: legacy.makeAdvancedExportSettings(), frozenSettingsSnapshot: legacy)
        XCTAssertEqual(result.successCount, 0)
        XCTAssertTrue(fileSystem.files.isEmpty)
        XCTAssertNil(legacy.sleepCaptureContext, "Do not mutate a saved operation to acquire a new policy")
        XCTAssertEqual(result.failedDateDetails.first?.errorDetails, AppleSleepCaptureContext.AvailabilityError.missingDurableAttribution.localizedDescription)
    }

    @MainActor
    func testCIProductionExportReadsSDKValuesAndWritesRealMarkdown() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("CIExport-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FakeHealthStore()
        store.querySumResult = { identifier, _ in identifier == .stepCount ? 1234 : nil }
        let health = HealthKitManager(store: store, userDefaults: makeIsolatedDefaults())
        let bookmarks = FakeBookmarkResolver()
        bookmarks.accessGranted = true
        let vault = VaultManager(defaults: FakeUserDefaults(), fileSystem: SystemFileSystem(),
                                 bookmarkResolver: bookmarks)
        vault.healthSubfolder = "Health"
        vault.setVaultFolder(root)
        Self.retainedManagers.append(vault)
        let settings = makeExportSettings(formats: [.markdown], rollupPeriods: [])
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps"]
        settings.includeGranularData = false
        let result = await ExportOrchestrator.exportDates(
            [HealthKitFixtures.referenceDate], healthKitManager: health,
            vaultManager: vault, settings: settings
        )
        XCTAssertEqual(result.successCount, 1)
        XCTAssertTrue(result.failedDateDetails.isEmpty)
        XCTAssertTrue(store.queriedSumIdentifiers.contains(HKQuantityTypeIdentifier.stepCount.rawValue))
        let file = root.appendingPathComponent("Health/2026-03-15.md")
        let content = try String(contentsOf: file, encoding: .utf8)
        XCTAssertTrue(content.contains("steps: 1234"))
        XCTAssertEqual(vault.lastExportPresentationTarget?.fileURL, file)
    }

    // MARK: - Helpers

    private func makeDate(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var comps = DateComponents()
        comps.year = year
        comps.month = month
        comps.day = day
        return Calendar.current.date(from: comps)!
    }

    @MainActor
    private func makeVaultManager(
        vaultPath: String = "/tmp/PartialFailureVault",
        planner: (any AppleLooseDailyExportPlanning)? = nil,
        providerStagingDirectory: URL? = nil
    ) -> (VaultManager, FakeFileSystem) {
        let defaults = FakeUserDefaults()
        defaults.storage["obsidianVaultBookmark"] = Data("bookmark".utf8)
        defaults.storage["obsidianVaultPath"] = vaultPath
        defaults.storage["obsidianVaultName"] = URL(fileURLWithPath: vaultPath).lastPathComponent

        let fileSystem = FakeFileSystem()
        let bookmarkResolver = FakeBookmarkResolver()
        bookmarkResolver.resolvedURL = URL(fileURLWithPath: vaultPath)

        let manager = VaultManager(
            defaults: defaults,
            fileSystem: fileSystem,
            bookmarkResolver: bookmarkResolver,
            identityProbe: FakeVaultFolderIdentityProbe(),
            appleLooseDailyPlanner: planner,
            providerSidecarStagingDirectory: providerStagingDirectory
        )
        manager.healthSubfolder = "Health"
        Self.retainedManagers.append(manager)

        return (manager, fileSystem)
    }

    @MainActor
    private func makeExportSettings(
        formats: Set<ExportFormat>,
        rollupPeriods: Set<HealthRollupPeriod> = [.weekly, .monthly, .yearly]
    ) -> AdvancedExportSettings {
        let settings = AdvancedExportSettings(userDefaults: makeIsolatedDefaults())
        settings.exportFormats = formats
        settings.generateRangeSummary = !rollupPeriods.isEmpty
        settings.exportTimeZoneOverride = TimeZone(identifier: "UTC")!
        // These existing controls model freshly frozen night-begins operations.
        settings.executionSleepCaptureContext = AppleSleepCaptureContext(timeZone: settings.exportTimeZoneOverride!, sleepDayAttribution: .nightBegins)
        Self.retainedSettings.append(settings)
        return settings
    }

    private func makeIsolatedDefaults() -> UserDefaults {
        let suiteName = "ExportOrchestratorTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        return defaults
    }
}

@MainActor
private final class MorningProviderRangeProbe: ExternalIntegrationDailyRecordProviding {
    var strain = 10.0
    var invalidDate = false
    var connectedProviderCount: Int { 1 }
    var bindCount = 0
    var liveFetchCount = 0
    var accepted: Bound?
    func forCaptureOperation() -> any ExternalIntegrationDailyRecordProviding {
        bindCount += 1
        let result = Bound(strain: strain, invalidDate: invalidDate)
        accepted = result
        return result
    }
    func fetchDailyRecords(for date: Date) async -> [ExternalDailyRecord] {
        liveFetchCount += 1
        XCTFail("Live source must not enter an accepted Morning export")
        return []
    }
    func fetchDailyRecords(for date: Date, providerIDs: Set<String>) async -> [ExternalDailyRecord] {
        await fetchDailyRecords(for: date)
    }
    @MainActor
    final class Bound: ExternalIntegrationDailyRecordProviding {
        let strain: Double
        let invalidDate: Bool
        let captureAuthority: ExternalProviderCaptureAuthority? = .init(connections: ["whoop": UUID()])
        var calendars: [String] = []
        var completionSignals: [Bool] = []
        func endExportAction(succeeded: Bool) { completionSignals.append(succeeded) }
        var connectedProviderCount: Int { 1 }
        init(strain: Double, invalidDate: Bool) { self.strain = strain; self.invalidDate = invalidDate }
        func fetchDailyRecords(for date: Date) async -> [ExternalDailyRecord] {
            await fetchDailyRecords(for: date, calendar: .current)
        }
        func fetchDailyRecords(for date: Date, providerIDs: Set<String>) async -> [ExternalDailyRecord] {
            await fetchDailyRecords(for: date)
        }
        func fetchDailyRecords(for date: Date, calendar: Calendar) async -> [ExternalDailyRecord] {
            calendars.append(calendar.timeZone.identifier)
            let owner = HealthKitDailyOwnershipMetadata.ownerDate(for: date, calendarTimeZoneIdentifier: calendar.timeZone.identifier)
            return [ExternalDailyRecord(provider: .whoop, date: invalidDate ? "2026-13-99" : owner, fetchedAt: date,
                payloads: [ExternalProviderPayload(name: "cycles", endpoint: "https://redacted.invalid/cycles", statusCode: 200,
                    fetchedAt: date, data: .object(["records": .array([.object([
                        "id": .number(1), "start": .string(owner + "T00:00:00Z"),
                        "score": .object(["strain": .number(strain)])
                    ])])]))])]
        }
    }
}

@MainActor
private final class BoundProviderAdapterProbe: ExternalIntegrationDailyRecordProviding {
    var connectedCount = 1
    var connectedProviderCount: Int { connectedCount }
    var bindCount = 0
    var fetchCount = 0
    let bound = Bound()
    func forCaptureOperation() -> any ExternalIntegrationDailyRecordProviding {
        bindCount += 1
        return bound
    }
    func fetchDailyRecords(for date: Date) async -> [ExternalDailyRecord] {
        fetchCount += 1
        XCTFail("Live provider selection was queried after binding")
        return []
    }
    func fetchDailyRecords(for date: Date, providerIDs: Set<String>) async -> [ExternalDailyRecord] {
        await fetchDailyRecords(for: date)
    }
    @MainActor
    final class Bound: ExternalIntegrationDailyRecordProviding {
        var connectedProviderCount: Int { 1 }
        var fetchCount = 0
        var beginCount = 0
        var endCount = 0
        func beginExportAction() { beginCount += 1 }
        func endExportAction(succeeded: Bool) { endCount += 1 }
        func fetchDailyRecords(for date: Date) async -> [ExternalDailyRecord] {
            fetchCount += 1
            return []
        }
        func fetchDailyRecords(for date: Date, providerIDs: Set<String>) async -> [ExternalDailyRecord] {
            await fetchDailyRecords(for: date)
        }
    }
}

@MainActor
private final class SuppressedMorningProviderProbe: ExternalIntegrationDailyRecordProviding {
    var connectedCount: Int
    init(connectedCount: Int = 1) { self.connectedCount = connectedCount }
    private(set) var connectedProviderCountReads = 0
    var connectedProviderCount: Int {
        connectedProviderCountReads += 1
        return connectedCount
    }
    private(set) var fetchCount = 0
    func fetchDailyRecords(for date: Date) async -> [ExternalDailyRecord] {
        fetchCount += 1
        XCTFail("This operation did not accept provider sidecar capture")
        return []
    }
    func fetchDailyRecords(for date: Date, providerIDs: Set<String>) async -> [ExternalDailyRecord] {
        await fetchDailyRecords(for: date)
    }
}

@MainActor
private final class RecordingBackgroundAppleExportPlanner: AppleLooseDailyExportPlanning {
    struct Call {
        let snapshot: ExportSettingsSnapshot
        let surface: AppleExportOperationSurface
    }

    private(set) var calls: [Call] = []

    func plan(
        healthData: HealthData,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) async throws -> AppleLooseDailyPlanResolution {
        calls.append(Call(snapshot: settingsSnapshot, surface: surface))
        return .legacy
    }
}

@MainActor
private final class DetailedPinnedDayProbe {
    var captures = 0
    var commits = 0
    var stageCounts: [Int] = []
    var pins: [AppleExportEnginePin] = []
    var rangeBatchSizes: [Int] = []
    var rangeStageCounts: [[Int]] = []
    var rangeProviderCounts: [[Int]] = []
    var rangeArchiveCounts: [[Int]] = []
    var failOnRangeCall: Int?
    var changeRangeIdentity = false
    var firstArtifactURL: URL?
    nonisolated deinit {}
}

@MainActor
private final class DetailedPinnedDayPlanner: AppleLooseDailyRangeExportPlanning {
    let probe: DetailedPinnedDayProbe
    let delegate = AppleLooseDailyExportPlanner()
    init(probe: DetailedPinnedDayProbe) { self.probe = probe }
    nonisolated deinit {}

    func plan(healthData: HealthData, settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface) async throws -> AppleLooseDailyPlanResolution {
        probe.stageCounts.append(healthData.sleep.stages.count)
        if let pin = settingsSnapshot.appleExportEnginePin { probe.pins.append(pin) }
        return try await delegate.plan(healthData: healthData, settingsSnapshot: settingsSnapshot, surface: surface)
    }

    func planRange(healthData: [HealthData], settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface) async throws -> AppleLooseDailyPlanResolution {
        probe.rangeBatchSizes.append(healthData.count)
        return try await delegate.planRange(healthData: healthData, settingsSnapshot: settingsSnapshot, surface: surface)
    }

    func planRange(healthData: [HealthData], dailyOutputOwnerDates: Set<String>, requestedRange: HealthRollupRangeRequest?,
        settingsSnapshot: ExportSettingsSnapshot, surface: AppleExportOperationSurface,
        operationIdentity: AppleExportOperationIdentity?) async throws -> AppleLooseDailyPlanResolution {
        probe.rangeBatchSizes.append(healthData.count)
        probe.rangeStageCounts.append(healthData.map { $0.sleep.stages.count })
        probe.rangeProviderCounts.append(healthData.map { $0.providers?.whoop?.cycles.count ?? 0 })
        probe.rangeArchiveCounts.append(healthData.map { $0.healthKitRecordArchive == nil ? 0 : 1 })
        if let pin = settingsSnapshot.appleExportEnginePin { probe.pins.append(pin) }
        if probe.failOnRangeCall == probe.rangeBatchSizes.count { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        var identity = operationIdentity
        if probe.changeRangeIdentity, probe.rangeBatchSizes.count == 2, let original = identity {
            identity = AppleExportOperationIdentity(requestID: original.requestID + "-other", sessionID: original.sessionID,
                capturedAt: original.capturedAt, calendarTimeZoneIdentifier: original.calendarTimeZoneIdentifier)
        }
        let resolution = try await delegate.planRange(healthData: healthData, dailyOutputOwnerDates: dailyOutputOwnerDates,
            requestedRange: requestedRange, settingsSnapshot: settingsSnapshot, surface: surface, operationIdentity: identity)
        if probe.firstArtifactURL == nil, case .planned(let operation) = resolution {
            for planned in operation.artifacts where planned.format == .json {
                if case .file(let file) = planned.artifact.content { probe.firstArtifactURL = file.url; break }
            }
        }
        return resolution
    }
}
