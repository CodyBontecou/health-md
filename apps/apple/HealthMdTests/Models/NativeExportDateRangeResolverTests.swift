import HealthKit
import XCTest
@testable import HealthMd

@MainActor
final class NativeExportDateRangeResolverTests: XCTestCase {
    private typealias Resolver = NativeExportDateRangeResolver
    private let referenceDate = Date(timeIntervalSince1970: 1_800_000_000)
    private let earliestDate = Date(timeIntervalSince1970: 1_500_000_000)
    private let timeZone = TimeZone(secondsFromGMT: 0)!

    func testAllTimeUsesOnlySelectedMetricsAndNormalizesInExportTimeZone() async throws {
        let store = FakeHealthStore()
        let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
        let heartType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .heartRate))
        store.earliestSampleDates[stepType.identifier] = earliestDate
        store.earliestSampleDates[heartType.identifier] = .distantPast
        store.historyOutcome = .boundaries([heartType.identifier: referenceDate])
        store.errorsForEarliestSampleDates[heartType.identifier] = HealthKitFixtures.genericQueryError
        let request = makeRequest(timeZone: TimeZone(secondsFromGMT: -8 * 3_600)!)

        let range = try await resolve(request, store: store)

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = request.timeZone
        XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate))
        XCTAssertEqual(range.endDate, calendar.startOfDay(for: referenceDate))
        XCTAssertEqual(store.queriedEarliestSampleTypeIdentifiers, [stepType.identifier])
        XCTAssertTrue(store.historyRequestedIdentifiers.isEmpty, "Range discovery does not own a boundary assessment")
    }

    func testLimitedUnknownAndUnavailableHistoryPreserveReadableRange() async throws {
        for outcome in [HealthHistoryQueryOutcome.boundaries([:]), .failure, .unavailable,
                        .boundaries([HKQuantityTypeIdentifier.stepCount.rawValue: referenceDate])] {
            let store = FakeHealthStore()
            let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
            store.earliestSampleDates[stepType.identifier] = earliestDate
            store.historyOutcome = outcome

            let range = try await resolve(makeRequest(), store: store)
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate))
            XCTAssertEqual(range.endDate, calendar.startOfDay(for: referenceDate))
        }
    }

    func testPartialEarliestDiscoveryCannotExportTheSuccessfulSiblingRange() async throws {
        let store = FakeHealthStore()
        let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
        let heartType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .heartRate))
        store.earliestSampleDates[stepType.identifier] = earliestDate
        store.errorsForEarliestSampleDates[heartType.identifier] = HealthKitFixtures.genericQueryError

        do {
            _ = try await resolve(makeRequest(metricIDs: ["steps", "heart_rate_avg"]), store: store)
            XCTFail("A best-effort earliest date must not qualify All Time")
        } catch {
            XCTAssertEqual(error as? Resolver.ResolutionError,
                           .incompleteDiscovery(failedMetricNames: ["Average Heart Rate"]))
            XCTAssertTrue(error.localizedDescription.contains("Average Heart Rate"),
                          "The error names the metric whose discovery failed")
        }
    }

    // Issue #548: on a real iPhone, types the app never requested or may not
    // read fail with HealthKit authorization errors. They have no queryable
    // history and must not block All Time for the readable metrics.
    func testUnauthorizedOrUnavailableTypesDoNotBlockAllTime() async throws {
        let codes: [HKError.Code] = [.errorAuthorizationNotDetermined, .errorAuthorizationDenied,
                                     .errorRequiredAuthorizationDenied, .errorHealthDataUnavailable,
                                     .errorHealthDataRestricted, .errorNoData]
        for code in codes {
            let store = FakeHealthStore()
            let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
            let heartType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .heartRate))
            store.earliestSampleDates[stepType.identifier] = earliestDate
            store.errorsForEarliestSampleDates[heartType.identifier] = NSError(
                domain: HKError.errorDomain, code: code.rawValue)

            let range = try await resolve(makeRequest(metricIDs: ["steps", "heart_rate_avg"]), store: store)

            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate), "code \(code.rawValue)")
            XCTAssertEqual(range.endDate, calendar.startOfDay(for: referenceDate), "code \(code.rawValue)")
        }
    }

    // Issue #548 reporter: new iPhone, fresh 4.0 install. Onboarding asks Apple Health
    // only for the chosen packs, so every other type the selection plan queries (types
    // outside the packs, correlations HealthKit won't authorize directly) reports
    // errorAuthorizationNotDetermined. All Time must still resolve from the readable ones,
    // for the packs alone and for the full default metric selection.
    func testFreshInstallWithOnlyOnboardingPacksAuthorizedResolvesAllTime() async throws {
        let packMetricIDs = OnboardingMetricPack.metricIDs(for: OnboardingMetricPack.defaultSelection)
        let authorized = Set(HealthKitRecordCatalog.authorizationDescriptors(enabledMetricIDs: packMetricIDs)
            .compactMap { HealthKitRecordCatalog.resolveObjectType($0)?.identifier })
        let defaultMetricIDs = Set(HealthMetrics.all.filter(\.isEnabledByDefault).map(\.id))
        for metricIDs in [packMetricIDs, defaultMetricIDs] {
            let store = FakeHealthStore()
            store.earliestSampleDateQuery = { [earliestDate] type in
                guard authorized.contains(type.identifier) else {
                    throw NSError(domain: HKError.errorDomain,
                                  code: HKError.Code.errorAuthorizationNotDetermined.rawValue)
                }
                return type.identifier == HKQuantityTypeIdentifier.stepCount.rawValue ? earliestDate : nil
            }

            let range = try await resolve(makeRequest(metricIDs: metricIDs), store: store)

            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate), "\(metricIDs.count) metrics")
            XCTAssertEqual(range.endDate, calendar.startOfDay(for: referenceDate), "\(metricIDs.count) metrics")
        }
    }

    // Issue #548 reporter runs iOS in pt-PT. The admitted range depends only on the
    // export time zone (Gregorian day boundaries), never on the locale or the
    // device calendar's regional settings.
    func testAllTimeRangeDoesNotDependOnLocaleOrRegionalCalendar() throws {
        let lisbon = TimeZone(identifier: "Europe/Lisbon")!
        var reference = Calendar(identifier: .gregorian)
        reference.timeZone = lisbon
        let expected = try Resolver.allTimeRange(from: makeDiscovery(), referenceDate: referenceDate,
                                                 calendar: reference)
        for (localeID, firstWeekday) in [("pt_PT", 2), ("en_US", 1), ("ar_SA", 7)] {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = lisbon
            calendar.locale = Locale(identifier: localeID)
            calendar.firstWeekday = firstWeekday
            XCTAssertEqual(try Resolver.allTimeRange(from: makeDiscovery(), referenceDate: referenceDate,
                                                     calendar: calendar), expected, localeID)
        }
    }

    func testOnlyUnauthorizedTypesReportNoReadableData() async {
        let store = FakeHealthStore()
        store.errorsForEarliestSampleDates[HKQuantityTypeIdentifier.stepCount.rawValue] = NSError(
            domain: HKError.errorDomain, code: HKError.Code.errorAuthorizationNotDetermined.rawValue)
        do {
            _ = try await resolve(makeRequest(), store: store)
            XCTFail("An unauthorized type alone has no All Time range")
        } catch {
            XCTAssertEqual(error as? Resolver.ResolutionError, .noHealthData)
        }
    }

    func testRealHealthKitFailureStillBlocksAllTime() async throws {
        // A locked database could hide older data: retrying may change the answer.
        let store = FakeHealthStore()
        let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
        store.earliestSampleDates[stepType.identifier] = earliestDate
        store.errorsForEarliestSampleDates[HKQuantityTypeIdentifier.heartRate.rawValue] = NSError(
            domain: HKError.errorDomain, code: HKError.Code.errorDatabaseInaccessible.rawValue)
        do {
            _ = try await resolve(makeRequest(metricIDs: ["steps", "heart_rate_avg"]), store: store)
            XCTFail("A failed query must not qualify All Time")
        } catch {
            XCTAssertEqual(error as? Resolver.ResolutionError,
                           .incompleteDiscovery(failedMetricNames: ["Average Heart Rate"]))
        }
    }

    func testMetricWithoutQueryableHistoryDoesNotBlockTheOtherMetricsRange() async throws {
        // Clinical records, attachments and types this build or OS lacks have
        // no earliest-date query. They export for the range the rest establish.
        let store = FakeHealthStore()
        let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
        store.earliestSampleDates[stepType.identifier] = earliestDate

        let range = try await resolve(makeRequest(metricIDs: ["steps", "future_metric"]), store: store)

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate))
        XCTAssertEqual(range.endDate, calendar.startOfDay(for: referenceDate))
    }

    func testOnlyMetricsWithoutQueryableHistoryReportNoReadableData() async {
        do {
            _ = try await resolve(makeRequest(metricIDs: ["future_metric"]), store: FakeHealthStore())
            XCTFail("No queryable history is not a resolved All Time range")
        } catch {
            XCTAssertEqual(error as? Resolver.ResolutionError, .noHealthData)
        }
    }

    func testAppSurfacesBuildEqualRequestsWhateverDatesAllTimeStored() {
        let zone = "America/Los_Angeles"
        let fresh = Resolver.Request(preset: .allTime, startDate: referenceDate, endDate: referenceDate,
                                     enabledMetricIDs: ["steps"], timeZoneIdentifier: zone)
        let restored = Resolver.Request(preset: .allTime, startDate: earliestDate, endDate: referenceDate,
                                        enabledMetricIDs: ["steps"], timeZoneIdentifier: zone)
        XCTAssertEqual(fresh, restored, "All Time discovery doesn't depend on stored dates")
        XCTAssertEqual(fresh.timeZone, TimeZone(identifier: zone))
        let custom = Resolver.Request(preset: .custom, startDate: earliestDate, endDate: referenceDate,
                                      enabledMetricIDs: ["steps"], timeZoneIdentifier: zone)
        XCTAssertEqual(custom.selection.startDate, earliestDate, "Explicit ranges keep their dates")
    }

    func testEmptyReadableStoreDoesNotFallBackToTodayAsAllTime() async {
        do {
            _ = try await resolve(makeRequest(), store: FakeHealthStore())
            XCTFail("No readable history is not a resolved All Time range")
        } catch {
            XCTAssertEqual(error as? Resolver.ResolutionError, .noHealthData)
        }
    }

    func testIncompleteAndFutureDatedDiscoveriesRejectAllTime() {
        let unnamed = Resolver.ResolutionError.incompleteDiscovery(failedMetricNames: [])
        assertRejected(makeDiscovery(failedTypeIdentifiers: ["synthetic.type"]), as: unnamed)
        assertRejected(makeDiscovery(failedTypeIdentifiers: ["synthetic.type"], unresolvedMetricIDs: ["future_metric"]),
                       as: unnamed)
        assertRejected(makeDiscovery(failedTypeIdentifiers: ["synthetic.type"], failedMetricIDs: ["steps"]),
                       as: .incompleteDiscovery(failedMetricNames: ["Steps"]))
        assertRejected(makeDiscovery(earliestDate: referenceDate.addingTimeInterval(86_400)), as: unnamed)
    }

    func testUnavailableTypesAloneDoNotRejectAllTime() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let range = try Resolver.allTimeRange(
            from: makeDiscovery(unavailableTypeIdentifiers: [HKQuantityTypeIdentifier.heartRate.rawValue]),
            referenceDate: referenceDate, calendar: calendar)
        XCTAssertEqual(range.startDate, calendar.startOfDay(for: earliestDate))
    }

    func testExplicitRangesRemainUnchangedWithoutHistoryOrDiscoveryChecks() async throws {
        for preset in [ExportDateRangePreset.today, .yesterday, .custom] {
            let store = FakeHealthStore()
            store.historyOutcome = .unavailable
            let request = makeRequest(preset: preset)

            let range = try await resolve(request, store: store)

            XCTAssertEqual(range, ExportDateRange(
                startDate: request.selection.startDate,
                endDate: request.selection.endDate
            ))
            XCTAssertTrue(store.queriedEarliestSampleTypeIdentifiers.isEmpty)
            XCTAssertTrue(store.historyRequestedIdentifiers.isEmpty)
        }
    }

    func testMetricPresetDateAndTimeZoneChangesWhileDiscoveringRejectStaleResult() async throws {
        let original = makeRequest()
        let changedRequests = [
            makeRequest(metricIDs: ["heart_rate_avg"]),
            makeRequest(preset: .custom),
            Resolver.Request(
                selection: ExportDateRangeSelection(
                    preset: .allTime,
                    startDate: earliestDate,
                    endDate: referenceDate
                ),
                enabledMetricIDs: original.enabledMetricIDs,
                timeZone: timeZone
            ),
            makeRequest(timeZone: TimeZone(secondsFromGMT: 3_600)!)
        ]
        for changed in changedRequests {
            var current = original
            let store = FakeHealthStore()
            store.earliestSampleDateQuery = { _ in
                await Task.yield()
                current = changed
                return self.earliestDate
            }
            let manager = makeManager(store)

            do {
                _ = try await Resolver.resolve(
                    original,
                    using: manager,
                    currentRequest: { current },
                    referenceDate: referenceDate
                )
                XCTFail("A result for a changed request must not authorize an export")
            } catch {
                XCTAssertEqual(error as? Resolver.ResolutionError, .selectionChanged)
            }
        }
    }

    func testEveryAdmissionRediscoversReadableCoverageEvenForSavedAllTimeDates() async throws {
        let store = FakeHealthStore()
        let stepType = try XCTUnwrap(HKObjectType.quantityType(forIdentifier: .stepCount))
        store.earliestSampleDates[stepType.identifier] = earliestDate
        let manager = makeManager(store)
        let request = makeRequest()
        let range = try await Resolver.resolve(request, using: manager, currentRequest: { request },
                                               referenceDate: referenceDate)
        let restored = Resolver.Request(
            selection: ExportDateRangeSelection(preset: .allTime, startDate: range.startDate, endDate: range.endDate),
            enabledMetricIDs: request.enabledMetricIDs,
            timeZone: request.timeZone
        )
        store.historyOutcome = .boundaries([stepType.identifier: referenceDate])
        store.earliestSampleDates[stepType.identifier] = referenceDate
        let refreshed = try await Resolver.resolve(restored, using: manager, currentRequest: { restored },
                                                   referenceDate: referenceDate)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        XCTAssertEqual(refreshed.startDate, calendar.startOfDay(for: referenceDate))
        XCTAssertNotEqual(refreshed.startDate, range.startDate)
        XCTAssertEqual(store.queriedEarliestSampleTypeIdentifiers.count, 2)
    }

    func testCancellationDuringDiscoveryCannotAdmitAnExport() async {
        let store = FakeHealthStore()
        store.earliestSampleDateQuery = { _ in
            withUnsafeCurrentTask { $0?.cancel() }
            return self.earliestDate
        }
        let manager = makeManager(store)
        let request = makeRequest()
        let task = Task {
            try await Resolver.resolve(request, using: manager, currentRequest: { request },
                                       referenceDate: referenceDate)
        }

        do {
            _ = try await task.value
            XCTFail("A cancelled resolution must not authorize an export")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
    }

    /// The Export now sheet shows these messages inline, so each one must come
    /// from the catalog and have a compiled translation in every shipped locale.
    func testResolutionErrorMessagesAreLocalizedInEveryLocale() throws {
        let appleRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: appleRoot.appendingPathComponent(
            "HealthMd/Shared/Models/NativeExportDateRangeResolver.swift"), encoding: .utf8)
        let errors: [Resolver.ResolutionError] = [.incompleteDiscovery(failedMetricNames: []), .noHealthData, .selectionChanged]
        for language in ["da", "de", "es", "fi", "fr", "it", "ja", "ko", "nb", "nl", "pl", "pt-BR", "sv", "zh-Hans"] {
            let path = [Bundle.main, Bundle(for: Self.self)]
                .compactMap { $0.path(forResource: language, ofType: "lproj") }.first
            let bundle = try XCTUnwrap(path.flatMap(Bundle.init(path:)), "Missing compiled locale: \(language)")
            for error in errors {
                let key = try XCTUnwrap(error.errorDescription)
                XCTAssertTrue(source.contains("return String(localized: \"\(key)\")"), "\(error) is not localized")
                let translated = bundle.localizedString(forKey: key, value: "__MISSING__", table: nil)
                XCTAssertNotEqual(translated, "__MISSING__", "\(language): \(error)")
                XCTAssertNotEqual(translated, key, "\(language): \(error)")
            }
        }
    }

    private func makeRequest(
        preset: ExportDateRangePreset = .allTime,
        metricIDs: Set<String> = ["steps"],
        timeZone: TimeZone? = nil
    ) -> Resolver.Request {
        Resolver.Request(
            selection: ExportDateRangeSelection(preset: preset, startDate: referenceDate, endDate: referenceDate),
            enabledMetricIDs: metricIDs,
            timeZone: timeZone ?? self.timeZone
        )
    }

    private func makeManager(_ store: FakeHealthStore) -> HealthKitManager {
        let suite = "NativeExportDateRangeResolverTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return HealthKitManager(store: store, userDefaults: defaults)
    }

    private func resolve(_ request: Resolver.Request, store: FakeHealthStore) async throws -> ExportDateRange {
        try await Resolver.resolve(request, using: makeManager(store), currentRequest: { request },
                                   referenceDate: referenceDate)
    }

    private func makeDiscovery(
        earliestDate: Date? = nil,
        failedTypeIdentifiers: [String] = [],
        unresolvedMetricIDs: [String] = [],
        failedMetricIDs: [String] = [],
        unavailableTypeIdentifiers: [String] = []
    ) -> HealthKitEarliestDataDiscovery {
        HealthKitEarliestDataDiscovery(
            earliestDate: earliestDate ?? self.earliestDate,
            queriedTypeIdentifiers: ["synthetic.type"],
            snapshotOnlyTypeIdentifiers: [],
            failedTypeIdentifiers: failedTypeIdentifiers,
            unresolvedMetricIDs: unresolvedMetricIDs,
            failedMetricIDs: failedMetricIDs,
            unavailableTypeIdentifiers: unavailableTypeIdentifiers
        )
    }

    private func assertRejected(_ discovery: HealthKitEarliestDataDiscovery,
                                as expected: Resolver.ResolutionError,
                                file: StaticString = #filePath, line: UInt = #line) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        XCTAssertThrowsError(try Resolver.allTimeRange(from: discovery, referenceDate: referenceDate,
                                                      calendar: calendar), file: file, line: line) { error in
            XCTAssertEqual(error as? Resolver.ResolutionError, expected, file: file, line: line)
        }
    }
}
