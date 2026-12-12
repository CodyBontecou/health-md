import XCTest
@testable import HealthMd

final class BloodPressureStandalonePairingTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_767_225_600) // synthetic fixed instant
    private let omron = HealthKitSourceRevision(name: "OMRON connect", bundleIdentifier: "example.omron")
    private let other = HealthKitSourceRevision(name: "Other BP", bundleIdentifier: "example.other")

    private func part(_ value: Double, at offset: TimeInterval, _ source: HealthKitSourceRevision?) -> StandaloneBloodPressureComponent {
        StandaloneBloodPressureComponent(
            value: value, startDate: t0.addingTimeInterval(offset), endDate: t0.addingTimeInterval(offset),
            sourceRevision: source, device: nil, metadata: [:]
        )
    }

    func testOmronStyleStandalonePairIsPaired() {
        let pairs = BloodPressureSampleValue.pairStandalone(
            systolic: [part(128, at: 0, omron)], diastolic: [part(82, at: 0, omron)]
        )
        XCTAssertEqual(pairs.count, 1)
        XCTAssertEqual(pairs[0].systolic, 128)
        XCTAssertEqual(pairs[0].diastolic, 82)
        XCTAssertEqual(pairs[0].startDate, t0)
        XCTAssertEqual(pairs[0].sourceRevision?.bundleIdentifier, "example.omron")
        XCTAssertNil(pairs[0].correlationUUID)
    }

    func testTwoSourcesAtSameTimestampAreNotCrossPaired() {
        let pairs = BloodPressureSampleValue.pairStandalone(
            systolic: [part(120, at: 0, omron), part(140, at: 0, other)],
            diastolic: [part(80, at: 0, other), part(90, at: 0, omron)]
        ).sorted { $0.systolic < $1.systolic }
        XCTAssertEqual(pairs.map { [$0.systolic, $0.diastolic] }, [[120, 90], [140, 80]])
    }

    func testUnmatchedAndNearbyButDifferentTimesAreNotPaired() {
        let pairs = BloodPressureSampleValue.pairStandalone(
            systolic: [part(120, at: 0, omron), part(121, at: 600, omron)],
            diastolic: [part(80, at: 5, omron), part(81, at: 900, omron)]
        )
        XCTAssertTrue(pairs.isEmpty)
    }

    func testAmbiguousGroupsAreSkippedRatherThanGuessed() {
        let pairs = BloodPressureSampleValue.pairStandalone(
            systolic: [part(120, at: 0, omron), part(125, at: 0, omron), part(130, at: 60, omron)],
            diastolic: [part(80, at: 0, omron), part(85, at: 60, omron)]
        )
        XCTAssertEqual(pairs.count, 1)
        XCTAssertEqual(pairs[0].systolic, 130)
        XCTAssertEqual(pairs[0].diastolic, 85)
    }

    func testOrderedMergesCorrelationAndStandaloneThenLimits() {
        let correlation = BloodPressureSampleValue(
            correlationUUID: UUID(), systolic: 110, diastolic: 70,
            startDate: t0.addingTimeInterval(100), endDate: t0.addingTimeInterval(100)
        )
        let standalone = BloodPressureSampleValue.pairStandalone(
            systolic: [part(128, at: 0, omron), part(131, at: 200, omron)],
            diastolic: [part(82, at: 0, omron), part(84, at: 200, omron)]
        )
        let all = [correlation] + standalone
        XCTAssertEqual(BloodPressureSampleValue.ordered(all, ascending: true, limit: nil).map(\.systolic), [128, 110, 131])
        XCTAssertEqual(BloodPressureSampleValue.ordered(all, ascending: true, limit: 2).map(\.systolic), [128, 110])
        XCTAssertEqual(BloodPressureSampleValue.ordered(all, ascending: false, limit: 2).map(\.systolic), [131, 110])
    }

    func testReportIncludesStandaloneReadingFromThirdPartySource() async throws {
        let day = t0
        let sample = BloodPressureSample(
            systolic: 128, diastolic: 82, startDate: day.addingTimeInterval(3_600), endDate: day.addingTimeInterval(3_600),
            sourceRevision: omron
        )
        let data = HealthData(date: day, vitals: VitalsData(bloodPressureSamples: [sample]))
        let source = await AppleClinicianReportDataSource(fetch: { _, _, _ in data }, now: { day })
        let input = try await source.load(configuration: ReportConfiguration(
            dateRange: ReportDateRange(startDate: day, endDate: day),
            selectedMetrics: [.bloodPressure]
        ), timeZone: TimeZone(secondsFromGMT: 0)!)
        XCTAssertEqual(input.bloodPressureObservations.count, 1)
        XCTAssertEqual(input.bloodPressureObservations[0].systolic, 128)
        XCTAssertEqual(input.bloodPressureObservations[0].diastolic, 82)
        XCTAssertEqual(input.bloodPressureObservations[0].source?.label, "OMRON connect")
    }

    private func load(_ data: HealthData, metrics: Set<ReportMetric>) async throws -> ClinicianReportInput {
        let day = t0
        let source = await AppleClinicianReportDataSource(fetch: { _, _, _ in data }, now: { day })
        return try await source.load(configuration: ReportConfiguration(
            dateRange: ReportDateRange(startDate: day, endDate: day),
            selectedMetrics: metrics
        ), timeZone: TimeZone(secondsFromGMT: 0)!)
    }

    func testReportDoesNotDuplicateCorrelationReadingAndKeepsDistinctStandaloneReading() async throws {
        let sysID = UUID(), diaID = UUID(), corrID = UUID()
        func q(_ id: UUID, _ type: String, _ v: Double) -> HealthKitRecord {
            HealthKitRecord(originalUUID: id, objectTypeIdentifier: type, recordKind: .quantity,
                selectedMetricIDs: ["blood_pressure_systolic", "blood_pressure_diastolic"], includedBecause: .selectedMetric,
                startDate: t0, endDate: t0, sourceRevision: omron, payload: .quantity(.init(value: v, unit: "mmHg")))
        }
        let records = [
            q(sysID, "HKQuantityTypeIdentifierBloodPressureSystolic", 122),
            q(diaID, "HKQuantityTypeIdentifierBloodPressureDiastolic", 78),
            HealthKitRecord(originalUUID: corrID, objectTypeIdentifier: "HKCorrelationTypeIdentifierBloodPressure",
                recordKind: .correlation, selectedMetricIDs: ["blood_pressure_systolic", "blood_pressure_diastolic"],
                includedBecause: .selectedMetric, startDate: t0, endDate: t0, sourceRevision: omron,
                payload: .correlation(componentUUIDs: [sysID, diaID]))
        ]
        let archive = HealthKitRecordArchive(
            captureStatus: .complete,
            dailyOwnership: HealthKitDailyOwnershipMetadata(
                ownerDate: "2026-01-01", intervalStart: t0, intervalEnd: t0.addingTimeInterval(86_400),
                calendarTimeZoneIdentifier: "UTC"),
            records: records)
        let viaCorrelation = BloodPressureSample(correlationUUID: corrID, systolic: 122, diastolic: 78, startDate: t0, endDate: t0, sourceRevision: omron)
        let standalone = BloodPressureSample(systolic: 135, diastolic: 88, startDate: t0.addingTimeInterval(3_600), endDate: t0.addingTimeInterval(3_600), sourceRevision: other)
        let data = HealthData(date: t0, vitals: VitalsData(bloodPressureSamples: [viaCorrelation, standalone]),
                              healthKitRecordArchive: archive, healthKitRecordCaptureStatus: .complete)
        let input = try await load(data, metrics: [.bloodPressure])
        XCTAssertEqual(input.bloodPressureObservations.map(\.systolic).sorted(), [122, 135])
    }

    func testReportOmitsBloodPressureWhenNotSelected() async throws {
        let sample = BloodPressureSample(systolic: 128, diastolic: 82, startDate: t0, endDate: t0, sourceRevision: omron)
        let input = try await load(HealthData(date: t0, vitals: VitalsData(bloodPressureSamples: [sample])), metrics: [.steps])
        XCTAssertTrue(input.bloodPressureObservations.isEmpty)
    }

    func testReportHasNoBloodPressureWhenOnlyDailyAveragesExist() async throws {
        let input = try await load(HealthData(date: t0, vitals: VitalsData(bloodPressureSystolicAvg: 120, bloodPressureDiastolicAvg: 80)), metrics: [.bloodPressure])
        XCTAssertTrue(input.bloodPressureObservations.isEmpty)
    }
}
