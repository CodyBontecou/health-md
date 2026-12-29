//
//  SleepSessionSamplesTests.swift
//  HealthMdTests
//
//  #1077: raw overnight physiology belongs to the day that owns the sleep session.
//

import XCTest
import HealthKit
@testable import HealthMd

final class SleepSessionSamplesTests: XCTestCase {
    private func utcCalendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    @MainActor
    private func manager(_ store: FakeHealthStore) -> HealthKitManager {
        let suite = "SleepSessionSamplesTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        return HealthKitManager(store: store, userDefaults: defaults)
    }

    private func sample(_ value: Double, _ date: Date) -> QuantitySampleValue {
        QuantitySampleValue(value: value, startDate: date, endDate: date)
    }

    private func seed(_ store: FakeHealthStore, around times: [Date]) {
        store.quantitySampleResults[HKQuantityTypeIdentifier.heartRate.rawValue] = times.map { sample(50, $0) }
        store.quantitySampleResults[HKQuantityTypeIdentifier.heartRateVariabilitySDNN.rawValue] = times.map { sample(40, $0) }
        store.quantitySampleResults[HKQuantityTypeIdentifier.respiratoryRate.rawValue] = times.map { sample(14, $0) }
        store.quantitySampleResults[HKQuantityTypeIdentifier.oxygenSaturation.rawValue] = times.map { sample(0.96, $0) }
    }

    @MainActor
    func testSessionCrossingMidnightKeepsPostMidnightSamplesIncludingWakeTime() async throws {
        let calendar = utcCalendar()
        let day = calendar.date(from: DateComponents(year: 2026, month: 3, day: 14))!
        let start = day.addingTimeInterval(22 * 3600)
        let end = day.addingTimeInterval(30 * 3600)
        let times = [start.addingTimeInterval(-60), start, day.addingTimeInterval(24 * 3600 + 120), end, end.addingTimeInterval(60)]
        let store = FakeHealthStore()
        seed(store, around: times)
        let result = try await manager(store).fetchSleepSessionSamples(
            start: start, end: end, heartRate: true, hrv: true, respiratoryRate: true, bloodOxygen: true)
        let session = try XCTUnwrap(result)
        XCTAssertEqual(session.heartRateSamples.map(\.timestamp), [start, times[2], end])
        XCTAssertEqual(session.hrvSamples.count, 3)
        XCTAssertEqual(session.respiratoryRateSamples.count, 3)
        XCTAssertEqual(session.bloodOxygenSamples.count, 3)
    }

    @MainActor
    func testSessionStartingAfterMidnightIsCaptured() async throws {
        let calendar = utcCalendar()
        let day = calendar.date(from: DateComponents(year: 2026, month: 3, day: 15))!
        let start = day.addingTimeInterval(1 * 3600)
        let end = day.addingTimeInterval(8 * 3600)
        let store = FakeHealthStore()
        seed(store, around: [day.addingTimeInterval(-3600), day.addingTimeInterval(3 * 3600), day.addingTimeInterval(9 * 3600)])
        let session = try await manager(store).fetchSleepSessionSamples(
            start: start, end: end, heartRate: true, hrv: false, respiratoryRate: false, bloodOxygen: false)
        XCTAssertEqual(session?.heartRateSamples.map(\.timestamp), [day.addingTimeInterval(3 * 3600)])
        XCTAssertEqual(session?.hrvSamples.count, 0, "unselected series stay out")
    }

    @MainActor
    func testNoSleepDataMeansNoSessionSamples() async throws {
        let store = FakeHealthStore()
        HealthKitFixtures.populateFullHeart(store)
        HealthKitFixtures.populateGranularSamples(store)
        let data = try await manager(store).fetchHealthData(
            for: HealthKitFixtures.referenceDate, detailPolicy: .detailedTimeSeries)
        XCTAssertNil(data.sleep.sessionSamples)
        XCTAssertFalse(data.heart.heartRateSamples.isEmpty)
    }

    @MainActor
    func testFetchHealthDataAddsSessionSamplesWithoutChangingCalendarDayArrays() async throws {
        let store = FakeHealthStore()
        HealthKitFixtures.populateFullSleep(store)
        let calendar = Calendar.current
        let date = HealthKitFixtures.referenceDate
        let nextDay = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: date))!
        let before = calendar.date(bySettingHour: 23, minute: 0, second: 0, of: date)!
        let after = calendar.date(bySettingHour: 5, minute: 0, second: 0, of: nextDay)!
        store.quantitySampleResults[HKQuantityTypeIdentifier.heartRate.rawValue] = [sample(52, before), sample(48, after)]
        let data = try await manager(store).fetchHealthData(for: date, detailPolicy: .detailedTimeSeries)
        XCTAssertEqual(data.heart.heartRateSamples.map(\.value), [52], "calendar-day samples unchanged")
        XCTAssertEqual(data.sleep.sessionSamples?.heartRateSamples.map(\.value), [52, 48])
        let summary = try await manager(store).fetchHealthData(for: date, detailPolicy: .summary)
        XCTAssertNil(summary.sleep.sessionSamples)
    }

    @MainActor
    func testExportingAgainAfterMoreDataSyncsFillsInTheMissingSamples() async throws {
        let store = FakeHealthStore()
        HealthKitFixtures.populateFullSleep(store)
        let calendar = Calendar.current
        let date = HealthKitFixtures.referenceDate
        let nextDay = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: date))!
        let midnightSide = calendar.date(bySettingHour: 1, minute: 0, second: 0, of: nextDay)!
        let wake = calendar.date(bySettingHour: 6, minute: 0, second: 0, of: nextDay)!
        let sut = manager(store)
        store.quantitySampleResults[HKQuantityTypeIdentifier.heartRate.rawValue] = [sample(51, midnightSide)]
        let first = try await sut.fetchHealthData(for: date, detailPolicy: .detailedTimeSeries)
        XCTAssertEqual(first.sleep.sessionSamples?.heartRateSamples.map(\.value), [51])

        store.quantitySampleResults[HKQuantityTypeIdentifier.heartRate.rawValue]?.append(sample(63, wake))
        let second = try await sut.fetchHealthData(for: date, detailPolicy: .detailedTimeSeries)
        XCTAssertEqual(second.sleep.sessionSamples?.heartRateSamples.map(\.value), [51, 63])
        XCTAssertEqual(second.sleep.sessionSamples?.heartRateSamples.last?.timestamp, second.sleep.sessionEnd,
                       "the reading at wake time is included")
    }

    @MainActor
    func testDaylightSavingSessionUsesRealInstants() async throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        // 2026-03-08 02:00 local does not exist; the 23:00 -> 07:00 night is seven hours long.
        let start = calendar.date(from: DateComponents(year: 2026, month: 3, day: 7, hour: 23))!
        let end = calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 7))!
        XCTAssertEqual(end.timeIntervalSince(start), 7 * 3600)
        let gap = start.addingTimeInterval(3.5 * 3600)
        let store = FakeHealthStore()
        seed(store, around: [start, gap, end])
        let session = try await manager(store).fetchSleepSessionSamples(
            start: start, end: end, heartRate: true, hrv: false, respiratoryRate: false, bloodOxygen: false)
        XCTAssertEqual(session?.heartRateSamples.map(\.timestamp), [start, gap, end])

        var data = HealthData(date: calendar.date(from: DateComponents(year: 2026, month: 3, day: 7))!)
        data.sleep = SleepData(totalDuration: 7 * 3600, sessionStart: start, sessionEnd: end, sessionSamples: session)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(data.toJSON(customization: FormatCustomization()).utf8)) as? [String: Any])
        let sleep = try XCTUnwrap(json["sleep"] as? [String: Any])
        let samples = try XCTUnwrap((sleep["sessionSamples"] as? [String: Any])?["heartRateSamples"] as? [[String: Any]])
        XCTAssertEqual(samples.last?["timestamp"] as? String, "2026-03-08T11:00:00Z")
        XCTAssertEqual(samples.first?["timestamp"] as? String, "2026-03-08T04:00:00Z")
        XCTAssertNil((json["heart"] as? [String: Any])?["heartRateSamples"])
    }

    func testCSVAndMarkdownLabelOvernightRowsAndFilteringDropsDisabledMetrics() throws {
        let start = Date(timeIntervalSince1970: 1_773_000_000)
        let session = SleepSessionSamples(
            heartRateSamples: [TimeSample(timestamp: start, value: 51)],
            hrvSamples: [TimeSample(timestamp: start, value: 44)])
        var data = HealthData(date: start)
        data.sleep = SleepData(totalDuration: 3600, sessionStart: start, sessionEnd: start.addingTimeInterval(3600), sessionSamples: session)
        let csv = data.toCSV(customization: FormatCustomization())
        XCTAssertTrue(csv.contains("Sleep,Sleep Session Heart Rate Sample,51.0,bpm,"))
        XCTAssertTrue(csv.contains("Sleep,Sleep Session HRV Sample,44.0,ms,"))
        XCTAssertFalse(csv.contains(",Heart,Heart Rate Sample"))
        let markdown = data.toMarkdown(customization: FormatCustomization())
        XCTAssertTrue(markdown.contains("Overnight Heart Rate Samples, bedtime to wake time (1 readings)"))
        let selection = MetricSelectionState()
        selection.enabledMetrics.remove("hrv")
        let filtered = data.filtered(by: selection)
        XCTAssertEqual(filtered.sleep.sessionSamples?.heartRateSamples.count, 1)
        XCTAssertEqual(filtered.sleep.sessionSamples?.hrvSamples.count, 0)
    }
}
