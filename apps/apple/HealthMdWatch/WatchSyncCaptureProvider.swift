import Foundation
import HealthKit
import HealthMdWatchSync

/// Captures the Watch sync metrics for whole days with the same daily rules as the iPhone
/// `HealthKitManager` (overlap predicate for statistics, start-owned samples for most-recent
/// and stand hours). The dashboard snapshot uses looser rules and is not reused here.
enum WatchSyncCaptureProvider {
    private static let store = HKHealthStore()

    static func capture(dayStarts: [Date], calendar: Calendar) async -> [WatchSyncDayCapture] {
        guard HKHealthStore.isHealthDataAvailable() else {
            return dayStarts.map {
                .failed(
                    date: WatchSyncEnvelopeBuilder.dayString($0, timeZone: calendar.timeZone),
                    dayStart: $0,
                    reason: .healthKitError,
                    details: "Health data is not available on this Apple Watch."
                )
            }
        }
        var captures: [WatchSyncDayCapture] = []
        for start in dayStarts {
            captures.append(await captureDay(start: start, calendar: calendar))
        }
        return captures
    }

    private static func captureDay(start: Date, calendar: Calendar) async -> WatchSyncDayCapture {
        let date = WatchSyncEnvelopeBuilder.dayString(start, timeZone: calendar.timeZone)
        guard let end = calendar.date(byAdding: .day, value: 1, to: start) else {
            return .failed(date: date, dayStart: start, reason: .healthKitError, details: "Invalid day.")
        }
        let statistics = HKQuery.predicateForSamples(withStart: start, end: end)
        let startOwned = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)

        var summary = WatchSyncDaySummary(
            date: date, dayStart: start, calendarTimeZoneIdentifier: calendar.timeZone.identifier
        )
        // Each metric is read on its own: one denied or failing type omits only that metric.
        // The day fails only when every metric fails or the database is locked.
        var attempted = 0
        var failedCount = 0
        var locked = false
        func read<T>(_ body: () async throws -> T?) async -> T? {
            attempted += 1
            do {
                return try await body()
            } catch let error as HKError where error.code == .errorDatabaseInaccessible {
                locked = true
                failedCount += 1
            } catch {
                failedCount += 1
            }
            return nil
        }

        summary.steps = await read { try await sum(.stepCount, unit: .count(), predicate: statistics) }.map { Int($0) }
        summary.activeCalories = await read { try await sum(.activeEnergyBurned, unit: .kilocalorie(), predicate: statistics) }
        summary.exerciseMinutes = await read { try await sum(.appleExerciseTime, unit: .minute(), predicate: statistics) }
        summary.standHours = await read { try await standHours(predicate: startOwned, start: start, end: end, calendar: calendar) }
        summary.restingHeartRate = await read {
            try await mostRecent(.restingHeartRate, unit: HKUnit.count().unitDivided(by: .minute()), predicate: startOwned)
        }
        summary.hrv = await read {
            try await discrete(.heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), predicate: statistics, options: .discreteAverage)
        }?.average
        let oxygen = await read {
            try await discrete(
                .oxygenSaturation, unit: .percent(), predicate: statistics,
                options: [.discreteAverage, .discreteMin, .discreteMax]
            )
        }
        summary.bloodOxygenAvg = oxygen?.average
        summary.bloodOxygenMin = oxygen?.minimum
        summary.bloodOxygenMax = oxygen?.maximum

        if locked {
            return .failed(date: date, dayStart: start, reason: .deviceLocked,
                           details: "Apple Watch was locked, so Health data could not be read.")
        }
        if failedCount == attempted {
            return .failed(date: date, dayStart: start, reason: .healthKitError,
                           details: "HealthKit could not read this day.")
        }
        return .summary(summary)
    }

    private static func sum(_ id: HKQuantityTypeIdentifier, unit: HKUnit, predicate: NSPredicate) async throws -> Double? {
        let type = HKQuantityType(id)
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate), options: .cumulativeSum
        )
        let statistics: HKStatistics? = try await noDataAsNil { try await descriptor.result(for: store) } ?? nil
        return statistics?.sumQuantity()?.doubleValue(for: unit)
    }

    private struct DiscreteValues {
        var average: Double?
        var minimum: Double?
        var maximum: Double?
    }

    private static func discrete(
        _ id: HKQuantityTypeIdentifier, unit: HKUnit, predicate: NSPredicate, options: HKStatisticsOptions
    ) async throws -> DiscreteValues {
        let type = HKQuantityType(id)
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate), options: options
        )
        let result: HKStatistics? = try await noDataAsNil { try await descriptor.result(for: store) } ?? nil
        guard let statistics = result else {
            return DiscreteValues()
        }
        return DiscreteValues(
            average: statistics.averageQuantity()?.doubleValue(for: unit),
            minimum: options.contains(.discreteMin) ? statistics.minimumQuantity()?.doubleValue(for: unit) : nil,
            maximum: options.contains(.discreteMax) ? statistics.maximumQuantity()?.doubleValue(for: unit) : nil
        )
    }

    private static func mostRecent(_ id: HKQuantityTypeIdentifier, unit: HKUnit, predicate: NSPredicate) async throws -> Double? {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(id), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        )
        return try await noDataAsNil { try await descriptor.result(for: store) }?
            .first?.quantity.doubleValue(for: unit)
    }

    private static func standHours(predicate: NSPredicate, start: Date, end: Date, calendar: Calendar) async throws -> Int? {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.appleStandHour), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        guard let samples = try await noDataAsNil({ try await descriptor.result(for: store) }) else { return nil }
        let owned = samples.filter { $0.startDate >= start && $0.startDate < end }
        guard !owned.isEmpty else { return nil }
        let stood = HKCategoryValueAppleStandHour.stood.rawValue
        return Set(owned.filter { $0.value == stood }.compactMap { calendar.dateInterval(of: .hour, for: $0.startDate)?.start }).count
    }

    private static func noDataAsNil<T>(_ body: () async throws -> T) async throws -> T? {
        do {
            return try await body()
        } catch let error as HKError where error.code == .errorNoData {
            return nil
        }
    }
}
