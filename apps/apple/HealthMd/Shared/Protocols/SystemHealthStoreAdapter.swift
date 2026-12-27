//
//  SystemHealthStoreAdapter.swift
//  HealthMd
//
//  Production adapter wrapping HKHealthStore behind HealthStoreProviding.
//  Used as the default backend for HealthKitManager.
//

@preconcurrency import Foundation
@preconcurrency import HealthKit
@preconcurrency import CoreLocation
import os.log

struct CanonicalQuantitySeriesEnrichmentBatch: Sendable {
    let pointsBySampleUUID: [UUID: [HealthKitQuantitySeriesPoint]]
    let childQueryFailures: [HealthKitQueryResult]
    let integrityWarnings: [HealthKitRecordIntegrityWarning]

    static let empty = CanonicalQuantitySeriesEnrichmentBatch(
        pointsBySampleUUID: [:],
        childQueryFailures: [],
        integrityWarnings: []
    )
}

nonisolated struct WorkoutHeartRateInterval: Sendable {
    let startDate: Date
    let endDate: Date
    /// HealthKit's discrete average for this sample.
    let value: Double
    /// Number of discrete values represented by `value`.
    let count: Int
}

nonisolated private struct WorkoutHeartRateFetchResult: Sendable {
    let series: [TimeSeriesSample]
    let intervals: [WorkoutHeartRateInterval]

    static let empty = WorkoutHeartRateFetchResult(series: [], intervals: [])
}

nonisolated private struct WorkoutTimeSeriesFetchResult: Sendable {
    let series: WorkoutTimeSeries
    let heartRateIntervals: [WorkoutHeartRateInterval]
}

/// Shared by parent and child canonical queries so nested quantity-series
/// enrichment cannot multiply the manager's four-query concurrency window.
/// Its lock protects all mutable state, so it must not inherit main-actor-isolated
/// destruction from the app target's default actor isolation.
nonisolated private final class BoundedHealthKitQueryLimiter: @unchecked Sendable {
    private let lock = NSLock()
    private var availablePermits: Int
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(maximumConcurrentQueries: Int) {
        availablePermits = max(1, maximumConcurrentQueries)
    }

    private func acquire() async {
        await withCheckedContinuation { continuation in
            lock.lock()
            if availablePermits > 0 {
                availablePermits -= 1
                lock.unlock()
                continuation.resume()
            } else {
                waiters.append(continuation)
                lock.unlock()
            }
        }
    }

    private func release() {
        lock.lock()
        if waiters.isEmpty {
            availablePermits += 1
            lock.unlock()
        } else {
            let continuation = waiters.removeFirst()
            lock.unlock()
            continuation.resume()
        }
    }

    func withPermit<T>(_ operation: () async throws -> T) async rethrows -> T {
        await acquire()
        defer { release() }
        return try await operation()
    }
}

private struct CanonicalQuantitySeriesRequest: @unchecked Sendable {
    let index: Int
    let sample: HKQuantitySample
    let canonicalUnit: HKUnit
}

private struct CanonicalQuantitySeriesError: Sendable {
    let domain: String
    let code: Int64
    let description: String
}

private enum MedicationSiblingQueryOutcome<Value>: @unchecked Sendable {
    case success(Value)
    case failure(status: HealthKitQueryResultStatus, error: HealthKitQueryError)
}

private struct CanonicalQuantitySeriesAttempt: Sendable {
    let index: Int
    let sampleUUID: UUID
    let sampleTypeIdentifier: String
    let sampleStartDate: Date
    let sampleEndDate: Date
    let expectedCount: Int
    let points: [HealthKitQuantitySeriesPoint]?
    let error: CanonicalQuantitySeriesError?
}

final class SystemHealthStoreAdapter: HealthStoreProviding, @unchecked Sendable {
    private static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "HealthKitExport")
    private let canonicalQueryLimiter = BoundedHealthKitQueryLimiter(maximumConcurrentQueries: 4)
    let store: HKHealthStore

    func historyAuthorizationDates(for types: Set<HKObjectType>) async -> HealthHistoryQueryOutcome {
        #if DEBUG
        if TestMode.isUITesting {
            // Ordinary UI journeys already use synthetic authorization/capture.
            // Do not accidentally perform physical HealthKit metadata RPCs when
            // they omit this new fixture. The default remains unknown, never full.
            let fixture = ProcessInfo.processInfo.environment["UITEST_HISTORY_ASSESSMENT"] ?? "unknown"
            if fixture == "pending" {
                // Keep this explicit pending fixture pending beyond the UI lane's
                // 300-second maximum test allowance. A 30-second completion raced
                // native scrolling and removed Continue before the test could tap it.
                // Production cancellation is not assumed to bound HealthKit work.
                try? await Task.sleep(nanoseconds: 600_000_000_000)
                return .boundaries([:])
            }
            switch fixture {
            case "limited":
                return .boundaries(Dictionary(uniqueKeysWithValues: types.map {
                    ($0.identifier, Date(timeIntervalSince1970: 1_893_456_000)) // Synthetic 2030 boundary.
                }))
            case "unavailable": return .unavailable
            case "failure": return .failure
            default: return .boundaries([:])
            }
        }
        #endif
        guard isAvailable else { return .unavailable }
        // Enabled for the SDK 27 family qualified by the public-declaration CI
        // probe. Runtime availability cannot hide declarations from older SDKs.
        #if HEALTHMD_HAS_HISTORY_AUTHORIZATION_API
        if #available(iOS 27.0, macOS 27.0, macCatalyst 27.0, watchOS 27.0, visionOS 27.0, *) {
            do {
                let dates = try await store.earliestAuthorizedSampleDate(for: types)
                let requested = Set(types.map(\.identifier))
                return .boundaries(Dictionary(uniqueKeysWithValues: dates.compactMap { type, date in
                    requested.contains(type.identifier) ? (type.identifier, date) : nil
                }))
            } catch {
                // No raw framework error, type/date detail or permission inference in logs.
                return .failure
            }
        }
        #endif
        return .unavailable
    }

    // Swift 6.2+ can corrupt the back-deployed isolated-deinit task-local scope
    // when synchronous code releases a main-actor object (swiftlang/swift#85663).
    // Final ownership makes teardown safe without an executor hop.
    nonisolated deinit {}

    /// Canonical unit for each quantity type used by this app.
    /// When the adapter returns a Double from a statistics query, it uses this unit.
    /// Internal (not private) so tests can verify completeness.
    let unitMap: [HKQuantityTypeIdentifier: HKUnit] = {
        var units: [HKQuantityTypeIdentifier: HKUnit] = [
        .stepCount:                     .count(),
        .activeEnergyBurned:            .kilocalorie(),
        .basalEnergyBurned:             .kilocalorie(),
        .appleExerciseTime:             .minute(),
        .appleStandTime:                .minute(),
        .flightsClimbed:                .count(),
        .distanceWalkingRunning:        .meter(),
        .distanceCycling:               .meter(),
        .distanceSwimming:              .meter(),
        .swimmingStrokeCount:           .count(),
        .pushCount:                     .count(),
        .heartRate:                     HKUnit.count().unitDivided(by: .minute()),
        .restingHeartRate:              HKUnit.count().unitDivided(by: .minute()),
        .walkingHeartRateAverage:       HKUnit.count().unitDivided(by: .minute()),
        .heartRateVariabilitySDNN:      .secondUnit(with: .milli),
        .vo2Max:                        HKUnits.vo2Max,
        .respiratoryRate:               HKUnit.count().unitDivided(by: .minute()),
        .oxygenSaturation:              .percent(),
        .bodyTemperature:               .degreeCelsius(),
        .bloodPressureSystolic:         .millimeterOfMercury(),
        .bloodPressureDiastolic:        .millimeterOfMercury(),
        .bloodGlucose:                  HKUnits.milligramsPerDeciliter,
        .bodyMass:                      .gramUnit(with: .kilo),
        .height:                        .meter(),
        .bodyMassIndex:                 .count(),
        .bodyFatPercentage:             .percent(),
        .leanBodyMass:                  .gramUnit(with: .kilo),
        .waistCircumference:            .meter(),
        .dietaryEnergyConsumed:         .kilocalorie(),
        .dietaryProtein:                .gram(),
        .dietaryCarbohydrates:          .gram(),
        .dietaryFatTotal:               .gram(),
        .dietaryFatSaturated:           .gram(),
        .dietaryFiber:                  .gram(),
        .dietarySugar:                  .gram(),
        .dietarySodium:                 .gramUnit(with: .milli),
        .dietaryCholesterol:            .gramUnit(with: .milli),
        .dietaryWater:                  .liter(),
        .dietaryCaffeine:               .gramUnit(with: .milli),
        .walkingSpeed:                  HKUnit.meter().unitDivided(by: .second()),
        .walkingStepLength:             .meter(),
        .walkingDoubleSupportPercentage: .percent(),
        .walkingAsymmetryPercentage:    .percent(),
        .stairAscentSpeed:              HKUnit.meter().unitDivided(by: .second()),
        .stairDescentSpeed:             HKUnit.meter().unitDivided(by: .second()),
        .sixMinuteWalkTestDistance:     .meter(),
        .headphoneAudioExposure:        .decibelAWeightedSoundPressureLevel(),
        .environmentalAudioExposure:    .decibelAWeightedSoundPressureLevel(),

        // Activity (extended)
        .distanceWheelchair:            .meter(),
        .distanceDownhillSnowSports:    .meter(),
        .appleMoveTime:                 .minute(),
        .physicalEffort:                HKUnit(from: "kcal/hr·kg"),

        // Heart (extended)
        .heartRateRecoveryOneMinute:    HKUnit.count().unitDivided(by: .minute()),
        .atrialFibrillationBurden:      .percent(),
        .peripheralPerfusionIndex:      .percent(),

        // Vitals / Respiratory (extended)
        .basalBodyTemperature:          .degreeCelsius(),
        .appleSleepingWristTemperature: .degreeCelsius(),
        .electrodermalActivity:         HKUnit(from: "µS"),
        .forcedVitalCapacity:           .liter(),
        .forcedExpiratoryVolume1:       .liter(),
        .peakExpiratoryFlowRate:        HKUnit.liter().unitDivided(by: .minute()),
        .inhalerUsage:                  .count(),

        // Mobility (extended)
        .appleWalkingSteadiness:        .percent(),
        .runningSpeed:                  HKUnit.meter().unitDivided(by: .second()),
        .runningStrideLength:           .meter(),
        .runningGroundContactTime:      HKUnit.secondUnit(with: .milli),
        .runningVerticalOscillation:    .meterUnit(with: .centi),
        .runningPower:                  .watt(),

        // Cycling performance
        .cyclingSpeed:                  HKUnit.meter().unitDivided(by: .second()),
        .cyclingPower:                  .watt(),
        .cyclingCadence:                HKUnit.count().unitDivided(by: .minute()),
        .cyclingFunctionalThresholdPower: .watt(),

        // Nutrition (extended)
        .dietaryFatMonounsaturated:     .gram(),
        .dietaryFatPolyunsaturated:     .gram(),

        // Vitamins
        .dietaryVitaminA:               .gramUnit(with: .micro),
        .dietaryVitaminB6:              .gramUnit(with: .milli),
        .dietaryVitaminB12:             .gramUnit(with: .micro),
        .dietaryVitaminC:               .gramUnit(with: .milli),
        .dietaryVitaminD:               .gramUnit(with: .micro),
        .dietaryVitaminE:               .gramUnit(with: .milli),
        .dietaryVitaminK:               .gramUnit(with: .micro),
        .dietaryThiamin:                .gramUnit(with: .milli),
        .dietaryRiboflavin:             .gramUnit(with: .milli),
        .dietaryNiacin:                 .gramUnit(with: .milli),
        .dietaryFolate:                 .gramUnit(with: .micro),
        .dietaryBiotin:                 .gramUnit(with: .micro),
        .dietaryPantothenicAcid:        .gramUnit(with: .milli),

        // Minerals
        .dietaryCalcium:                .gramUnit(with: .milli),
        .dietaryIron:                   .gramUnit(with: .milli),
        .dietaryPotassium:              .gramUnit(with: .milli),
        .dietaryMagnesium:              .gramUnit(with: .milli),
        .dietaryPhosphorus:             .gramUnit(with: .milli),
        .dietaryZinc:                   .gramUnit(with: .milli),
        .dietarySelenium:               .gramUnit(with: .micro),
        .dietaryCopper:                 .gramUnit(with: .milli),
        .dietaryManganese:              .gramUnit(with: .milli),
        .dietaryChromium:               .gramUnit(with: .micro),
        .dietaryMolybdenum:             .gramUnit(with: .micro),
        .dietaryChloride:               .gramUnit(with: .milli),
        .dietaryIodine:                 .gramUnit(with: .micro),

        // Other
        .uvExposure:                    .count(),
        .timeInDaylight:                .minute(),
        .numberOfTimesFallen:           .count(),
        .bloodAlcoholContent:           .percent(),
        .numberOfAlcoholicBeverages:    .count(),
        .insulinDelivery:               .internationalUnit(),
        .waterTemperature:              .degreeCelsius(),
        .underwaterDepth:               .meter(),
        .nikeFuel:                      .count(),
        ]

        if #available(iOS 16.0, macOS 13.0, macCatalyst 16.0, watchOS 9.0, visionOS 1.0, *) {
            units[.environmentalSoundReduction] = .decibelAWeightedSoundPressureLevel()
        }

        if #available(iOS 18.0, macOS 15.0, macCatalyst 18.0, watchOS 11.0, visionOS 2.0, *) {
            let metersPerSecond = HKUnit.meter().unitDivided(by: .second())
            units[.crossCountrySkiingSpeed] = metersPerSecond
            units[.distanceCrossCountrySkiing] = .meter()
            units[.paddleSportsSpeed] = metersPerSecond
            units[.distancePaddleSports] = .meter()
            units[.rowingSpeed] = metersPerSecond
            units[.distanceRowing] = .meter()
            units[.distanceSkatingSports] = .meter()
            units[.workoutEffortScore] = HKUnit(from: "appleEffortScore")
            units[.estimatedWorkoutEffortScore] = HKUnit(from: "appleEffortScore")
            units[.appleSleepingBreathingDisturbances] = .count()
        }

        return units
    }()

    nonisolated init(store: HKHealthStore = HKHealthStore()) {
        self.store = store
    }

    var isAvailable: Bool {
        HKHealthStore.isHealthDataAvailable()
    }

    var supportsHealthRecords: Bool {
        guard ClinicalHealthRecordsBuildConfiguration.isEnabled else { return false }
        #if os(watchOS)
        return false
        #else
        if #available(iOS 12.0, macOS 13.0, macCatalyst 13.0, *) {
            return store.supportsHealthRecords()
        }
        return false
        #endif
    }

    var supportsCDADocuments: Bool {
        guard ClinicalHealthRecordsBuildConfiguration.isEnabled else { return false }
        #if os(watchOS)
        return false
        #else
        return true
        #endif
    }

    var supportsVerifiableClinicalRecords: Bool {
        guard ClinicalHealthRecordsBuildConfiguration.isEnabled else { return false }
        #if os(watchOS)
        return false
        #elseif HEALTHMD_VERIFIABLE_HEALTH_RECORDS_ENTITLEMENT
        // This condition must only be enabled after Apple approves the restricted
        // entitlement and the signed provisioning profile contains it.
        if #available(iOS 15.4, macOS 13.0, macCatalyst 15.4, *) { return true }
        return false
        #else
        // API availability alone is insufficient. Running the query without
        // Apple's restricted entitlement fails with errorAuthorizationDenied.
        return false
        #endif
    }

    var supportsVisionPrescriptionAuthorization: Bool {
        #if os(watchOS)
        return false
        #else
        if #available(iOS 16.0, macOS 13.0, macCatalyst 16.0, *) { return true }
        return false
        #endif
    }

    var supportsMedicationAuthorization: Bool {
        if #available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *) {
            return true
        }
        return false
    }

    func requestVisionPrescriptionAuthorization(predicate: NSPredicate?) async throws {
        #if os(watchOS)
        throw NSError(
            domain: "HealthMd.HealthKitCapability",
            code: 16,
            userInfo: [NSLocalizedDescriptionKey: "Vision prescription selection is unavailable on watchOS."]
        )
        #else
        guard #available(iOS 16.0, macOS 13.0, macCatalyst 16.0, *) else {
            throw NSError(
                domain: "HealthMd.HealthKitCapability",
                code: 16,
                userInfo: [NSLocalizedDescriptionKey: "Vision prescription selection requires iOS 16 or later."]
            )
        }
        try await store.requestPerObjectReadAuthorization(
            for: HKObjectType.visionPrescriptionType(),
            predicate: predicate
        )
        #endif
    }

    func requestAuth(toShare: Set<HKSampleType>, read: Set<HKObjectType>) async throws {
        try await store.requestAuthorization(toShare: toShare, read: read)
    }

    func authorizationRequestStatus(toShare: Set<HKSampleType>, read: Set<HKObjectType>) async throws -> HKAuthorizationRequestStatus {
        try await store.statusForAuthorizationRequest(toShare: toShare, read: read)
    }

    // MARK: - Statistics Queries

    private func unit(for identifier: HKQuantityTypeIdentifier) -> HKUnit {
        unitMap[identifier] ?? .count()
    }

    func querySum(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: .cumulativeSum
        )
        let statistics = try await executeHealthKitQuery(
            operation: "querySum",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let result = statistics, let sum = result.sumQuantity() else { return nil }
        return sum.doubleValue(for: unit(for: identifier))
    }

    func queryAverage(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: .discreteAverage
        )
        let statistics = try await executeHealthKitQuery(
            operation: "queryAverage",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let result = statistics, let avg = result.averageQuantity() else { return nil }
        return avg.doubleValue(for: unit(for: identifier))
    }

    func queryMin(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: .discreteMin
        )
        let statistics = try await executeHealthKitQuery(
            operation: "queryMin",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let result = statistics, let min = result.minimumQuantity() else { return nil }
        return min.doubleValue(for: unit(for: identifier))
    }

    func queryMax(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: .discreteMax
        )
        let statistics = try await executeHealthKitQuery(
            operation: "queryMax",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let result = statistics, let max = result.maximumQuantity() else { return nil }
        return max.doubleValue(for: unit(for: identifier))
    }

    func queryDiscreteStatistics(
        identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate?,
        options: HealthKitDiscreteStatisticsOptions
    ) async throws -> HealthKitDiscreteStatistics {
        guard !options.isEmpty,
              let type = HKQuantityType.quantityType(forIdentifier: identifier) else {
            return HealthKitDiscreteStatistics()
        }
        var healthKitOptions: HKStatisticsOptions = []
        if options.contains(.average) { healthKitOptions.insert(.discreteAverage) }
        if options.contains(.minimum) { healthKitOptions.insert(.discreteMin) }
        if options.contains(.maximum) { healthKitOptions.insert(.discreteMax) }
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: healthKitOptions
        )
        let statistics = try await executeHealthKitQuery(
            operation: "queryDiscreteStatistics",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let statistics else { return HealthKitDiscreteStatistics() }
        let outputUnit = unit(for: identifier)
        return HealthKitDiscreteStatistics(
            average: options.contains(.average)
                ? statistics.averageQuantity()?.doubleValue(for: outputUnit)
                : nil,
            minimum: options.contains(.minimum)
                ? statistics.minimumQuantity()?.doubleValue(for: outputUnit)
                : nil,
            maximum: options.contains(.maximum)
                ? statistics.maximumQuantity()?.doubleValue(for: outputUnit)
                : nil
        )
    }

    func queryMostRecent(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        )
        let samples = try await executeHealthKitQuery(
            operation: "queryMostRecent",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let sample = samples.first else { return nil }
        return sample.quantity.doubleValue(for: unit(for: identifier))
    }

    // MARK: - Category Sample Queries

    func queryCategorySamples(identifier: HKCategoryTypeIdentifier, predicate: NSPredicate?, ascending: Bool, limit: Int?) async throws -> [CategorySampleValue] {
        guard let type = HKCategoryType.categoryType(forIdentifier: identifier) else { return [] }
        let order: SortOrder = ascending ? .forward : .reverse
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: order)],
            limit: limit
        )
        let samples = try await executeHealthKitQuery(
            operation: "queryCategorySamples",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        return samples.map {
            CategorySampleValue(
                value: $0.value,
                startDate: $0.startDate,
                endDate: $0.endDate,
                metadata: Self.serializedMetadata($0.metadata),
                uuid: $0.uuid,
                sourceBundleIdentifier: $0.sourceRevision.source.bundleIdentifier,
                sourceName: $0.sourceRevision.source.name
            )
        }
    }

    // MARK: - Earliest source-date discovery

    func queryEarliestSampleDate(sampleType: HKSampleType) async throws -> Date? {
        #if DEBUG
        if TestMode.isUITesting, let fixture = TestMode.earliestStepDiscovery {
            guard sampleType.identifier == HKQuantityTypeIdentifier.stepCount.rawValue else {
                throw NSError(domain: "UITestEarliestStepDiscovery", code: 1)
            }
            switch fixture {
            case "complete": return Date().addingTimeInterval(-2 * 86_400)
            case "empty": return nil
            case "delayed":
                // Beyond the UI lane's 300s allowance, like the independent
                // pending-history fixture. Cancellation must not admit capture.
                try await Task.sleep(nanoseconds: 600_000_000_000)
                return Date().addingTimeInterval(-2 * 86_400)
            default: throw NSError(domain: "UITestEarliestStepDiscovery", code: 2)
            }
        }
        #endif
        let predicate = HKSamplePredicate.sample(type: sampleType, predicate: nil)
        let descriptor = HKSampleQueryDescriptor(
            predicates: [predicate],
            sortDescriptors: [SortDescriptor(\HKSample.startDate, order: .forward)],
            limit: 1
        )
        let samples: [HKSample] = try await executeHealthKitQuery(
            operation: "queryEarliestSampleDate",
            typeIdentifier: sampleType.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        return samples.first?.startDate
    }

    func queryEarliestActivitySummaryDate(calendar: Calendar) async throws -> Date? {
        try await executeHealthKitQuery(
            operation: "queryEarliestActivitySummaryDate",
            typeIdentifier: HealthKitRecordCatalog.activitySummaryIdentifier
        ) {
            try await withCheckedThrowingContinuation {
                (continuation: CheckedContinuation<Date?, Error>) in
                let query = HKActivitySummaryQuery(predicate: nil) { _, summaries, error in
                    if let error {
                        continuation.resume(throwing: error)
                        return
                    }
                    let earliest = (summaries ?? []).compactMap { summary in
                        calendar.date(from: summary.dateComponents(for: calendar))
                    }.min()
                    continuation.resume(returning: earliest)
                }
                self.store.execute(query)
            }
        }
    }

    // MARK: - Canonical Quantity and Category Record Queries

    func queryQuantityRecords(
        identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate?,
        selectedMetricIDs: [String],
        limit: Int?
    ) async throws -> HealthKitCanonicalRecordQueryResult {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else {
            throw Self.unresolvedObjectTypeError(identifier.rawValue)
        }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let samples = try await canonicalQueryLimiter.withPermit {
            try await executeHealthKitQuery(
                operation: "queryQuantityRecords",
                typeIdentifier: type.identifier
            ) {
                try await descriptor.result(for: self.store)
            }
        }
        let limitedSamples: [HKQuantitySample]
        if let limit {
            limitedSamples = Array(samples.prefix(max(0, limit)))
        } else {
            limitedSamples = samples
        }
        let canonicalUnit = unit(for: identifier)
        let series = await canonicalQuantitySeriesEnrichment(
            for: limitedSamples,
            canonicalUnitsBySampleUUID: Dictionary(
                uniqueKeysWithValues: limitedSamples.map { ($0.uuid, canonicalUnit) }
            ),
            selectedMetricIDs: selectedMetricIDs
        )
        let records = limitedSamples.map { sample in
            canonicalQuantityRecord(
                from: sample,
                canonicalUnit: canonicalUnit,
                selectedMetricIDs: selectedMetricIDs,
                series: series.pointsBySampleUUID[sample.uuid]
            )
        }
        return HealthKitCanonicalRecordQueryResult(
            records: records,
            parentRecordCount: limitedSamples.count,
            attachmentParents: limitedSamples.map { HealthKitAttachmentParentReference(object: $0) },
            childQueryFailures: series.childQueryFailures,
            integrityWarnings: series.integrityWarnings
        )
    }

    func queryCategoryRecords(
        identifier: HKCategoryTypeIdentifier,
        predicate: NSPredicate?,
        selectedMetricIDs: [String],
        limit: Int?
    ) async throws -> HealthKitCanonicalRecordQueryResult {
        guard let type = HKCategoryType.categoryType(forIdentifier: identifier) else {
            throw Self.unresolvedObjectTypeError(identifier.rawValue)
        }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let queriedSamples = try await canonicalQueryLimiter.withPermit {
            try await executeHealthKitQuery(
                operation: "queryCategoryRecords",
                typeIdentifier: type.identifier
            ) {
                try await descriptor.result(for: self.store)
            }
        }
        let samples = limit.map { Array(queriedSamples.prefix(max(0, $0))) } ?? queriedSamples
        let records = samples.map { sample in
            canonicalCategoryRecord(from: sample, selectedMetricIDs: selectedMetricIDs)
        }
        return HealthKitCanonicalRecordQueryResult(
            records: records,
            attachmentParents: samples.map { HealthKitAttachmentParentReference(object: $0) }
        )
    }

    /// Maps while the HealthKit object is still in scope so no identity,
    /// provenance, device, or typed metadata fields are flattened first.
    func canonicalQuantityRecord(
        from sample: HKQuantitySample,
        canonicalUnit: HKUnit,
        selectedMetricIDs: [String],
        series: [HealthKitQuantitySeriesPoint]? = nil
    ) -> HealthKitRecord {
        let exactQuantity: (HKQuantity) -> HealthKitExactQuantity = { quantity in
            HealthKitExactQuantity(
                value: quantity.doubleValue(for: canonicalUnit),
                unit: canonicalUnit.unitString
            )
        }
        let sampleSubclass = NSStringFromClass(type(of: sample))
        let sampleKind: String
        var minimum: HealthKitExactQuantity?
        var average: HealthKitExactQuantity?
        var maximum: HealthKitExactQuantity?
        var mostRecent: HealthKitExactQuantity?
        var mostRecentDateInterval: HealthKitQuantityDateInterval?
        var sum: HealthKitExactQuantity?

        if let discrete = sample as? HKDiscreteQuantitySample {
            sampleKind = "discrete"
            minimum = exactQuantity(discrete.minimumQuantity)
            average = exactQuantity(discrete.averageQuantity)
            maximum = exactQuantity(discrete.maximumQuantity)
            mostRecent = exactQuantity(discrete.mostRecentQuantity)
            mostRecentDateInterval = HealthKitQuantityDateInterval(
                startDate: discrete.mostRecentQuantityDateInterval.start,
                endDate: discrete.mostRecentQuantityDateInterval.end
            )
        } else if let cumulative = sample as? HKCumulativeQuantitySample {
            sampleKind = "cumulative"
            sum = exactQuantity(cumulative.sumQuantity)
        } else {
            sampleKind = "quantity"
        }

        return HealthKitRecord(
            originalUUID: sample.uuid,
            objectTypeIdentifier: sample.quantityType.identifier,
            recordKind: .quantity,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            startDate: sample.startDate,
            endDate: sample.endDate,
            hasUndeterminedDuration: sample.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: sample.sourceRevision),
            device: Self.deviceProvenance(from: sample.device),
            metadata: Self.typedMetadata(sample.metadata, sampleQuantityUnit: canonicalUnit),
            payload: .quantity(HealthKitQuantityPayload(
                value: sample.quantity.doubleValue(for: canonicalUnit),
                unit: canonicalUnit.unitString,
                sampleSubclass: sampleSubclass,
                sampleKind: sampleKind,
                count: sample.count,
                minimum: minimum,
                average: average,
                maximum: maximum,
                mostRecent: mostRecent,
                mostRecentDateInterval: mostRecentDateInterval,
                sum: sum,
                series: series
            ))
        )
    }

    /// Queries only parents whose public `count` proves that multiple child
    /// quantities exist. This avoids treating ordinary zero/one-value samples as
    /// failed series while retaining every real series child in framework order.
    func canonicalQuantitySeriesEnrichment(
        for samples: [HKQuantitySample],
        canonicalUnitsBySampleUUID: [UUID: HKUnit],
        selectedMetricIDs: [String],
        maximumConcurrentQueries: Int = 4
    ) async -> CanonicalQuantitySeriesEnrichmentBatch {
        let requests = samples.enumerated().compactMap { index, sample -> CanonicalQuantitySeriesRequest? in
            guard sample.count > 1, let unit = canonicalUnitsBySampleUUID[sample.uuid] else { return nil }
            return CanonicalQuantitySeriesRequest(index: index, sample: sample, canonicalUnit: unit)
        }
        guard !requests.isEmpty else { return .empty }

        let concurrency = max(1, maximumConcurrentQueries)
        var attempts: [CanonicalQuantitySeriesAttempt] = []
        attempts.reserveCapacity(requests.count)

        for chunkStart in stride(from: 0, to: requests.count, by: concurrency) {
            let chunkEnd = min(chunkStart + concurrency, requests.count)
            let chunk = Array(requests[chunkStart..<chunkEnd])
            let chunkAttempts = await withTaskGroup(
                of: CanonicalQuantitySeriesAttempt.self,
                returning: [CanonicalQuantitySeriesAttempt].self
            ) { group in
                for request in chunk {
                    group.addTask { [self] in
                        do {
                            let points = try await quantitySeriesPoints(
                                for: request.sample,
                                canonicalUnit: request.canonicalUnit
                            )
                            guard points.count == request.sample.count else {
                                throw NSError(
                                    domain: "HealthMd.QuantitySeries",
                                    code: 2,
                                    userInfo: [NSLocalizedDescriptionKey:
                                        "HealthKit returned \(points.count) of \(request.sample.count) quantity series children."]
                                )
                            }
                            return CanonicalQuantitySeriesAttempt(
                                index: request.index,
                                sampleUUID: request.sample.uuid,
                                sampleTypeIdentifier: request.sample.quantityType.identifier,
                                sampleStartDate: request.sample.startDate,
                                sampleEndDate: request.sample.endDate,
                                expectedCount: request.sample.count,
                                points: points,
                                error: nil
                            )
                        } catch {
                            let nsError = error as NSError
                            let parentUUID = request.sample.uuid
                            return CanonicalQuantitySeriesAttempt(
                                index: request.index,
                                sampleUUID: parentUUID,
                                sampleTypeIdentifier: request.sample.quantityType.identifier,
                                sampleStartDate: request.sample.startDate,
                                sampleEndDate: request.sample.endDate,
                                expectedCount: request.sample.count,
                                points: nil,
                                error: CanonicalQuantitySeriesError(
                                    domain: nsError.domain,
                                    code: Int64(nsError.code),
                                    description: nsError.localizedDescription
                                )
                            )
                        }
                    }
                }
                var values: [CanonicalQuantitySeriesAttempt] = []
                for await value in group { values.append(value) }
                return values
            }
            attempts.append(contentsOf: chunkAttempts)
        }

        attempts.sort { $0.index < $1.index }
        let failedAttempts = attempts.filter { $0.error != nil }
        let failures = failedAttempts.compactMap { attempt -> HealthKitQueryResult? in
            guard let error = attempt.error else { return nil }
            return HealthKitQueryResult(
                identifier: "\(attempt.sampleTypeIdentifier):\(attempt.sampleUUID.uuidString):quantitySeries",
                objectTypeIdentifier: attempt.sampleTypeIdentifier,
                operation: "queryQuantitySeriesChildren",
                metricIDs: selectedMetricIDs,
                metricAttribution: HealthKitMetricAttribution(
                    dependencyMetricIDs: selectedMetricIDs
                ),
                interval: HealthKitQueryInterval(
                    startDate: attempt.sampleStartDate,
                    endDate: attempt.sampleEndDate
                ),
                status: .failure,
                recordCount: 0,
                error: HealthKitQueryError(
                    domain: error.domain,
                    code: error.code,
                    description: error.description,
                    isRecoverable: true
                ),
                statusDescription: "parent_uuid=\(attempt.sampleUUID.uuidString) expected_child_count=\(attempt.expectedCount)"
            )
        }
        let warnings = failedAttempts.map { attempt in
            HealthKitRecordIntegrityWarning(
                code: "quantity_series_capture_failed",
                message: "HealthKit quantity series children could not be captured for parent \(attempt.sampleUUID.uuidString). No values were inferred.",
                metricIDs: selectedMetricIDs,
                recordUUIDs: [attempt.sampleUUID]
            )
        }
        return CanonicalQuantitySeriesEnrichmentBatch(
            pointsBySampleUUID: Dictionary(uniqueKeysWithValues: attempts.compactMap { attempt in
                attempt.points.map { (attempt.sampleUUID, $0) }
            }),
            childQueryFailures: failures,
            integrityWarnings: warnings
        )
    }

    private func quantitySeriesPoints(
        for sample: HKQuantitySample,
        canonicalUnit: HKUnit
    ) async throws -> [HealthKitQuantitySeriesPoint] {
        let descriptor = HKQuantitySeriesSampleQueryDescriptor(
            predicate: .quantitySample(
                type: sample.quantityType,
                predicate: HKQuery.predicateForObject(with: sample.uuid)
            ),
            options: [.includeSample]
        )
        return try await canonicalQueryLimiter.withPermit {
            try await executeHealthKitQuery(
                operation: "queryQuantitySeriesChildren",
                typeIdentifier: sample.quantityType.identifier
            ) {
                var points: [HealthKitQuantitySeriesPoint] = []
                for try await result in descriptor.results(for: self.store) {
                    let owner = result.sample ?? sample
                    points.append(HealthKitQuantitySeriesPoint(
                        quantity: HealthKitExactQuantity(
                            value: result.quantity.doubleValue(for: canonicalUnit),
                            unit: canonicalUnit.unitString
                        ),
                        dateInterval: HealthKitQuantityDateInterval(
                            startDate: result.dateInterval.start,
                            endDate: result.dateInterval.end
                        ),
                        owningSampleUUID: owner.uuid,
                        owningSampleTypeIdentifier: owner.quantityType.identifier
                    ))
                }
                return points
            }
        }
    }

    private static func unresolvedObjectTypeError(_ identifier: String) -> NSError {
        NSError(
            domain: "HealthMd.HealthKitObjectTypeResolution",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey:
                "HealthKit could not resolve the selected object type identifier \(identifier)."]
        )
    }

    /// Preserves the source integer and adds a symbolic index only when the
    /// catalogued category type/value pair is documented by the public SDK.
    func canonicalCategoryRecord(
        from sample: HKCategorySample,
        selectedMetricIDs: [String]
    ) -> HealthKitRecord {
        HealthKitRecord(
            originalUUID: sample.uuid,
            objectTypeIdentifier: sample.categoryType.identifier,
            recordKind: .category,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            startDate: sample.startDate,
            endDate: sample.endDate,
            hasUndeterminedDuration: sample.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: sample.sourceRevision),
            device: Self.deviceProvenance(from: sample.device),
            metadata: Self.typedMetadata(sample.metadata),
            payload: .category(HealthKitCategoryPayload(
                rawValue: Int64(sample.value),
                symbolicValue: HealthKitCategoryValueSymbol.symbol(
                    objectTypeIdentifier: sample.categoryType.identifier,
                    rawValue: Int64(sample.value)
                )
            ))
        )
    }

    private static func limitedCanonicalRecords(
        _ records: [HealthKitRecord],
        limit: Int?
    ) -> [HealthKitRecord] {
        let sorted = HealthKitRecord.sortedDeterministically(records)
        guard let limit else { return sorted }
        return Array(sorted.prefix(max(0, limit)))
    }

    static func sourceRevision(from revision: HKSourceRevision) -> HealthKitSourceRevision {
        let operatingSystem = revision.operatingSystemVersion
        return HealthKitSourceRevision(
            name: revision.source.name,
            bundleIdentifier: revision.source.bundleIdentifier,
            version: revision.version,
            productType: revision.productType,
            operatingSystemVersion: HealthKitOperatingSystemVersion(
                majorVersion: operatingSystem.majorVersion,
                minorVersion: operatingSystem.minorVersion,
                patchVersion: operatingSystem.patchVersion
            )
        )
    }

    static func deviceProvenance(from device: HKDevice?) -> HealthKitDeviceProvenance? {
        guard let device else { return nil }
        return HealthKitDeviceProvenance(
            name: device.name,
            manufacturer: device.manufacturer,
            model: device.model,
            hardwareVersion: device.hardwareVersion,
            firmwareVersion: device.firmwareVersion,
            softwareVersion: device.softwareVersion,
            localIdentifier: device.localIdentifier,
            udiDeviceIdentifier: device.udiDeviceIdentifier
        )
    }

    // MARK: - Workout Queries

    func queryWorkouts(predicate: NSPredicate?, ascending: Bool, limit: Int?) async throws -> [WorkoutValue] {
        let order: SortOrder = ascending ? .forward : .reverse
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.workout(predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: order)],
            limit: limit
        )
        let workouts = try await executeHealthKitQuery(
            operation: "queryWorkouts",
            typeIdentifier: HKObjectType.workoutType().identifier
        ) {
            try await descriptor.result(for: self.store)
        }

        var results: [WorkoutValue] = []
        results.reserveCapacity(workouts.count)
        for w in workouts {
            let workoutPredicate = HKQuery.predicateForObjects(from: w)

            func fetchOptional<T>(
                _ context: String,
                operation: () async throws -> T?
            ) async throws -> T? {
                do {
                    return try await operation()
                } catch {
                    if error is CancellationError ||
                        HealthKitQueryExecutionError.isExecutionFailure(error) {
                        throw error
                    }
                    let nsError = error as NSError
                    Self.logger.warning("HealthKit workout detail fetch failed context=\(context, privacy: .public) error_domain=\(nsError.domain, privacy: .public) error_code=\(nsError.code)")
                    return nil
                }
            }

            func fetchArray<T>(
                _ context: String,
                operation: () async throws -> [T]
            ) async throws -> [T] {
                do {
                    return try await operation()
                } catch {
                    if error is CancellationError ||
                        HealthKitQueryExecutionError.isExecutionFailure(error) {
                        throw error
                    }
                    let nsError = error as NSError
                    Self.logger.warning("HealthKit workout detail fetch failed context=\(context, privacy: .public) error_domain=\(nsError.domain, privacy: .public) error_code=\(nsError.code)")
                    return []
                }
            }

            let hrStats = try await fetchOptional("heart rate stats") {
                try await fetchHeartRateStats(for: w)
            }

            var avgRunningCadence: Double?
            var avgStrideLength: Double?
            var avgGroundContactTime: Double?
            var avgVerticalOscillation: Double?
            var avgCyclingCadence: Double?
            var avgPower: Double?
            var maxPower: Double?

            switch w.workoutActivityType {
            case .running:
                avgStrideLength = try await fetchOptional("running stride length") {
                    try await queryAverage(identifier: .runningStrideLength, predicate: workoutPredicate)
                }
                avgGroundContactTime = try await fetchOptional("running ground contact time") {
                    try await queryAverage(identifier: .runningGroundContactTime, predicate: workoutPredicate)
                }
                avgVerticalOscillation = try await fetchOptional("running vertical oscillation") {
                    try await queryAverage(identifier: .runningVerticalOscillation, predicate: workoutPredicate)
                }
                avgPower = try await fetchOptional("running power average") {
                    try await queryAverage(identifier: .runningPower, predicate: workoutPredicate)
                }
                maxPower = try await fetchOptional("running power max") {
                    try await queryMax(identifier: .runningPower, predicate: workoutPredicate)
                }
                let steps = try await fetchOptional("running step count") {
                    try await querySum(identifier: .stepCount, predicate: workoutPredicate)
                }
                if let steps, steps > 0, w.duration > 0 {
                    avgRunningCadence = steps / (w.duration / 60.0)
                }
            case .cycling:
                avgCyclingCadence = try await fetchOptional("cycling cadence average") {
                    try await queryAverage(identifier: .cyclingCadence, predicate: workoutPredicate)
                }
                avgPower = try await fetchOptional("cycling power average") {
                    try await queryAverage(identifier: .cyclingPower, predicate: workoutPredicate)
                }
                maxPower = try await fetchOptional("cycling power max") {
                    try await queryMax(identifier: .cyclingPower, predicate: workoutPredicate)
                }
            default:
                break
            }

            var workoutMetadata = Self.serializedMetadata(w.metadata)
            if #available(iOS 18.0, macOS 15.0, watchOS 11.0, *) {
                let effort = try await fetchOptional("workout effort score") {
                    try await queryWorkoutEffort(identifier: .workoutEffortScore, workout: w)
                }
                let estimated = try await fetchOptional("estimated workout effort score") {
                    try await queryWorkoutEffort(identifier: .estimatedWorkoutEffortScore, workout: w)
                }
                Self.addWorkoutEffort(effort: effort, estimated: estimated, to: &workoutMetadata)
            }

            // Wave 1: laps from HKWorkoutEvent + GPS route + elevation gain.
            // Lap distance is summed from the workout's distance samples
            // (distanceWalkingRunning/distanceCycling/distanceSwimming) — the
            // same fused GPS+accelerometer signal Apple Health displays — so
            // numbers match Health and indoor workouts work too.
            let distanceSamples: [QuantitySampleValue]
            if let distId = distanceIdentifier(for: w.workoutActivityType) {
                distanceSamples = try await fetchArray("lap distance samples") {
                    try await queryQuantitySamples(
                        identifier: distId,
                        predicate: workoutPredicate,
                        ascending: true,
                        limit: nil
                    )
                }
            } else {
                distanceSamples = []
            }
            let laps = extractLaps(from: w, distanceSamples: distanceSamples)
            let route = try await fetchArray("route") {
                try await fetchRoute(for: w)
            }
            let elevationGain = computeElevationGain(from: route) ?? metadataElevation(w, key: HKMetadataKeyElevationAscended)
            let elevationLoss = metadataElevation(w, key: HKMetadataKeyElevationDescended)

            // Wave 2: per-sample time-series. Each metric is isolated so a
            // missing route/unsupported metric never drops valid HR samples.
            let timeSeriesResult = try await fetchTimeSeries(for: w, route: route)

            // Derive splits from the already-fetched route and heart-rate
            // series. This replaces one HealthKit statistics query per split
            // with a single pass over immutable samples.
            let splits = deriveSplits(
                route: route,
                heartRateSamples: timeSeriesResult.heartRateIntervals
            )

            results.append(WorkoutValue(
                sourceUUID: w.uuid,
                activityType: w.workoutActivityType.rawValue,
                duration: w.duration,
                startDate: w.startDate,
                endDate: w.endDate,
                sourceRevision: Self.sourceRevision(from: w.sourceRevision),
                device: Self.deviceProvenance(from: w.device),
                isIndoor: metadataIndoor(w),
                metadata: workoutMetadata,
                totalEnergyBurned: w.totalEnergyBurned?.doubleValue(for: .kilocalorie()),
                totalDistance: w.totalDistance?.doubleValue(for: .meter()),
                avgHeartRate: hrStats?.avg,
                maxHeartRate: hrStats?.max,
                minHeartRate: hrStats?.min,
                avgRunningCadence: avgRunningCadence,
                avgStrideLength: avgStrideLength,
                avgGroundContactTime: avgGroundContactTime,
                avgVerticalOscillation: avgVerticalOscillation,
                avgCyclingCadence: avgCyclingCadence,
                avgPower: avgPower,
                maxPower: maxPower,
                elevationGainMeters: elevationGain,
                elevationLossMeters: elevationLoss,
                laps: laps,
                splits: splits,
                route: route,
                timeSeries: timeSeriesResult.series
            ))
        }
        return results
    }

    // MARK: - Workout Granular Helpers

    /// Metadata keys carrying Workout Effort. Namespaced so they cannot collide with Apple's own
    /// `HKMetadataKey*` names; the values are plain numbers on Apple's 1–10 effort scale.
    static let workoutEffortMetadataKey = "healthmd.workout_effort_score"
    static let estimatedWorkoutEffortMetadataKey = "healthmd.estimated_workout_effort_score"

    /// Adds the scores that exist; a missing sample adds nothing (never 0).
    static func addWorkoutEffort(effort: Double?, estimated: Double?, to metadata: inout [String: String]) {
        if let effort { metadata[workoutEffortMetadataKey] = serializedMetadataValue(NSNumber(value: effort)) }
        if let estimated { metadata[estimatedWorkoutEffortMetadataKey] = serializedMetadataValue(NSNumber(value: estimated)) }
    }

    /// Latest Workout Effort sample of `identifier` related to `workout`, on
    /// Apple's 1–10 effort scale. Nil when no sample exists (never 0).
    @available(iOS 18.0, macOS 15.0, watchOS 11.0, *)
    private func queryWorkoutEffort(identifier: HKQuantityTypeIdentifier, workout: HKWorkout) async throws -> Double? {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return nil }
        let related = HKQuery.predicateForWorkoutEffortSamplesRelated(workout: workout, activity: nil)
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: related)],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        )
        let samples = try await executeHealthKitQuery(
            operation: "queryWorkoutEffort",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        return samples.first?.quantity.doubleValue(for: .appleEffortScore())
    }

    /// Reads manual HKWorkoutEvents of type .lap off the workout.
    ///
    /// HealthKit can also attach `.segment` events for auto-distance splits;
    /// those often overlap manual/route-derived splits and can double-count a
    /// workout in Markdown tables. Health.md derives auto splits separately from
    /// the route, so `WorkoutLap` is reserved for true lap events.
    ///
    /// Distance is summed from the supplied `distanceSamples` (matches Apple
    /// Health). Falls back to `HKMetadataKeyAverageSpeed × duration` when no
    /// distance samples cover the lap, which some third-party apps populate.
    private func extractLaps(from workout: HKWorkout, distanceSamples: [QuantitySampleValue]) -> [WorkoutLap] {
        guard let events = workout.workoutEvents, !events.isEmpty else { return [] }
        var laps: [WorkoutLap] = []
        for event in events where event.type == .lap {
            let interval = event.dateInterval
            let sampledDistance = lapDistance(samples: distanceSamples,
                                              from: interval.start,
                                              to: interval.end)
            let metadataDistance = (event.metadata?[HKMetadataKeyAverageSpeed] as? HKQuantity)
                .map { $0.doubleValue(for: HKUnit.meter().unitDivided(by: .second())) * interval.duration }
            laps.append(WorkoutLap(
                startDate: interval.start,
                endDate: interval.end,
                duration: interval.duration,
                distanceMeters: sampledDistance ?? metadataDistance
            ))
        }
        return laps
    }

    /// HK distance identifier for a workout activity type, or nil for activities
    /// that don't track distance (yoga, strength training, etc.).
    private func distanceIdentifier(for activity: HKWorkoutActivityType) -> HKQuantityTypeIdentifier? {
        switch activity {
        case .running, .walking, .hiking:
            return .distanceWalkingRunning
        case .cycling:
            return .distanceCycling
        case .swimming:
            return .distanceSwimming
        case .wheelchairWalkPace, .wheelchairRunPace:
            return .distanceWheelchair
        default:
            return nil
        }
    }

    /// Sums the portion of distance samples overlapping `[lapStart, lapEnd]`,
    /// pro-rating samples that straddle the boundary. Returns nil when no
    /// sample covers the lap, so callers can fall back to other sources.
    private func lapDistance(samples: [QuantitySampleValue], from lapStart: Date, to lapEnd: Date) -> Double? {
        guard lapEnd > lapStart else { return nil }
        var total = 0.0
        var matched = false
        for s in samples {
            let overlapStart = max(s.startDate, lapStart)
            let overlapEnd = min(s.endDate, lapEnd)
            let overlap = overlapEnd.timeIntervalSince(overlapStart)
            if overlap > 0 {
                let sampleDuration = s.endDate.timeIntervalSince(s.startDate)
                guard sampleDuration > 0 else { continue }
                total += s.value * (overlap / sampleDuration)
                matched = true
            } else if s.startDate == s.endDate, s.startDate >= lapStart, s.startDate <= lapEnd {
                // Instantaneous sample sitting inside the lap window.
                total += s.value
                matched = true
            }
        }
        return matched ? total : nil
    }

    /// Returns total ascent in meters by summing positive altitude deltas
    /// across the route. Returns nil when fewer than two altitudes exist.
    private func computeElevationGain(from route: [RoutePoint]) -> Double? {
        let altitudes = route.compactMap(\.altitudeMeters)
        guard altitudes.count >= 2 else { return nil }
        var gain = 0.0
        for i in 1..<altitudes.count {
            let delta = altitudes[i] - altitudes[i - 1]
            if delta > 0 { gain += delta }
        }
        return gain
    }

    /// Reads ascent/descent from HKWorkout metadata as a fallback when the route
    /// is unavailable. Apple Watch populates these for outdoor workouts.
    private func metadataElevation(_ workout: HKWorkout, key: String) -> Double? {
        guard let q = workout.metadata?[key] as? HKQuantity else { return nil }
        return q.doubleValue(for: .meter())
    }

    /// Reads whether the workout was performed indoors. Apple uses this metadata
    /// to distinguish Indoor Walk/Run from Outdoor Walk/Run while the activity
    /// type remains simply `.walking` or `.running`.
    private func metadataIndoor(_ workout: HKWorkout) -> Bool? {
        if let value = workout.metadata?[HKMetadataKeyIndoorWorkout] as? NSNumber {
            return value.boolValue
        }
        if let value = workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool {
            return value
        }
        return nil
    }

    /// Serializes arbitrary HKWorkout metadata into stable string values so JSON
    /// export can preserve keys beyond Health.md's first-class workout fields.
    private static func serializedMetadata(_ metadata: [String: Any]?) -> [String: String] {
        guard let metadata else { return [:] }
        var result: [String: String] = [:]
        for (key, value) in metadata {
            result[key] = serializedMetadataValue(value)
        }
        return result
    }

    private static func serializedMetadataValue(_ value: Any) -> String {
        switch value {
        case let bool as Bool:
            return bool ? "true" : "false"
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return number.boolValue ? "true" : "false"
            }
            return number.stringValue
        case let string as String:
            return string
        case let date as Date:
            return ISO8601DateFormatter().string(from: date)
        case let quantity as HKQuantity:
            return quantity.description
        case let url as URL:
            return url.absoluteString
        case let values as [Any]:
            return values.map { serializedMetadataValue($0) }.joined(separator: ", ")
        default:
            return String(describing: value)
        }
    }

    // MARK: - Lossless Typed Metadata

    /// Converts every metadata entry recursively without treating an unknown
    /// object as an ordinary string. `sampleQuantityUnit` is used only for the
    /// documented session-estimate key, whose unit follows its parent sample.
    static func typedMetadata(
        _ metadata: [String: Any]?,
        sampleQuantityUnit: HKUnit? = nil
    ) -> [String: HealthKitMetadataValue] {
        guard let metadata else { return [:] }
        var converted: [String: HealthKitMetadataValue] = [:]
        converted.reserveCapacity(metadata.count)
        for (key, value) in metadata {
            converted[key] = typedMetadataValue(
                value,
                canonicalQuantityUnit: canonicalMetadataQuantityUnit(
                    for: key,
                    sampleQuantityUnit: sampleQuantityUnit
                )
            )
        }
        return converted
    }

    private static func typedMetadataValue(
        _ value: Any,
        canonicalQuantityUnit: HKUnit?
    ) -> HealthKitMetadataValue {
        if value is NSNull {
            return .null
        }

        // Swift Bool bridges to the CFBoolean NSNumber singleton. Check that
        // identity before inspecting objCType because CFBoolean reports "c".
        if let number = value as? NSNumber,
           CFGetTypeID(number) == CFBooleanGetTypeID() {
            return .bool(number.boolValue)
        }

        if let number = value as? NSNumber {
            let encoding = String(cString: number.objCType)
            switch encoding {
            case "c", "s", "i", "l", "q":
                return .signedInteger(number.int64Value)
            case "C", "S", "I", "L", "Q":
                return .unsignedInteger(number.uint64Value)
            case "B":
                return .bool(number.boolValue)
            case "f", "d", "D":
                let converted = number.doubleValue
                guard converted.isFinite else {
                    return .unsupported(
                        typeName: String(reflecting: type(of: value)),
                        description: String(describing: value)
                    )
                }
                return .floatingPoint(converted)
            default:
                return .unsupported(
                    typeName: String(reflecting: type(of: value)),
                    description: String(describing: value)
                )
            }
        }

        switch value {
        case let string as String:
            return .string(string)
        case let date as Date:
            return .date(date)
        case let data as Data:
            return .data(data)
        case let url as URL:
            return .url(url)
        case let quantity as HKQuantity:
            let rawDescription = quantity.description
            guard let canonicalQuantityUnit,
                  quantity.is(compatibleWith: canonicalQuantityUnit) else {
                return .quantity(HealthKitMetadataQuantity(rawDescription: rawDescription))
            }
            let converted = quantity.doubleValue(for: canonicalQuantityUnit)
            guard converted.isFinite else {
                return .quantity(HealthKitMetadataQuantity(rawDescription: rawDescription))
            }
            return .quantity(HealthKitMetadataQuantity(
                value: converted,
                unit: canonicalQuantityUnit.unitString,
                rawDescription: rawDescription
            ))
        case let values as [Any]:
            return .array(values.map {
                typedMetadataValue($0, canonicalQuantityUnit: nil)
            })
        case let dictionary as [String: Any]:
            return .dictionary(typedMetadata(dictionary))
        default:
            return .unsupported(
                typeName: String(reflecting: type(of: value)),
                description: String(describing: value)
            )
        }
    }

    private static func canonicalMetadataQuantityUnit(
        for key: String,
        sampleQuantityUnit: HKUnit?
    ) -> HKUnit? {
        switch key {
        case HKMetadataKeySessionEstimate:
            return sampleQuantityUnit
        case HKMetadataKeyHeartRateRecoveryActivityDuration,
             HKMetadataKeyFitnessMachineDuration,
             HKMetadataKeyAudioExposureDuration:
            return .second()
        case HKMetadataKeyHeartRateRecoveryMaxObservedRecoveryHeartRate,
             HKMetadataKeyHeartRateEventThreshold:
            return HKUnit.count().unitDivided(by: .minute())
        case HKMetadataKeyWeatherTemperature:
            return .degreeCelsius()
        case HKMetadataKeyWeatherHumidity,
             HKMetadataKeyAlpineSlopeGrade:
            return .percent()
        case HKMetadataKeyLapLength,
             HKMetadataKeyElevationAscended,
             HKMetadataKeyElevationDescended,
             HKMetadataKeyIndoorBikeDistance,
             HKMetadataKeyCrossTrainerDistance:
            return .meter()
        case HKMetadataKeyAverageSpeed,
             HKMetadataKeyMaximumSpeed:
            return HKUnit.meter().unitDivided(by: .second())
        case HKMetadataKeyAverageMETs:
            return HKUnit(from: "kcal/hr·kg")
        case HKMetadataKeyAudioExposureLevel,
             HKMetadataKeyHeadphoneGain:
            return .decibelAWeightedSoundPressureLevel()
        case HKMetadataKeyBarometricPressure:
            return HKUnit(from: "Pa")
        case HKMetadataKeyVO2MaxValue,
             HKMetadataKeyLowCardioFitnessEventThreshold:
            return HKUnits.vo2Max
        case HKMetadataKeyMaximumLightIntensity:
            return HKUnit(from: "lx")
        default:
            return nil
        }
    }

    /// Fetches all CLLocations associated with a workout via HKWorkoutRoute.
    /// Returns RoutePoints sorted by timestamp. Returns empty array if no route.
    private func fetchRoute(for workout: HKWorkout) async throws -> [RoutePoint] {
        let routeType = HKSeriesType.workoutRoute()
        let predicate = HKQuery.predicateForObjects(from: workout)
        let routeDescriptor = HKSampleQueryDescriptor(
            predicates: [.sample(type: routeType, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let routes = try await executeHealthKitQuery(
            operation: "queryWorkoutRoutes",
            typeIdentifier: routeType.identifier
        ) {
            try await routeDescriptor.result(for: self.store)
        }.compactMap { $0 as? HKWorkoutRoute }
        var points: [RoutePoint] = []
        for route in routes {
            let locations = try await locations(for: route)
            for loc in locations {
                points.append(RoutePoint(
                    timestamp: loc.timestamp,
                    latitude: loc.coordinate.latitude,
                    longitude: loc.coordinate.longitude,
                    altitudeMeters: loc.verticalAccuracy >= 0 ? loc.altitude : nil,
                    speedMps: loc.speed >= 0 ? loc.speed : nil,
                    courseDegrees: loc.course >= 0 ? loc.course : nil,
                    horizontalAccuracyMeters: loc.horizontalAccuracy >= 0 ? loc.horizontalAccuracy : nil
                ))
            }
        }
        return points
    }

    /// Bridges the callback-based HKWorkoutRouteQuery into async/await.
    func locations(for route: HKWorkoutRoute) async throws -> [CLLocation] {
        try await executeHealthKitQuery(
            operation: "queryWorkoutRouteLocations",
            typeIdentifier: route.sampleType.identifier
        ) {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<[CLLocation], Error>) in
                var collected: [CLLocation] = []
                let query = HKWorkoutRouteQuery(route: route) { _, batch, done, error in
                    if let error = error {
                        cont.resume(throwing: error)
                        return
                    }
                    if let batch { collected.append(contentsOf: batch) }
                    if done { cont.resume(returning: collected) }
                }
                self.store.execute(query)
            }
        }
    }

    /// Derives auto-distance splits every 1 km from the route. Heart-rate
    /// averages reuse the workout's single full-series query instead of issuing
    /// an additional HealthKit statistics query for every split.
    private func deriveSplits(
        route: [RoutePoint],
        heartRateSamples: [WorkoutHeartRateInterval]
    ) -> [WorkoutSplit] {
        guard route.count >= 2 else { return [] }
        let splitDistance: Double = 1000.0  // meters; renderers handle unit display
        var splits: [WorkoutSplit] = []
        var lastSplitMeters: Double = 0
        var lastSplitTime: Date = route[0].timestamp
        var cumMeters: Double = 0
        var splitIndex = 1

        for i in 1..<route.count {
            let prev = route[i - 1]
            let curr = route[i]
            let prevLoc = CLLocation(latitude: prev.latitude, longitude: prev.longitude)
            let currLoc = CLLocation(latitude: curr.latitude, longitude: curr.longitude)
            cumMeters += currLoc.distance(from: prevLoc)
            while cumMeters - lastSplitMeters >= splitDistance {
                let splitEnd = curr.timestamp
                let avgHR = Self.discreteAverageHeartRate(
                    samples: heartRateSamples,
                    startDate: lastSplitTime,
                    endDate: splitEnd
                )
                splits.append(WorkoutSplit(
                    index: splitIndex,
                    startDate: lastSplitTime,
                    duration: splitEnd.timeIntervalSince(lastSplitTime),
                    distanceMeters: splitDistance,
                    avgHeartRate: avgHR
                ))
                splitIndex += 1
                lastSplitMeters += splitDistance
                lastSplitTime = splitEnd
            }
        }
        return splits
    }

    /// Reproduces `HKStatisticsOptions.discreteAverage` from the already-fetched
    /// workout samples. Overlapping aggregate samples contribute their complete
    /// discrete population, matching the non-strict split predicate used before
    /// split queries were consolidated.
    nonisolated static func discreteAverageHeartRate(
        samples: [WorkoutHeartRateInterval],
        startDate: Date,
        endDate: Date
    ) -> Double? {
        guard endDate >= startDate else { return nil }
        var weightedTotal = 0.0
        var totalCount = 0
        for sample in samples
            where sample.endDate >= startDate && sample.startDate <= endDate {
            let count = max(sample.count, 1)
            weightedTotal += sample.value * Double(count)
            totalCount += count
        }
        return totalCount == 0 ? nil : weightedTotal / Double(totalCount)
    }

    /// Fetches per-sample time-series for HR + activity-relevant form metrics.
    /// Currently uses HKSampleQuery (one sample per HK record); upgrading to
    /// HKQuantitySeriesSampleQuery would expose beat-to-beat HR data when
    /// available.
    private func fetchTimeSeries(
        for workout: HKWorkout,
        route: [RoutePoint]
    ) async throws -> WorkoutTimeSeriesFetchResult {
        let predicate = HKQuery.predicateForObjects(from: workout)

        @Sendable
        func safeSamples(
            _ context: String,
            identifier: HKQuantityTypeIdentifier,
            unit: HKUnit
        ) async throws -> [TimeSeriesSample] {
            do {
                return try await fetchSamples(identifier, predicate: predicate, unit: unit)
            } catch {
                if error is CancellationError ||
                    HealthKitQueryExecutionError.isExecutionFailure(error) {
                    throw error
                }
                let nsError = error as NSError
                Self.logger.warning("HealthKit workout time-series fetch failed context=\(context, privacy: .public) error_domain=\(nsError.domain, privacy: .public) error_code=\(nsError.code)")
                return []
            }
        }

        @Sendable
        func safeHeartRateSamples() async throws -> WorkoutHeartRateFetchResult {
            do {
                return try await fetchHeartRateSamples(predicate: predicate)
            } catch {
                if error is CancellationError ||
                    HealthKitQueryExecutionError.isExecutionFailure(error) {
                    throw error
                }
                let nsError = error as NSError
                Self.logger.warning("HealthKit workout time-series fetch failed context=heart_rate error_domain=\(nsError.domain, privacy: .public) error_code=\(nsError.code)")
                return .empty
            }
        }

        let altitude = altitudeSeries(from: route)
        async let heartRate = safeHeartRateSamples()

        switch workout.workoutActivityType {
        case .running:
            async let speed = safeSamples(
                "running speed",
                identifier: .runningSpeed,
                unit: HKUnit.meter().unitDivided(by: .second())
            )
            async let power = safeSamples("running power", identifier: .runningPower, unit: .watt())
            async let stride = safeSamples("running stride length", identifier: .runningStrideLength, unit: .meter())
            async let gct = safeSamples(
                "running ground contact time",
                identifier: .runningGroundContactTime,
                unit: HKUnit.secondUnit(with: .milli)
            )
            async let vertOsc = safeSamples(
                "running vertical oscillation",
                identifier: .runningVerticalOscillation,
                unit: .meterUnit(with: .centi)
            )
            let heartRate = try await heartRate
            return WorkoutTimeSeriesFetchResult(
                series: WorkoutTimeSeries(
                    heartRate: heartRate.series,
                    speed: try await speed,
                    power: try await power,
                    cadence: [],   // running cadence is derived from steps; not available as a time-series natively
                    strideLength: try await stride,
                    groundContactTime: try await gct,
                    verticalOscillation: try await vertOsc,
                    altitude: altitude
                ),
                heartRateIntervals: heartRate.intervals
            )
        case .cycling:
            async let speed = safeSamples(
                "cycling speed",
                identifier: .cyclingSpeed,
                unit: HKUnit.meter().unitDivided(by: .second())
            )
            async let power = safeSamples("cycling power", identifier: .cyclingPower, unit: .watt())
            async let cadence = safeSamples(
                "cycling cadence",
                identifier: .cyclingCadence,
                unit: HKUnit.count().unitDivided(by: .minute())
            )
            let heartRate = try await heartRate
            return WorkoutTimeSeriesFetchResult(
                series: WorkoutTimeSeries(
                    heartRate: heartRate.series,
                    speed: try await speed,
                    power: try await power,
                    cadence: try await cadence,
                    altitude: altitude
                ),
                heartRateIntervals: heartRate.intervals
            )
        default:
            let heartRate = try await heartRate
            return WorkoutTimeSeriesFetchResult(
                series: WorkoutTimeSeries(
                    heartRate: heartRate.series,
                    altitude: altitude
                ),
                heartRateIntervals: heartRate.intervals
            )
        }
    }

    private func fetchHeartRateSamples(
        predicate: NSPredicate?
    ) async throws -> WorkoutHeartRateFetchResult {
        guard let type = HKQuantityType.quantityType(forIdentifier: .heartRate) else {
            return .empty
        }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: predicate)],
            sortDescriptors: [
                SortDescriptor(\.startDate, order: .forward),
                SortDescriptor(\.endDate, order: .forward)
            ]
        )
        let unit = HKUnit.count().unitDivided(by: .minute())
        let samples = try await executeHealthKitQuery(
            operation: "queryWorkoutHeartRateSamples",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        return WorkoutHeartRateFetchResult(
            series: samples.map {
                TimeSeriesSample(
                    timestamp: $0.startDate,
                    value: $0.quantity.doubleValue(for: unit),
                    metadata: Self.serializedMetadata($0.metadata)
                )
            },
            intervals: samples.map { sample in
                let discrete = sample as? HKDiscreteQuantitySample
                return WorkoutHeartRateInterval(
                    startDate: sample.startDate,
                    endDate: sample.endDate,
                    value: (discrete?.averageQuantity ?? sample.quantity).doubleValue(for: unit),
                    count: max(sample.count, 1)
                )
            }
        )
    }

    private func fetchSamples(_ identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?, unit: HKUnit) async throws -> [TimeSeriesSample] {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return [] }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let samples = try await executeHealthKitQuery(
            operation: "queryWorkoutTimeSeriesSamples",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        return samples.map {
            TimeSeriesSample(
                timestamp: $0.startDate,
                value: $0.quantity.doubleValue(for: unit),
                metadata: Self.serializedMetadata($0.metadata)
            )
        }
    }

    /// Per-sample altitude is encoded into HKWorkoutRoute CLLocation samples,
    /// so we re-extract it from the already-fetched route rather than issuing a
    /// second route query that can fail independently and drop other series.
    private func altitudeSeries(from route: [RoutePoint]) -> [TimeSeriesSample] {
        route.compactMap { p in
            p.altitudeMeters.map { TimeSeriesSample(timestamp: p.timestamp, value: $0) }
        }
    }

    private func fetchHeartRateStats(for workout: HKWorkout) async throws -> (avg: Double?, max: Double?, min: Double?) {
        guard let hrType = HKQuantityType.quantityType(forIdentifier: .heartRate) else {
            return (nil, nil, nil)
        }
        let predicate = HKQuery.predicateForObjects(from: workout)
        let descriptor = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: hrType, predicate: predicate),
            options: [.discreteAverage, .discreteMax, .discreteMin]
        )
        let statistics = try await executeHealthKitQuery(
            operation: "queryWorkoutHeartRateStatistics",
            typeIdentifier: hrType.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        guard let result = statistics else { return (nil, nil, nil) }
        let bpm = HKUnit.count().unitDivided(by: .minute())
        return (
            avg: result.averageQuantity()?.doubleValue(for: bpm),
            max: result.maximumQuantity()?.doubleValue(for: bpm),
            min: result.minimumQuantity()?.doubleValue(for: bpm)
        )
    }

    // MARK: - Quantity Sample Queries

    func queryQuantitySamples(identifier: HKQuantityTypeIdentifier, predicate: NSPredicate?, ascending: Bool, limit: Int?) async throws -> [QuantitySampleValue] {
        guard let type = HKQuantityType.quantityType(forIdentifier: identifier) else { return [] }
        let order: SortOrder = ascending ? .forward : .reverse
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: predicate)],
            sortDescriptors: [
                SortDescriptor(\.startDate, order: order),
                SortDescriptor(\.endDate, order: order)
            ],
            limit: limit
        )
        let samples = try await executeHealthKitQuery(
            operation: "queryQuantitySamples",
            typeIdentifier: type.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        let u = unit(for: identifier)
        return samples.map {
            QuantitySampleValue(
                uuid: $0.uuid,
                value: $0.quantity.doubleValue(for: u),
                startDate: $0.startDate,
                endDate: $0.endDate,
                metadata: Self.serializedMetadata($0.metadata),
                sourceBundleIdentifier: $0.sourceRevision.source.bundleIdentifier,
                sourceName: $0.sourceRevision.source.name
            )
        }
    }

    // MARK: - Blood Pressure Correlation Queries

    func queryBloodPressureRecords(
        predicate: NSPredicate?,
        selectedMetricIDs: [String],
        limit: Int?
    ) async throws -> HealthKitCanonicalRecordQueryResult {
        guard let correlationType = HKObjectType.correlationType(forIdentifier: .bloodPressure) else {
            throw Self.unresolvedObjectTypeError(HealthKitRecordCatalog.bloodPressureCorrelationIdentifier)
        }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.correlation(type: correlationType, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)],
            limit: limit
        )
        let correlations = try await executeHealthKitQuery(
            operation: "queryBloodPressureRecords",
            typeIdentifier: correlationType.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        let unit = HKUnit.millimeterOfMercury()
        let quantitySamples = correlations.flatMap { correlation in
            correlation.objects.compactMap { $0 as? HKQuantitySample }
        }
        let series = await canonicalQuantitySeriesEnrichment(
            for: quantitySamples,
            canonicalUnitsBySampleUUID: Dictionary(
                uniqueKeysWithValues: quantitySamples.map { ($0.uuid, unit) }
            ),
            selectedMetricIDs: selectedMetricIDs
        )
        let records = correlations.flatMap {
            canonicalBloodPressureRecords(
                from: $0,
                selectedMetricIDs: selectedMetricIDs,
                seriesBySampleUUID: series.pointsBySampleUUID
            )
        }
        return HealthKitCanonicalRecordQueryResult(
            records: records,
            parentRecordCount: correlations.count,
            attachmentParents: correlations.flatMap { correlation in
                [HealthKitAttachmentParentReference(object: correlation)] +
                    correlation.objects.map { HealthKitAttachmentParentReference(object: $0) }
            },
            childQueryFailures: series.childQueryFailures,
            integrityWarnings: series.integrityWarnings
        )
    }

    /// Returns one correlation record and every contained systolic/diastolic
    /// quantity object. Components are not paired, deduplicated, or truncated.
    func canonicalBloodPressureRecords(
        from correlation: HKCorrelation,
        selectedMetricIDs: [String],
        seriesBySampleUUID: [UUID: [HealthKitQuantitySeriesPoint]] = [:]
    ) -> [HealthKitRecord] {
        let systolicIdentifier = HKQuantityTypeIdentifier.bloodPressureSystolic.rawValue
        let diastolicIdentifier = HKQuantityTypeIdentifier.bloodPressureDiastolic.rawValue
        let unit = HKUnit.millimeterOfMercury()
        let components: [(sample: HKQuantitySample, role: String)] = correlation.objects.compactMap { object in
            guard let sample = object as? HKQuantitySample else { return nil }
            switch sample.quantityType.identifier {
            case systolicIdentifier: return (sample, "systolic")
            case diastolicIdentifier: return (sample, "diastolic")
            default: return nil
            }
        }.sorted { lhs, rhs in
            if lhs.sample.startDate != rhs.sample.startDate {
                return lhs.sample.startDate < rhs.sample.startDate
            }
            if lhs.sample.endDate != rhs.sample.endDate {
                return lhs.sample.endDate < rhs.sample.endDate
            }
            return lhs.sample.uuid.uuidString < rhs.sample.uuid.uuidString
        }

        let correlationRelationships = components.map {
            HealthKitRecordRelationship(
                targetUUID: $0.sample.uuid,
                role: $0.role,
                kind: "component"
            )
        }
        let correlationRecord = HealthKitRecord(
            originalUUID: correlation.uuid,
            objectTypeIdentifier: correlation.correlationType.identifier,
            recordKind: .correlation,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            metricAttribution: HealthKitMetricAttribution(directMetricIDs: selectedMetricIDs),
            startDate: correlation.startDate,
            endDate: correlation.endDate,
            hasUndeterminedDuration: correlation.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: correlation.sourceRevision),
            device: Self.deviceProvenance(from: correlation.device),
            metadata: Self.typedMetadata(correlation.metadata),
            payload: .correlation(componentUUIDs: components.map { $0.sample.uuid }),
            relationships: correlationRelationships
        )

        let componentRecords = components.map { component in
            let base = canonicalQuantityRecord(
                from: component.sample,
                canonicalUnit: unit,
                selectedMetricIDs: selectedMetricIDs,
                series: seriesBySampleUUID[component.sample.uuid]
            )
            return HealthKitRecord(
                originalUUID: base.originalUUID,
                objectTypeIdentifier: base.objectTypeIdentifier,
                recordKind: base.recordKind,
                selectedMetricIDs: base.selectedMetricIDs,
                includedBecause: .relationshipDependency,
                metricAttribution: HealthKitMetricAttribution(
                    dependencyMetricIDs: selectedMetricIDs
                ),
                startDate: base.startDate,
                endDate: base.endDate,
                hasUndeterminedDuration: base.hasUndeterminedDuration,
                sourceRevision: base.sourceRevision,
                device: base.device,
                metadata: base.metadata,
                payload: base.payload,
                relationships: [HealthKitRecordRelationship(
                    targetUUID: correlation.uuid,
                    role: component.role,
                    kind: "parent"
                )]
            )
        }
        return [correlationRecord] + componentRecords
    }

    // MARK: - Food Correlation Queries

    func queryFoodRecords(
        predicate: NSPredicate?,
        selectedMetricIDs: [String],
        limit: Int?
    ) async throws -> HealthKitCanonicalRecordQueryResult {
        guard let correlationType = HKObjectType.correlationType(forIdentifier: .food) else {
            throw Self.unresolvedObjectTypeError(HealthKitRecordCatalog.foodCorrelationIdentifier)
        }
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.correlation(type: correlationType, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)]
        )
        let queriedCorrelations: [HKCorrelation] = try await executeHealthKitQuery(
            operation: "queryFoodRecords",
            typeIdentifier: correlationType.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        let selectedComponentIdentifiers = Set(selectedMetricIDs.compactMap {
            HealthKitRecordCatalog.primaryObjectTypeIdentifierByMetricID[$0]
        }).filter { $0.hasPrefix("HKQuantityTypeIdentifierDietary") }
        let selectedCorrelations = selectedComponentIdentifiers.isEmpty
            ? queriedCorrelations
            : queriedCorrelations.filter { correlation in
                correlation.objects.first { object in
                    selectedComponentIdentifiers.contains(object.sampleType.identifier)
                } != nil
            }
        let correlations = limit.map {
            Array(selectedCorrelations.prefix(max(0, $0)))
        } ?? selectedCorrelations
        let quantitySamples = correlations.flatMap { correlation in
            correlation.objects.compactMap { $0 as? HKQuantitySample }
        }
        let canonicalUnitsByUUID = Dictionary(uniqueKeysWithValues: quantitySamples.compactMap { sample in
            unitMap[HKQuantityTypeIdentifier(rawValue: sample.quantityType.identifier)].map {
                (sample.uuid, $0)
            }
        })
        let series = await canonicalQuantitySeriesEnrichment(
            for: quantitySamples,
            canonicalUnitsBySampleUUID: canonicalUnitsByUUID,
            selectedMetricIDs: selectedMetricIDs
        )
        let records = correlations.flatMap {
            canonicalFoodRecords(
                from: $0,
                selectedMetricIDs: selectedMetricIDs,
                seriesBySampleUUID: series.pointsBySampleUUID
            )
        }
        return HealthKitCanonicalRecordQueryResult(
            records: records,
            parentRecordCount: correlations.count,
            attachmentParents: correlations.flatMap { correlation in
                [HealthKitAttachmentParentReference(object: correlation)] +
                    correlation.objects.map { HealthKitAttachmentParentReference(object: $0) }
            },
            childQueryFailures: series.childQueryFailures,
            integrityWarnings: series.integrityWarnings
        )
    }

    /// Preserves the meal envelope and every public quantity/category component as its own HKObject.
    /// Component roles use the exact HealthKit type identifier so no nutrient/category is collapsed.
    func canonicalFoodRecords(
        from correlation: HKCorrelation,
        selectedMetricIDs: [String],
        seriesBySampleUUID: [UUID: [HealthKitQuantitySeriesPoint]] = [:]
    ) -> [HealthKitRecord] {
        let components = correlation.objects.compactMap { object -> HealthKitRecord? in
            let base: HealthKitRecord
            if let quantity = object as? HKQuantitySample {
                let identifier = HKQuantityTypeIdentifier(rawValue: quantity.quantityType.identifier)
                if let unit = unitMap[identifier] {
                    base = canonicalQuantityRecord(
                        from: quantity,
                        canonicalUnit: unit,
                        selectedMetricIDs: selectedMetricIDs,
                        series: seriesBySampleUUID[quantity.uuid]
                    )
                } else {
                    base = HealthKitRecord(
                        originalUUID: quantity.uuid,
                        objectTypeIdentifier: quantity.quantityType.identifier,
                        recordKind: .quantity,
                        selectedMetricIDs: selectedMetricIDs,
                        includedBecause: .relationshipDependency,
                        startDate: quantity.startDate,
                        endDate: quantity.endDate,
                        hasUndeterminedDuration: quantity.hasUndeterminedDuration,
                        sourceRevision: Self.sourceRevision(from: quantity.sourceRevision),
                        device: Self.deviceProvenance(from: quantity.device),
                        metadata: Self.typedMetadata(quantity.metadata),
                        payload: .structured(kind: "quantityWithPublicDescription", fields: [
                            "quantity": .quantity(HealthKitMetadataQuantity(
                                rawDescription: quantity.quantity.description
                            )),
                        ])
                    )
                }
            } else if let category = object as? HKCategorySample {
                base = canonicalCategoryRecord(
                    from: category,
                    selectedMetricIDs: selectedMetricIDs
                )
            } else {
                return nil
            }
            return HealthKitRecord(
                originalUUID: base.originalUUID,
                objectTypeIdentifier: base.objectTypeIdentifier,
                recordKind: base.recordKind,
                selectedMetricIDs: base.selectedMetricIDs,
                includedBecause: .relationshipDependency,
                metricAttribution: HealthKitMetricAttribution(
                    dependencyMetricIDs: selectedMetricIDs
                ),
                startDate: base.startDate,
                endDate: base.endDate,
                hasUndeterminedDuration: base.hasUndeterminedDuration,
                sourceRevision: base.sourceRevision,
                device: base.device,
                metadata: base.metadata,
                payload: base.payload,
                relationships: [HealthKitRecordRelationship(
                    targetUUID: correlation.uuid,
                    role: base.objectTypeIdentifier,
                    kind: "parent"
                )]
            )
        }.sorted { lhs, rhs in
            if lhs.startDate != rhs.startDate { return lhs.startDate < rhs.startDate }
            if lhs.endDate != rhs.endDate { return lhs.endDate < rhs.endDate }
            if lhs.objectTypeIdentifier != rhs.objectTypeIdentifier {
                return lhs.objectTypeIdentifier < rhs.objectTypeIdentifier
            }
            return lhs.originalUUID.uuidString < rhs.originalUUID.uuidString
        }

        let parent = HealthKitRecord(
            originalUUID: correlation.uuid,
            objectTypeIdentifier: correlation.correlationType.identifier,
            recordKind: .correlation,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            metricAttribution: HealthKitMetricAttribution(directMetricIDs: selectedMetricIDs),
            startDate: correlation.startDate,
            endDate: correlation.endDate,
            hasUndeterminedDuration: correlation.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: correlation.sourceRevision),
            device: Self.deviceProvenance(from: correlation.device),
            metadata: Self.typedMetadata(correlation.metadata),
            payload: .correlation(componentUUIDs: components.map(\.originalUUID)),
            relationships: components.map {
                HealthKitRecordRelationship(
                    targetUUID: $0.originalUUID,
                    role: $0.objectTypeIdentifier,
                    kind: "component"
                )
            }
        )
        return [parent] + components
    }

    func queryBloodPressureSamples(
        predicate: NSPredicate?,
        ascending: Bool,
        limit: Int?
    ) async throws -> [BloodPressureSampleValue] {
        guard let correlationType = HKObjectType.correlationType(forIdentifier: .bloodPressure),
              let systolicType = HKQuantityType.quantityType(forIdentifier: .bloodPressureSystolic),
              let diastolicType = HKQuantityType.quantityType(forIdentifier: .bloodPressureDiastolic) else {
            return []
        }

        // `limit` applies to the merged result, so the sources are queried without one.
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.correlation(type: correlationType, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .forward)],
            limit: nil
        )
        let correlations = try await executeHealthKitQuery(
            operation: "queryBloodPressureSamples",
            typeIdentifier: correlationType.identifier
        ) {
            try await descriptor.result(for: self.store)
        }
        let unit = HKUnit.millimeterOfMercury()

        var componentUUIDs = Set<UUID>()
        var results: [BloodPressureSampleValue] = correlations.compactMap { correlation in
            guard let systolic = correlation.objects(for: systolicType)
                .compactMap({ $0 as? HKQuantitySample })
                .first,
                  let diastolic = correlation.objects(for: diastolicType)
                .compactMap({ $0 as? HKQuantitySample })
                .first else {
                return nil
            }
            componentUUIDs.insert(systolic.uuid)
            componentUUIDs.insert(diastolic.uuid)

            return BloodPressureSampleValue(
                correlationUUID: correlation.uuid,
                systolic: systolic.quantity.doubleValue(for: unit),
                diastolic: diastolic.quantity.doubleValue(for: unit),
                startDate: correlation.startDate,
                endDate: correlation.endDate,
                sourceRevision: Self.sourceRevision(from: correlation.sourceRevision),
                device: Self.deviceProvenance(from: correlation.device),
                metadata: Self.serializedMetadata(correlation.metadata)
            )
        }

        // Standalone systolic/diastolic samples (no correlation), e.g. from OMRON.
        func standalone(_ type: HKQuantityType) async throws -> [StandaloneBloodPressureComponent] {
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.quantitySample(type: type, predicate: predicate)],
                sortDescriptors: [SortDescriptor(\.startDate, order: .forward)],
                limit: nil
            )
            let samples = try await executeHealthKitQuery(
                operation: "queryBloodPressureSamples",
                typeIdentifier: type.identifier
            ) {
                try await descriptor.result(for: self.store)
            }
            return samples.filter { !componentUUIDs.contains($0.uuid) }.map {
                StandaloneBloodPressureComponent(
                    value: $0.quantity.doubleValue(for: unit),
                    startDate: $0.startDate,
                    endDate: $0.endDate,
                    sourceRevision: Self.sourceRevision(from: $0.sourceRevision),
                    device: Self.deviceProvenance(from: $0.device),
                    metadata: Self.serializedMetadata($0.metadata)
                )
            }
        }
        results += BloodPressureSampleValue.pairStandalone(
            systolic: try await standalone(systolicType),
            diastolic: try await standalone(diastolicType)
        )
        return BloodPressureSampleValue.ordered(results, ascending: ascending, limit: limit)
    }

    // MARK: - State of Mind Queries (iOS 18+)

    func queryStateOfMindRecords(
        predicate: NSPredicate?,
        selectedMetricIDs: [String],
        limit: Int?
    ) async throws -> HealthKitCanonicalRecordQueryResult {
        if #available(iOS 18.0, macOS 15.0, *) {
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.stateOfMind(predicate)],
                sortDescriptors: [SortDescriptor(\.startDate, order: .forward)],
                limit: limit
            )
            let samples = try await canonicalQueryLimiter.withPermit {
                try await executeHealthKitQuery(
                    operation: "queryStateOfMindRecords",
                    typeIdentifier: HealthKitRecordCatalog.stateOfMindIdentifier
                ) {
                    try await descriptor.result(for: self.store)
                }
            }
            return HealthKitCanonicalRecordQueryResult(
                records: samples.map {
                    canonicalStateOfMindRecord(from: $0, selectedMetricIDs: selectedMetricIDs)
                },
                attachmentParents: samples.map { HealthKitAttachmentParentReference(object: $0) }
            )
        }
        return HealthKitCanonicalRecordQueryResult()
    }

    @available(iOS 18.0, macOS 15.0, *)
    func canonicalStateOfMindRecord(
        from sample: HKStateOfMind,
        selectedMetricIDs: [String]
    ) -> HealthKitRecord {
        let kind = Self.enumMetadata(
            rawValue: sample.kind.rawValue,
            symbolicValue: Self.symbolicName(from: Self.mapStateOfMindKind(sample.kind))
        )
        let classification = Self.enumMetadata(
            rawValue: sample.valenceClassification.rawValue,
            symbolicValue: Self.symbolicName(
                from: Self.mapStateOfMindValenceClassification(sample.valenceClassification)
            )
        )
        let labels = sample.labels.map {
            Self.enumMetadata(
                rawValue: $0.rawValue,
                symbolicValue: Self.symbolicName(from: Self.mapStateOfMindLabel($0))
            )
        }
        let associations = sample.associations.map {
            Self.enumMetadata(
                rawValue: $0.rawValue,
                symbolicValue: Self.symbolicName(from: Self.mapStateOfMindAssociation($0))
            )
        }
        return HealthKitRecord(
            originalUUID: sample.uuid,
            objectTypeIdentifier: sample.sampleType.identifier,
            recordKind: .stateOfMind,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            startDate: sample.startDate,
            endDate: sample.endDate,
            hasUndeterminedDuration: sample.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: sample.sourceRevision),
            device: Self.deviceProvenance(from: sample.device),
            metadata: Self.typedMetadata(sample.metadata),
            payload: .structured(kind: "stateOfMind", fields: [
                "kind": kind,
                "valence": .floatingPoint(sample.valence),
                "valenceClassification": classification,
                "labels": .array(labels),
                "associations": .array(associations),
            ])
        )
    }

    func queryStateOfMind(predicate: NSPredicate?) async throws -> [StateOfMindSampleValue] {
        if #available(iOS 18.0, macOS 15.0, *) {
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.stateOfMind(predicate)],
                sortDescriptors: [SortDescriptor(\.startDate)]
            )
            let samples = try await executeHealthKitQuery(
                operation: "queryStateOfMind",
                typeIdentifier: HealthKitRecordCatalog.stateOfMindIdentifier
            ) {
                try await descriptor.result(for: self.store)
            }
            return samples.map { sample in
                StateOfMindSampleValue(
                    uuid: sample.uuid,
                    kind: Self.mapStateOfMindKind(sample.kind) ?? "Unknown",
                    valence: sample.valence,
                    labels: sample.labels.map { Self.mapStateOfMindLabel($0) ?? "Unknown" },
                    associations: sample.associations.map { Self.mapStateOfMindAssociation($0) ?? "Unknown" },
                    startDate: sample.startDate,
                    endDate: sample.endDate,
                    sourceRevision: Self.sourceRevision(from: sample.sourceRevision),
                    device: Self.deviceProvenance(from: sample.device),
                    metadata: Self.serializedMetadata(sample.metadata)
                )
            }
        } else {
            return []
        }
    }

    // MARK: - Medication Queries (iOS/macOS 26+)

    func requestMedicationAuthorization() async throws {
        if #available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *) {
            try await store.requestPerObjectReadAuthorization(for: .userAnnotatedMedicationType(), predicate: nil)
        }
    }

    func queryMedications() async throws -> [MedicationValue] {
        if #available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *) {
            let descriptor = HKUserAnnotatedMedicationQueryDescriptor()
            let medications = try await executeHealthKitQuery(
                operation: "queryMedications",
                typeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier
            ) {
                try await descriptor.result(for: self.store)
            }
            return medications.map { medicationValue(from: $0) }
        }
        return []
    }

    func queryMedicationDoseEventRecords(
        predicate: NSPredicate?,
        interval: HealthKitQueryInterval,
        selectedMetricIDs: [String],
        includeInventory: Bool,
        limit: Int?
    ) async throws -> HealthKitMedicationRecordQueryResult {
        if #available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *) {
            let samplePredicate = HKSamplePredicate.sample(
                type: .medicationDoseEventType(),
                predicate: predicate
            )
            let descriptor = HKSampleQueryDescriptor(
                predicates: [samplePredicate],
                sortDescriptors: [SortDescriptor(\HKSample.startDate, order: .forward)],
                limit: limit
            )

            let sampleOutcome: MedicationSiblingQueryOutcome<[HKMedicationDoseEvent]>
            do {
                let values = try await canonicalQueryLimiter.withPermit {
                    try await executeHealthKitQuery(
                        operation: "queryMedicationDoseEventRecords",
                        typeIdentifier: HealthKitRecordCatalog.medicationDoseEventIdentifier
                    ) {
                        try await descriptor.result(for: self.store)
                    }
                }.compactMap { $0 as? HKMedicationDoseEvent }
                sampleOutcome = .success(values)
            } catch {
                sampleOutcome = .failure(
                    status: Self.isCancellationError(error) ? .cancelled : .failure,
                    error: HealthKitQueryError(error: error as NSError, isRecoverable: true)
                )
            }

            let medicationOutcome: MedicationSiblingQueryOutcome<[(HKHealthConceptIdentifier, MedicationValue)]>?
            if includeInventory {
                do {
                    let medications = try await canonicalQueryLimiter.withPermit {
                        try await executeHealthKitQuery(
                            operation: "queryMedicationInventory",
                            typeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier
                        ) {
                            try await HKUserAnnotatedMedicationQueryDescriptor().result(for: self.store)
                        }
                    }
                    let values = medications.map {
                        ($0.medication.identifier, medicationValue(from: $0))
                    }
                    medicationOutcome = .success(values)
                } catch {
                    medicationOutcome = .failure(
                        status: Self.isCancellationError(error) ? .cancelled : .failure,
                        error: HealthKitQueryError(error: error as NSError, isRecoverable: true)
                    )
                }
            } else {
                medicationOutcome = nil
            }
            var samples: [HKMedicationDoseEvent] = []
            var medicationPairs: [(HKHealthConceptIdentifier, MedicationValue)] = []
            var childResults: [HealthKitQueryResult] = []
            let attribution = HealthKitMetricAttribution(directMetricIDs: selectedMetricIDs)

            switch sampleOutcome {
            case .success(let values):
                samples = values
                childResults.append(HealthKitQueryResult(
                    identifier: "\(HealthKitRecordCatalog.medicationDoseEventIdentifier):doseEvents",
                    objectTypeIdentifier: HealthKitRecordCatalog.medicationDoseEventIdentifier,
                    operation: "queryMedicationDoseEvents",
                    metricIDs: selectedMetricIDs,
                    metricAttribution: attribution,
                    interval: interval,
                    status: .success,
                    recordCount: values.count
                ))
            case .failure(let status, let error):
                childResults.append(HealthKitQueryResult(
                    identifier: "\(HealthKitRecordCatalog.medicationDoseEventIdentifier):doseEvents",
                    objectTypeIdentifier: HealthKitRecordCatalog.medicationDoseEventIdentifier,
                    operation: "queryMedicationDoseEvents",
                    metricIDs: selectedMetricIDs,
                    metricAttribution: attribution,
                    interval: interval,
                    status: status,
                    recordCount: 0,
                    error: error
                ))
            }

            if let medicationOutcome {
                switch medicationOutcome {
                case .success(let values):
                    medicationPairs = values
                    childResults.append(HealthKitQueryResult(
                        identifier: "\(HealthKitRecordCatalog.userAnnotatedMedicationIdentifier):inventory",
                        objectTypeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier,
                        operation: "queryMedicationInventory",
                        metricIDs: selectedMetricIDs,
                        metricAttribution: attribution,
                        interval: interval,
                        status: .success,
                        recordCount: values.count
                    ))
                case .failure(let status, let error):
                    childResults.append(HealthKitQueryResult(
                        identifier: "\(HealthKitRecordCatalog.userAnnotatedMedicationIdentifier):inventory",
                        objectTypeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier,
                        operation: "queryMedicationInventory",
                        metricIDs: selectedMetricIDs,
                        metricAttribution: attribution,
                        interval: interval,
                        status: status,
                        recordCount: 0,
                        error: error
                    ))
                }
            }

            let inventory = medicationPairs.map { _, medication in
                medicationInventoryRecord(from: medication, selectedMetricIDs: selectedMetricIDs)
            }
            let records = samples.map { sample in
                let matchingMedication = medicationPairs.first { conceptIdentifier, _ in
                    conceptIdentifier.isEqual(sample.medicationConceptIdentifier)
                }?.1
                return canonicalMedicationDoseEventRecord(
                    from: sample,
                    medication: matchingMedication,
                    selectedMetricIDs: selectedMetricIDs
                )
            }
            return HealthKitMedicationRecordQueryResult(
                records: records,
                inventoryRecords: inventory,
                attachmentParents: samples.map { HealthKitAttachmentParentReference(object: $0) },
                childQueryResults: childResults
            )
        }
        return HealthKitMedicationRecordQueryResult()
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private func canonicalMedicationDoseEventRecord(
        from sample: HKMedicationDoseEvent,
        medication: MedicationValue?,
        selectedMetricIDs: [String]
    ) -> HealthKitRecord {
        let fallbackIdentity = conceptIdentity(for: sample.medicationConceptIdentifier)
        let externalIdentifier = medication?.conceptIdentifier ?? fallbackIdentity.externalIdentifier
        let medicationName: String? = {
            guard let medication else { return nil }
            if let nickname = medication.nickname, !nickname.isEmpty { return nickname }
            return medication.displayName
        }()
        return HealthKitRecord(
            originalUUID: sample.uuid,
            objectTypeIdentifier: sample.sampleType.identifier,
            recordKind: .medicationDoseEvent,
            selectedMetricIDs: selectedMetricIDs,
            includedBecause: .selectedMetric,
            startDate: sample.startDate,
            endDate: sample.endDate,
            hasUndeterminedDuration: sample.hasUndeterminedDuration,
            sourceRevision: Self.sourceRevision(from: sample.sourceRevision),
            device: Self.deviceProvenance(from: sample.device),
            metadata: Self.typedMetadata(sample.metadata),
            payload: .structured(kind: "medicationDoseEvent", fields: [
                "medicationConceptIdentifier": .string(externalIdentifier),
                "medicationConceptIdentifierDomain": .string(
                    medication?.conceptDomain ?? fallbackIdentity.domain
                ),
                "medicationName": medicationName.map(HealthKitMetadataValue.string) ?? .null,
                "medicationIdentifierStability": .string(
                    medication?.identifierStability ?? fallbackIdentity.stability
                ),
                "startDate": .date(sample.startDate),
                "endDate": .date(sample.endDate),
                "scheduledDate": sample.scheduledDate.map(HealthKitMetadataValue.date) ?? .null,
                "doseQuantity": sample.doseQuantity.map(HealthKitMetadataValue.floatingPoint) ?? .null,
                "scheduledDoseQuantity": sample.scheduledDoseQuantity.map(HealthKitMetadataValue.floatingPoint) ?? .null,
                "unit": .string(sample.unit.unitString),
                "logStatus": Self.enumMetadata(
                    rawValue: sample.logStatus.rawValue,
                    symbolicValue: Self.medicationDoseStatusSymbol(sample.logStatus)
                ),
                "scheduleType": Self.enumMetadata(
                    rawValue: sample.scheduleType.rawValue,
                    symbolicValue: Self.medicationScheduleTypeSymbol(sample.scheduleType)
                ),
            ]),
            relationships: [HealthKitRecordRelationship(
                targetExternalIdentifier: externalIdentifier,
                role: "medication",
                kind: "medicationConcept"
            )]
        )
    }

    private func medicationInventoryRecord(
        from medication: MedicationValue,
        selectedMetricIDs: [String]
    ) -> HealthKitMedicationInventoryRecord {
        let codings = medication.relatedCodings.map { coding in
            HealthKitMetadataValue.dictionary([
                "system": .string(coding.system),
                "version": coding.version.map(HealthKitMetadataValue.string) ?? .null,
                "code": .string(coding.code),
            ])
        }
        return HealthKitMedicationInventoryRecord(
            externalIdentifier: medication.conceptIdentifier,
            objectTypeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier,
            selectedMetricIDs: selectedMetricIDs,
            displayName: medication.displayName,
            fields: [
                "conceptIdentifier": .string(medication.conceptIdentifier),
                "conceptIdentifierDomain": .string(medication.conceptDomain),
                "conceptIdentifierArchive": medication.conceptIdentifierArchive.map(HealthKitMetadataValue.data) ?? .null,
                "objectTypeIdentifier": .string(HealthKitRecordCatalog.userAnnotatedMedicationIdentifier),
                "displayName": .string(medication.displayName),
                "nickname": medication.nickname.map(HealthKitMetadataValue.string) ?? .null,
                "generalForm": .string(medication.generalForm),
                "isArchived": .bool(medication.isArchived),
                "hasSchedule": .bool(medication.hasSchedule),
                "relatedCodings": .array(codings),
                "identifierStability": .string(medication.identifierStability),
                "identifierStabilityNotes": .string(medication.identifierStabilityNotes),
            ]
        )
    }

    func queryMedicationDoseEvents(predicate: NSPredicate?, ascending: Bool, limit: Int?) async throws -> [MedicationDoseEventValue] {
        if #available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *) {
            let order: SortOrder = ascending ? .forward : .reverse
            let samplePredicate = HKSamplePredicate.sample(type: .medicationDoseEventType(), predicate: predicate)
            let descriptor = HKSampleQueryDescriptor(
                predicates: [samplePredicate],
                sortDescriptors: [SortDescriptor(\HKSample.startDate, order: order)],
                limit: limit
            )
            let samples = try await executeHealthKitQuery(
                operation: "queryMedicationDoseEvents",
                typeIdentifier: HealthKitRecordCatalog.medicationDoseEventIdentifier
            ) {
                try await descriptor.result(for: self.store)
            }.compactMap { $0 as? HKMedicationDoseEvent }

            // Fetch the authorized medications too so we can export human names and
            // stable best-effort IDs for dose events by comparing the private
            // HKHealthConceptIdentifier objects directly while still inside HealthKit.
            let medications = try await executeHealthKitQuery(
                operation: "queryMedicationsForDoseEvents",
                typeIdentifier: HealthKitRecordCatalog.userAnnotatedMedicationIdentifier
            ) {
                try await HKUserAnnotatedMedicationQueryDescriptor().result(for: self.store)
            }
            let medicationPairs = medications.map { ($0.medication.identifier, medicationValue(from: $0)) }

            return samples.map { sample in
                let matchingMedication = medicationPairs.first { conceptIdentifier, _ in
                    conceptIdentifier.isEqual(sample.medicationConceptIdentifier)
                }?.1
                let conceptIdentifier = matchingMedication?.conceptIdentifier ?? conceptIdentifierString(sample.medicationConceptIdentifier)

                return MedicationDoseEventValue(
                    uuid: sample.uuid,
                    medicationConceptIdentifier: conceptIdentifier,
                    medicationName: matchingMedication?.nickname?.isEmpty == false ? matchingMedication?.nickname : (matchingMedication?.displayName),
                    startDate: sample.startDate,
                    endDate: sample.endDate,
                    scheduledDate: sample.scheduledDate,
                    doseQuantity: sample.doseQuantity,
                    scheduledDoseQuantity: sample.scheduledDoseQuantity,
                    unit: sample.unit.unitString,
                    logStatus: Self.mapMedicationDoseStatus(sample.logStatus) ?? "unknown",
                    scheduleType: Self.mapMedicationScheduleType(sample.scheduleType) ?? "unknown",
                    metadata: Self.serializedMetadata(sample.metadata)
                )
            }
        }
        return []
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private func medicationValue(from annotatedMedication: HKUserAnnotatedMedication) -> MedicationValue {
        let medication = annotatedMedication.medication
        let relatedCodings = medication.relatedCodings.map {
            MedicationCodingValue(system: $0.system, version: $0.version, code: $0.code)
        }.sorted { lhs, rhs in
            if lhs.system != rhs.system { return lhs.system < rhs.system }
            return lhs.code < rhs.code
        }

        let identity = conceptIdentity(for: medication.identifier, codings: relatedCodings)
        return MedicationValue(
            conceptIdentifier: identity.externalIdentifier,
            conceptDomain: identity.domain,
            conceptIdentifierArchive: identity.archive,
            displayName: medication.displayText,
            nickname: annotatedMedication.nickname,
            generalForm: Self.mapMedicationGeneralForm(medication.generalForm),
            isArchived: annotatedMedication.isArchived,
            hasSchedule: annotatedMedication.hasSchedule,
            relatedCodings: relatedCodings,
            identifierStability: identity.stability,
            identifierStabilityNotes: identity.notes
        )
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private static func mapMedicationGeneralForm(_ form: HKMedicationGeneralForm) -> String {
        // Do not switch over `.capsule`, `.tablet`, etc. here. Those typed-enum
        // cases are imported as external HealthKit constants, which makes the
        // app binary contain strong references to macOS 26-only symbols. GitHub
        // Actions currently runs macOS tests on macOS 15, so dyld aborts before
        // tests can bootstrap if any of those constants are referenced directly.
        return normalizedHealthKitStringConstant(
            form.rawValue,
            droppingPrefix: "HKMedicationGeneralForm"
        )
    }

    private static func normalizedHealthKitStringConstant(_ rawValue: String, droppingPrefix prefix: String) -> String {
        var value = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix(prefix) {
            value = String(value.dropFirst(prefix.count))
        }

        let snakeCased = value
            .replacingOccurrences(
                of: "([a-z0-9])([A-Z])",
                with: "$1_$2",
                options: .regularExpression
            )
            .replacingOccurrences(
                of: "[^A-Za-z0-9]+",
                with: "_",
                options: .regularExpression
            )
            .trimmingCharacters(in: CharacterSet(charactersIn: "_"))
            .lowercased()

        return snakeCased.isEmpty ? "unknown" : snakeCased
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private func conceptIdentifierString(_ identifier: HKHealthConceptIdentifier, codings: [MedicationCodingValue] = []) -> String {
        conceptIdentity(for: identifier, codings: codings).externalIdentifier
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private func conceptIdentity(
        for identifier: HKHealthConceptIdentifier,
        codings: [MedicationCodingValue] = []
    ) -> (
        externalIdentifier: String,
        domain: String,
        archive: Data?,
        stability: String,
        notes: String
    ) {
        let domain = identifier.domain.rawValue
        let archivedIdentifier = try? NSKeyedArchiver.archivedData(
            withRootObject: identifier,
            requiringSecureCoding: true
        )
        let rxNormSystem = "http://www.nlm.nih.gov/research/umls/rxnorm"
        if let rxNorm = codings.first(where: { $0.system == rxNormSystem }) {
            return (
                "rxnorm:\(rxNorm.code)",
                domain,
                archivedIdentifier,
                "stable_clinical_coding",
                "Derived from the medication's RxNorm coding; the HealthKit concept domain and secure-coded identifier are retained separately."
            )
        }
        if let coding = codings.first {
            return (
                "\(coding.system):\(coding.code)",
                domain,
                archivedIdentifier,
                "stable_clinical_coding",
                "Derived from the medication's first available clinical coding; the HealthKit concept domain and secure-coded identifier are retained separately."
            )
        }
        if let archivedIdentifier {
            return (
                "healthkit.concept.sha256|\(domain)|\(ClinicalDocumentVisionHealthKitRecordMapper.sha256Hex(archivedIdentifier))",
                domain,
                archivedIdentifier,
                "secure_coded_healthkit_concept_identifier",
                "Derived from the public NSSecureCoding representation of HealthKit's opaque concept identifier; no string description is treated as identity."
            )
        }
        return (
            "healthkit.concept.unavailable|\(domain)",
            domain,
            nil,
            "unavailable_public_concept_serialization",
            "HealthKit exposed the concept domain but its opaque identifier could not be securely archived. The value is explicitly non-authoritative and no string description was used as identity."
        )
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private static func mapMedicationDoseStatus(_ status: HKMedicationDoseEvent.LogStatus) -> String? {
        switch status {
        case .taken: return "taken"
        case .skipped: return "skipped"
        case .snoozed: return "snoozed"
        case .notInteracted: return "not_interacted"
        case .notificationNotSent: return "notification_not_sent"
        case .notLogged: return "not_logged"
        @unknown default: return nil
        }
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private static func mapMedicationScheduleType(_ scheduleType: HKMedicationDoseEvent.ScheduleType) -> String? {
        switch scheduleType {
        case .asNeeded: return "as_needed"
        case .schedule: return "scheduled"
        @unknown default: return nil
        }
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private static func medicationDoseStatusSymbol(
        _ status: HKMedicationDoseEvent.LogStatus
    ) -> String? {
        switch status {
        case .taken: return "taken"
        case .skipped: return "skipped"
        case .snoozed: return "snoozed"
        case .notInteracted: return "notInteracted"
        case .notificationNotSent: return "notificationNotSent"
        case .notLogged: return "notLogged"
        @unknown default: return nil
        }
    }

    @available(iOS 26.0, macOS 26.0, macCatalyst 26.0, watchOS 26.0, visionOS 26.0, *)
    private static func medicationScheduleTypeSymbol(
        _ scheduleType: HKMedicationDoseEvent.ScheduleType
    ) -> String? {
        switch scheduleType {
        case .asNeeded: return "asNeeded"
        case .schedule: return "schedule"
        @unknown default: return nil
        }
    }

    private static func enumMetadata(
        rawValue: Int,
        symbolicValue: String?
    ) -> HealthKitMetadataValue {
        .dictionary([
            "rawValue": .signedInteger(Int64(rawValue)),
            "symbolicValue": symbolicValue.map(HealthKitMetadataValue.string) ?? .null,
        ])
    }

    private static func symbolicName(from displayName: String?) -> String? {
        guard let displayName else { return nil }
        let words = displayName.split(separator: " ")
        guard let first = words.first else { return nil }
        return first.lowercased() + words.dropFirst().map { word in
            word.prefix(1).uppercased() + word.dropFirst().lowercased()
        }.joined()
    }

    // MARK: - State of Mind Mapping Helpers

    @available(iOS 18.0, macOS 15.0, *)
    private static func mapStateOfMindKind(_ kind: HKStateOfMind.Kind) -> String? {
        switch kind {
        case .momentaryEmotion: return "Momentary Emotion"
        case .dailyMood:        return "Daily Mood"
        @unknown default:       return nil
        }
    }

    @available(iOS 18.0, macOS 15.0, *)
    private static func mapStateOfMindValenceClassification(
        _ classification: HKStateOfMind.ValenceClassification
    ) -> String? {
        switch classification {
        case .veryUnpleasant: return "Very Unpleasant"
        case .unpleasant: return "Unpleasant"
        case .slightlyUnpleasant: return "Slightly Unpleasant"
        case .neutral: return "Neutral"
        case .slightlyPleasant: return "Slightly Pleasant"
        case .pleasant: return "Pleasant"
        case .veryPleasant: return "Very Pleasant"
        @unknown default: return nil
        }
    }

    @available(iOS 18.0, macOS 15.0, *)
    private static func mapStateOfMindLabel(_ label: HKStateOfMind.Label) -> String? {
        switch label {
        case .amazed:        return "Amazed"
        case .amused:        return "Amused"
        case .annoyed:       return "Annoyed"
        case .angry:         return "Angry"
        case .anxious:       return "Anxious"
        case .ashamed:       return "Ashamed"
        case .brave:         return "Brave"
        case .calm:          return "Calm"
        case .confident:     return "Confident"
        case .content:       return "Content"
        case .disappointed:  return "Disappointed"
        case .discouraged:   return "Discouraged"
        case .disgusted:     return "Disgusted"
        case .drained:       return "Drained"
        case .embarrassed:   return "Embarrassed"
        case .excited:       return "Excited"
        case .frustrated:    return "Frustrated"
        case .grateful:      return "Grateful"
        case .guilty:        return "Guilty"
        case .happy:         return "Happy"
        case .hopeful:       return "Hopeful"
        case .hopeless:      return "Hopeless"
        case .indifferent:   return "Indifferent"
        case .irritated:     return "Irritated"
        case .jealous:       return "Jealous"
        case .joyful:        return "Joyful"
        case .lonely:        return "Lonely"
        case .overwhelmed:   return "Overwhelmed"
        case .passionate:    return "Passionate"
        case .peaceful:      return "Peaceful"
        case .proud:         return "Proud"
        case .relieved:      return "Relieved"
        case .sad:           return "Sad"
        case .satisfied:     return "Satisfied"
        case .scared:        return "Scared"
        case .stressed:      return "Stressed"
        case .surprised:     return "Surprised"
        case .worried:       return "Worried"
        @unknown default:    return nil
        }
    }

    @available(iOS 18.0, macOS 15.0, *)
    private static func mapStateOfMindAssociation(_ association: HKStateOfMind.Association) -> String? {
        switch association {
        case .community:      return "Community"
        case .currentEvents:  return "Current Events"
        case .dating:         return "Dating"
        case .education:      return "Education"
        case .family:         return "Family"
        case .fitness:        return "Fitness"
        case .friends:        return "Friends"
        case .health:         return "Health"
        case .hobbies:        return "Hobbies"
        case .identity:       return "Identity"
        case .money:          return "Money"
        case .partner:        return "Partner"
        case .selfCare:       return "Self Care"
        case .spirituality:   return "Spirituality"
        case .tasks:          return "Tasks"
        case .travel:         return "Travel"
        case .weather:        return "Weather"
        case .work:           return "Work"
        @unknown default:     return nil
        }
    }
}
