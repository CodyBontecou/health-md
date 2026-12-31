//
//  ModelTests.swift
//  HealthMdTests
//
//  TDD tests for ExportSchedule, SyncPayload, SyncMessage, HealthData,
//  DailyNoteInjectionSettings, and IndividualTrackingSettings models.
//

import XCTest
import Combine
@testable import HealthMd

// MARK: - ExportSchedule Tests

final class ExportScheduleTests: XCTestCase {

    func testDefaultValues() {
        let schedule = ExportSchedule()
        XCTAssertFalse(schedule.isEnabled)
        XCTAssertEqual(schedule.frequency, .daily)
        XCTAssertEqual(schedule.preferredHour, 8)
        XCTAssertEqual(schedule.preferredMinute, 0)
        XCTAssertEqual(schedule.lookbackDays, 1)
        XCTAssertNil(schedule.lastExportDate)
        XCTAssertNil(schedule.enabledAt)
    }

    func testEnableToggleStampsEnabledAtAndDisableClearsIt() {
        var schedule = ExportSchedule()
        let beforeEnable = Date()

        schedule.isEnabled = true

        let afterEnable = Date()
        let enabledAt = try? XCTUnwrap(schedule.enabledAt)
        XCTAssertNotNil(enabledAt)
        if let enabledAt {
            XCTAssertGreaterThanOrEqual(enabledAt, beforeEnable)
            XCTAssertLessThanOrEqual(enabledAt, afterEnable)
        }

        schedule.isEnabled = false

        XCTAssertNil(schedule.enabledAt)
    }

    func testDailyInterval() {
        XCTAssertEqual(ScheduleFrequency.daily.interval, 86_400)
    }

    func testWeeklyInterval() {
        XCTAssertEqual(ScheduleFrequency.weekly.interval, 604_800)
    }

    func testFrequencyDescriptions() {
        XCTAssertEqual(ScheduleFrequency.daily.description, "Daily")
        XCTAssertEqual(ScheduleFrequency.weekly.description, "Weekly")
        XCTAssertEqual(ScheduleFrequency.custom.description, "Custom")
    }

    func testCodable() throws {
        let enabledAt = Date()
        let schedule = ExportSchedule(
            isEnabled: true,
            frequency: .weekly,
            preferredHour: 22,
            preferredMinute: 30,
            lookbackDays: 14,
            lastExportDate: Date(),
            enabledAt: enabledAt
        )
        let data = try JSONEncoder().encode(schedule)
        let decoded = try JSONDecoder().decode(ExportSchedule.self, from: data)
        XCTAssertEqual(decoded.isEnabled, true)
        XCTAssertEqual(decoded.frequency, .weekly)
        XCTAssertEqual(decoded.preferredHour, 22)
        XCTAssertEqual(decoded.preferredMinute, 30)
        XCTAssertEqual(decoded.lookbackDays, 14)
        XCTAssertNotNil(decoded.lastExportDate)
        XCTAssertNotNil(decoded.enabledAt)
        XCTAssertEqual(
            decoded.enabledAt?.timeIntervalSinceReferenceDate ?? 0,
            enabledAt.timeIntervalSinceReferenceDate,
            accuracy: 0.001
        )
    }

    func testWeeklyScheduleDefaultsToSevenDayLookback() {
        let schedule = ExportSchedule(isEnabled: true, frequency: .weekly)
        XCTAssertEqual(schedule.lookbackDays, 7)
    }

    func testLegacyWeeklyScheduleDecodesWithSevenDayLookback() throws {
        let data = Data("""
        {
          "isEnabled": true,
          "frequency": "Weekly",
          "preferredHour": 8,
          "preferredMinute": 0,
          "weekday": 1
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(ExportSchedule.self, from: data)
        XCTAssertEqual(decoded.frequency, .weekly)
        XCTAssertEqual(decoded.lookbackDays, 7)
    }

    func testLookbackDaysClampToSupportedRange() {
        let low = ExportSchedule(lookbackDays: -4)
        XCTAssertEqual(low.lookbackDays, ExportSchedule.minimumLookbackDays)

        let high = ExportSchedule(lookbackDays: 999)
        XCTAssertEqual(high.lookbackDays, ExportSchedule.maximumLookbackDays)
    }

    func testCustomScheduleCodablePreservesCadence() throws {
        let anchor = Date(timeIntervalSinceReferenceDate: 789_000_000)
        let schedule = ExportSchedule(
            isEnabled: true,
            frequency: .custom,
            customInterval: 2,
            customUnit: .month,
            customAnchorDate: anchor,
            preferredHour: 9,
            preferredMinute: 15
        )

        let decoded = try JSONDecoder().decode(
            ExportSchedule.self,
            from: JSONEncoder().encode(schedule)
        )

        XCTAssertEqual(decoded.frequency, .custom)
        XCTAssertEqual(decoded.customInterval, 2)
        XCTAssertEqual(decoded.customUnit, .month)
        XCTAssertEqual(
            decoded.customAnchorDate.timeIntervalSinceReferenceDate,
            anchor.timeIntervalSinceReferenceDate,
            accuracy: 0.001
        )
        XCTAssertEqual(decoded.lookbackDays, ExportSchedule.maximumLookbackDays)
    }

    func testCustomCadenceDefaultsAndClamps() {
        let everyOtherDay = ExportSchedule(
            frequency: .custom,
            customInterval: 2,
            customUnit: .day
        )
        XCTAssertEqual(everyOtherDay.lookbackDays, 2)

        let monthly = ExportSchedule(
            frequency: .custom,
            customInterval: 1,
            customUnit: .month
        )
        XCTAssertEqual(monthly.lookbackDays, 30)

        let tooSmall = ExportSchedule(frequency: .custom, customInterval: -5)
        XCTAssertEqual(tooSmall.customInterval, ExportSchedule.minimumCustomInterval)

        let tooLarge = ExportSchedule(frequency: .custom, customInterval: 999)
        XCTAssertEqual(tooLarge.customInterval, ExportSchedule.maximumCustomInterval)
    }

    func testLegacyScheduleDecodesCustomCadenceDefaults() throws {
        let data = Data("""
        {
          "isEnabled": false,
          "frequency": "Daily",
          "preferredHour": 8,
          "preferredMinute": 0
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(ExportSchedule.self, from: data)

        XCTAssertEqual(decoded.customInterval, 1)
        XCTAssertEqual(decoded.customUnit, .day)
    }

    func testAllFrequencyCases() {
        let cases = ScheduleFrequency.allCases
        XCTAssertEqual(cases.count, 3)
        XCTAssertTrue(cases.contains(.daily))
        XCTAssertTrue(cases.contains(.weekly))
        XCTAssertTrue(cases.contains(.custom))
    }
}

// MARK: - SyncPayload Tests

final class SyncPayloadTests: XCTestCase {

    func testSyncPayload_codable() throws {
        let healthData = HealthData(
            date: Date(),
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "America/Los_Angeles")
        )
        let payload = SyncPayload(
            deviceName: "Test iPhone",
            syncTimestamp: Date(),
            healthRecords: [healthData]
        )
        let data = try JSONEncoder().encode(payload)
        let decoded = try JSONDecoder().decode(SyncPayload.self, from: data)
        XCTAssertEqual(decoded.deviceName, "Test iPhone")
        XCTAssertEqual(decoded.healthRecords.count, 1)
        XCTAssertEqual(decoded.healthRecords.first?.timeContext.calendarTimeZoneIdentifier, "America/Los_Angeles")
    }

    func testExportTimeContext_sleepDayAttributionRoundTripAndLegacyDecode() throws {
        // Default captures omit the marker entirely, keeping legacy record bytes.
        let legacy = ExportTimeContext(calendarTimeZoneIdentifier: "America/Los_Angeles")
        XCTAssertNil(legacy.sleepDayAttribution)
        let legacyData = try JSONEncoder().encode(legacy)
        let legacyObject = try XCTUnwrap(JSONSerialization.jsonObject(with: legacyData) as? [String: Any])
        XCTAssertFalse(legacyObject.keys.contains("sleepDayAttribution"))

        let morningEnds = ExportTimeContext(
            calendarTimeZoneIdentifier: "America/Los_Angeles",
            sleepDayAttribution: .morningEnds
        )
        let data = try JSONEncoder().encode(morningEnds)
        let decoded = try JSONDecoder().decode(ExportTimeContext.self, from: data)
        XCTAssertEqual(decoded.sleepDayAttribution, .morningEnds)
        XCTAssertEqual(decoded.calendarTimeZoneIdentifier, "America/Los_Angeles")

        // Pre-setting payloads decode as the shipped night-begins default.
        let legacyJSON = """
        {"calendarTimeZoneIdentifier":"Europe/Berlin"}
        """
        let decodedLegacy = try JSONDecoder().decode(ExportTimeContext.self, from: Data(legacyJSON.utf8))
        XCTAssertNil(decodedLegacy.sleepDayAttribution)
        XCTAssertEqual(decodedLegacy.calendarTimeZone, TimeZone(identifier: "Europe/Berlin"))
    }

    func testHealthData_decodesLegacyRecordWithoutTimeContext() throws {
        let encoded = try JSONEncoder().encode(HealthData(date: Date()))
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        object.removeValue(forKey: "timeContext")
        let legacyData = try JSONSerialization.data(withJSONObject: object)

        let decoded = try JSONDecoder().decode(HealthData.self, from: legacyData)

        XCTAssertFalse(decoded.timeContext.calendarTimeZoneIdentifier.isEmpty)
        let reencoded = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(decoded)) as? [String: Any]
        )
        XCTAssertNotNil(reencoded["timeContext"])
    }

    func testSyncPayload_multipleRecords() throws {
        let records = (0..<5).map { i in
            HealthData(date: Date().addingTimeInterval(Double(i) * -86400))
        }
        let payload = SyncPayload(
            deviceName: "Cody's iPhone",
            syncTimestamp: Date(),
            healthRecords: records
        )
        let data = try JSONEncoder().encode(payload)
        let decoded = try JSONDecoder().decode(SyncPayload.self, from: data)
        XCTAssertEqual(decoded.healthRecords.count, 5)
    }

    func testSyncPayload_emptyRecords() throws {
        let payload = SyncPayload(
            deviceName: "Empty Phone",
            syncTimestamp: Date(),
            healthRecords: []
        )
        let data = try JSONEncoder().encode(payload)
        let decoded = try JSONDecoder().decode(SyncPayload.self, from: data)
        XCTAssertTrue(decoded.healthRecords.isEmpty)
    }
}

// MARK: - SyncMessage Tests

final class SyncMessageTests: XCTestCase {

    func testPingPong_codable() throws {
        let ping = SyncMessage.ping
        let data = try JSONEncoder().encode(ping)
        let decoded = try JSONDecoder().decode(SyncMessage.self, from: data)
        if case .ping = decoded { /* pass */ }
        else { XCTFail("Expected .ping") }

        let pong = SyncMessage.pong
        let pongData = try JSONEncoder().encode(pong)
        let decodedPong = try JSONDecoder().decode(SyncMessage.self, from: pongData)
        if case .pong = decodedPong { /* pass */ }
        else { XCTFail("Expected .pong") }
    }

    func testRequestData_codable() throws {
        let dates = [Date(), Date().addingTimeInterval(-86400)]
        let msg = SyncMessage.requestData(dates: dates)
        let data = try JSONEncoder().encode(msg)
        let decoded = try JSONDecoder().decode(SyncMessage.self, from: data)
        if case .requestData(let decodedDates) = decoded {
            XCTAssertEqual(decodedDates.count, 2)
        } else {
            XCTFail("Expected .requestData")
        }
    }

    func testRequestAllData_codable() throws {
        let msg = SyncMessage.requestAllData
        let data = try JSONEncoder().encode(msg)
        let decoded = try JSONDecoder().decode(SyncMessage.self, from: data)
        if case .requestAllData = decoded { /* pass */ }
        else { XCTFail("Expected .requestAllData") }
    }

    func testSyncProgress_codable() throws {
        let progress = SyncProgressInfo(
            totalDays: 100,
            processedDays: 50,
            recordsInBatch: 10,
            isComplete: false,
            message: "Processing..."
        )
        let msg = SyncMessage.syncProgress(progress)
        let data = try JSONEncoder().encode(msg)
        let decoded = try JSONDecoder().decode(SyncMessage.self, from: data)
        if case .syncProgress(let p) = decoded {
            XCTAssertEqual(p.totalDays, 100)
            XCTAssertEqual(p.processedDays, 50)
            XCTAssertEqual(p.fractionComplete, 0.5, accuracy: 0.001)
        } else {
            XCTFail("Expected .syncProgress")
        }
    }
}

// MARK: - SyncProgressInfo Tests

final class SyncProgressInfoTests: XCTestCase {

    func testFractionComplete_normal() {
        let info = SyncProgressInfo(totalDays: 100, processedDays: 25, recordsInBatch: 5, isComplete: false, message: nil)
        XCTAssertEqual(info.fractionComplete, 0.25, accuracy: 0.001)
    }

    func testFractionComplete_zeroTotal() {
        let info = SyncProgressInfo(totalDays: 0, processedDays: 0, recordsInBatch: 0, isComplete: false, message: nil)
        XCTAssertEqual(info.fractionComplete, 0)
    }

    func testFractionComplete_complete() {
        let info = SyncProgressInfo(totalDays: 50, processedDays: 50, recordsInBatch: 10, isComplete: true, message: "Done")
        XCTAssertEqual(info.fractionComplete, 1.0, accuracy: 0.001)
    }
}

// MARK: - SyncMetadata Tests

final class SyncMetadataTests: XCTestCase {

    func testDefaults() {
        let metadata = SyncMetadata()
        XCTAssertNil(metadata.lastSyncDate)
        XCTAssertNil(metadata.sourceDeviceName)
        XCTAssertEqual(metadata.recordCount, 0)
        XCTAssertTrue(metadata.syncedDates.isEmpty)
    }

    func testCodable() throws {
        var metadata = SyncMetadata()
        metadata.lastSyncDate = Date()
        metadata.sourceDeviceName = "Test iPhone"
        metadata.recordCount = 30
        metadata.syncedDates = [Date()]

        let data = try JSONEncoder().encode(metadata)
        let decoded = try JSONDecoder().decode(SyncMetadata.self, from: data)
        XCTAssertNotNil(decoded.lastSyncDate)
        XCTAssertEqual(decoded.sourceDeviceName, "Test iPhone")
        XCTAssertEqual(decoded.recordCount, 30)
        XCTAssertEqual(decoded.syncedDates.count, 1)
    }
}

// MARK: - HealthData Tests

final class HealthDataTests: XCTestCase {
    private func makeSelection(_ configure: (MetricSelectionState) -> Void) -> MetricSelectionState {
        let selection = MetricSelectionState()
        configure(selection)
        return LifecycleHarness.retain(selection)
    }

    func testHasAnyData_empty() {
        let data = HealthData(date: Date())
        XCTAssertFalse(data.hasAnyData)
    }

    func testHasAnyData_sleepOnly() {
        var data = HealthData(date: Date())
        data.sleep.totalDuration = 7 * 3600
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_activityOnly() {
        var data = HealthData(date: Date())
        data.activity.steps = 10_000
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_workoutsOnly() {
        var data = HealthData(date: Date())
        data.workouts = [WorkoutData(workoutType: .running, startTime: Date(), duration: 1800, calories: nil, distance: nil)]
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_heartOnly() {
        var data = HealthData(date: Date())
        data.heart.restingHeartRate = 60
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_vitalsOnly() {
        var data = HealthData(date: Date())
        data.vitals.bloodOxygenAvg = 0.98
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_nutritionOnly() {
        var data = HealthData(date: Date())
        data.nutrition.dietaryEnergy = 2000
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_mindfulnessOnly() {
        var data = HealthData(date: Date())
        data.mindfulness.mindfulMinutes = 15
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_mobilityOnly() {
        var data = HealthData(date: Date())
        data.mobility.walkingSpeed = 1.2
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_hearingOnly() {
        var data = HealthData(date: Date())
        data.hearing.headphoneAudioLevel = 65.0
        XCTAssertTrue(data.hasAnyData)
    }

    func testHasAnyData_medicationsOnly() {
        var data = HealthData(date: Date())
        data.medications = MedicationsData(
            medications: [
                Medication(
                    conceptIdentifier: "rxnorm:617314",
                    displayName: "Vitamin D3",
                    nickname: "D3",
                    generalForm: "tablet",
                    isArchived: false,
                    hasSchedule: true,
                    relatedCodings: [MedicationCoding(system: "http://www.nlm.nih.gov/research/umls/rxnorm", version: nil, code: "617314")]
                )
            ],
            doseEvents: []
        )
        XCTAssertTrue(data.hasAnyData)
    }

    func testHealthData_codable() throws {
        var data = HealthData(date: Date())
        data.activity.steps = 10_000
        data.sleep.totalDuration = 7 * 3600
        data.heart.restingHeartRate = 58
        data.heart.heartRateRecovery = 24
        data.heart.atrialFibrillationBurden = 0.02
        data.vitals.basalBodyTemperature = 36.6
        data.vitals.wristTemperature = 36.1
        data.vitals.electrodermalActivity = 0.45
        data.vitals.forcedVitalCapacity = 4.2
        data.vitals.forcedExpiratoryVolume1 = 3.5
        data.vitals.peakExpiratoryFlowRate = 500
        data.vitals.inhalerUsage = 2
        let bloodPressureDate = Date(timeIntervalSince1970: 1_800_000_120)
        data.vitals.bloodPressureSamples = [
            BloodPressureSample(
                systolic: 124,
                diastolic: 81,
                startDate: bloodPressureDate,
                endDate: bloodPressureDate,
                metadata: ["source_mode": "triple"]
            )
        ]
        data.medications = MedicationsData(
            medications: [
                Medication(
                    conceptIdentifier: "rxnorm:617314",
                    displayName: "Vitamin D3",
                    nickname: "D3",
                    generalForm: "tablet",
                    isArchived: false,
                    hasSchedule: true,
                    relatedCodings: [MedicationCoding(system: "http://www.nlm.nih.gov/research/umls/rxnorm", version: nil, code: "617314")]
                )
            ],
            doseEvents: [
                MedicationDoseEvent(
                    id: UUID(uuidString: "11111111-1111-1111-1111-111111111111")!,
                    medicationConceptIdentifier: "rxnorm:617314",
                    medicationName: "D3",
                    startDate: Date(timeIntervalSince1970: 1_800_000_000),
                    endDate: Date(timeIntervalSince1970: 1_800_000_060),
                    scheduledDate: Date(timeIntervalSince1970: 1_800_000_000),
                    doseQuantity: 1,
                    scheduledDoseQuantity: 1,
                    unit: "tablet",
                    logStatus: .taken,
                    scheduleType: .scheduled
                )
            ]
        )

        let encoded = try JSONEncoder().encode(data)
        let decoded = try JSONDecoder().decode(HealthData.self, from: encoded)
        XCTAssertEqual(decoded.activity.steps, 10_000)
        XCTAssertEqual(decoded.sleep.totalDuration, 7 * 3600)
        XCTAssertEqual(decoded.heart.restingHeartRate, 58)
        XCTAssertEqual(decoded.heart.heartRateRecovery, 24)
        XCTAssertEqual(decoded.heart.atrialFibrillationBurden, 0.02)
        XCTAssertEqual(decoded.vitals.basalBodyTemperature, 36.6)
        XCTAssertEqual(decoded.vitals.wristTemperature, 36.1)
        XCTAssertEqual(decoded.vitals.electrodermalActivity, 0.45)
        XCTAssertEqual(decoded.vitals.forcedVitalCapacity, 4.2)
        XCTAssertEqual(decoded.vitals.forcedExpiratoryVolume1, 3.5)
        XCTAssertEqual(decoded.vitals.peakExpiratoryFlowRate, 500)
        XCTAssertEqual(decoded.vitals.inhalerUsage, 2)
        XCTAssertEqual(decoded.vitals.bloodPressureSamples.first?.systolic, 124)
        XCTAssertEqual(decoded.vitals.bloodPressureSamples.first?.diastolic, 81)
        XCTAssertEqual(decoded.vitals.bloodPressureSamples.first?.startDate, bloodPressureDate)
        XCTAssertEqual(decoded.vitals.bloodPressureSamples.first?.metadata["source_mode"], "triple")
        XCTAssertEqual(decoded.medications?.medications.first?.exportName, "D3")
        XCTAssertEqual(decoded.medications?.doseEvents.first?.logStatus, .taken)
    }

    func testMedicationsData_countsMissedScheduledDosesAsSkipped() {
        let startDate = Date(timeIntervalSince1970: 1_800_000_000)
        let statuses: [MedicationDoseStatus] = [
            .taken,
            .skipped,
            .snoozed,
            .notInteracted,
            .notificationNotSent,
            .notLogged,
            .unknown
        ]

        let doseEvents = statuses.enumerated().map { index, status in
            let doseDate = startDate.addingTimeInterval(TimeInterval(index * 3_600))
            return MedicationDoseEvent(
                id: UUID(),
                medicationConceptIdentifier: "rxnorm:617314",
                medicationName: "D3",
                startDate: doseDate,
                endDate: doseDate,
                scheduledDate: doseDate,
                doseQuantity: status == .taken ? 1 : nil,
                scheduledDoseQuantity: 1,
                unit: "tablet",
                logStatus: status,
                scheduleType: .scheduled
            )
        }

        let medications = MedicationsData(doseEvents: doseEvents)

        XCTAssertEqual(medications.takenDoseEvents.map(\.logStatus), [.taken])
        XCTAssertEqual(
            medications.skippedDoseEvents.map(\.logStatus),
            [.skipped, .snoozed, .notInteracted, .notificationNotSent, .notLogged],
            "Unlogged/missed scheduled doses should count as skipped, not taken"
        )
    }

    func testFilteredByMetricSelection_disablesSpecificActivityMetricOnly() {
        var data = HealthData(date: Date())
        data.activity.steps = 10_000
        data.activity.activeCalories = 450

        let selection = makeSelection { selection in
            selection.deselectAll()
            selection.enabledMetrics.insert("steps")
        }

        let filtered = data.filtered(by: selection)
        XCTAssertEqual(filtered.activity.steps, 10_000)
        XCTAssertNil(filtered.activity.activeCalories)
    }

    func testFilteredByMetricSelection_filtersStandTimeAndStandHoursIndependently() {
        var data = HealthData(date: Date())
        data.activity.standTimeMinutes = 37.5
        data.activity.standHours = 2

        let standTimeOnly = makeSelection { selection in
            selection.deselectAll()
            selection.enabledMetrics.insert("stand_time")
        }
        let filteredTime = data.filtered(by: standTimeOnly)
        XCTAssertEqual(filteredTime.activity.standTimeMinutes, 37.5)
        XCTAssertNil(filteredTime.activity.standHours)

        let standHoursOnly = makeSelection { selection in
            selection.deselectAll()
            selection.enabledMetrics.insert("stand_hours")
        }
        let filteredHours = data.filtered(by: standHoursOnly)
        XCTAssertNil(filteredHours.activity.standTimeMinutes)
        XCTAssertEqual(filteredHours.activity.standHours, 2)
    }

    func testFilteredByMetricSelection_disablesBloodGlucoseBundleOnly() {
        var data = HealthData(date: Date())
        data.vitals.bloodGlucoseAvg = 95
        data.vitals.bloodGlucoseMin = 80
        data.vitals.bloodGlucoseMax = 110
        data.vitals.bloodPressureSystolicAvg = 120
        data.vitals.bloodPressureDiastolicAvg = 80

        let selection = makeSelection { selection in
            selection.deselectAll()
            selection.enabledMetrics.insert("blood_pressure_systolic")
            selection.enabledMetrics.insert("blood_pressure_diastolic")
        }

        let filtered = data.filtered(by: selection)
        XCTAssertNil(filtered.vitals.bloodGlucoseAvg)
        XCTAssertNil(filtered.vitals.bloodGlucoseMin)
        XCTAssertNil(filtered.vitals.bloodGlucoseMax)
        XCTAssertEqual(filtered.vitals.bloodPressureSystolicAvg, 120)
        XCTAssertEqual(filtered.vitals.bloodPressureDiastolicAvg, 80)
    }

    func testFilteredByMetricSelection_mindfulnessRespectsPerMetricToggles() {
        var data = HealthData(date: Date())
        data.mindfulness.mindfulMinutes = 15
        data.mindfulness.mindfulSessions = 2
        data.mindfulness.stateOfMind = [
            StateOfMindEntry(timestamp: Date(), kind: .dailyMood, valence: 0.4, labels: ["Good"], associations: ["Work"]),
            StateOfMindEntry(timestamp: Date(), kind: .momentaryEmotion, valence: -0.1, labels: ["Tired"], associations: ["Travel"]),
        ]

        let selection = makeSelection { selection in
            selection.deselectAll()
            selection.enabledMetrics.insert("mindful_minutes")
            selection.enabledMetrics.insert("mindful_sessions")
            selection.enabledMetrics.insert("momentary_emotions")
        }

        let filtered = data.filtered(by: selection)
        XCTAssertEqual(filtered.mindfulness.mindfulMinutes, 15)
        XCTAssertEqual(filtered.mindfulness.mindfulSessions, 2)
        // Filtering toggles independent export views without mutating the
        // immutable source population used by other selected derivations.
        XCTAssertEqual(filtered.mindfulness.stateOfMind.count, 2)
        XCTAssertTrue(filtered.mindfulness.exportedStateOfMindEntries.isEmpty)
        XCTAssertTrue(filtered.mindfulness.dailyMoods.isEmpty)
        XCTAssertEqual(filtered.mindfulness.momentaryEmotions.count, 1)
        XCTAssertEqual(filtered.mindfulness.momentaryEmotions.first?.kind, .momentaryEmotion)
        XCTAssertNil(filtered.mindfulness.averageValence)
    }

    func testFiltered_disablesSleep() {
        var data = HealthData(date: Date())
        data.sleep.totalDuration = 7 * 3600
        data.activity.steps = 10_000

        var types = DataTypeSelection()
        types.sleep = false

        let filtered = data.filtered(by: types)
        XCTAssertFalse(filtered.sleep.hasData)
        XCTAssertTrue(filtered.activity.hasData) // activity still has data
    }

    func testMakeSelection_retainsViaLifecycleHarness() {
        let before = LifecycleHarness.retainedCount
        _ = makeSelection { $0.selectAll() }
        XCTAssertGreaterThan(LifecycleHarness.retainedCount, before,
            "makeSelection should retain via LifecycleHarness")
    }

    func testFiltered_disablesAll() {
        var data = HealthData(date: Date())
        data.sleep.totalDuration = 7 * 3600
        data.activity.steps = 10_000
        data.heart.restingHeartRate = 60

        var types = DataTypeSelection()
        types.sleep = false
        types.activity = false
        types.heart = false
        types.vitals = false
        types.body = false
        types.nutrition = false
        types.mindfulness = false
        types.mobility = false
        types.hearing = false
        types.workouts = false

        let filtered = data.filtered(by: types)
        XCTAssertFalse(filtered.hasAnyData)
    }
}

// MARK: - AdvancedExportSettings Migration Tests

final class AdvancedExportSettingsMigrationTests: XCTestCase {

    func testMigration_removesLegacyRollingDateRangeSettings() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        defaults.set(true, forKey: "advancedExportSettings.useRollingDateRange")
        defaults.set(999, forKey: "advancedExportSettings.rollingDateRangeDays")

        let settings = AdvancedExportSettings(userDefaults: defaults)
        LifecycleHarness.retain(settings)

        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.useRollingDateRange"))
        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.rollingDateRangeDays"))
    }

    func testDataDictionary_absentPersistedKeyDefaultsOn() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.includeDataDictionary"))

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertTrue(settings.includeDataDictionary)
        XCTAssertTrue(settings.writesDataDictionary)
    }

    func testDataDictionary_explicitFalsePersistsAndDailyNotesOnlyDoesNotMutateIt() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        settings.includeDataDictionary = false
        settings.dailyNoteInjection.enabled = true
        settings.dailyNoteInjection.dailyNotesOnly = true

        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertFalse(reloaded.includeDataDictionary)
        XCTAssertFalse(settings.writesDataDictionary)
        XCTAssertFalse(defaults.bool(forKey: "advancedExportSettings.includeDataDictionary"))
    }

    func testDataDictionary_resetRestoresDefaultOn() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.includeDataDictionary = false

        settings.reset()

        XCTAssertTrue(settings.includeDataDictionary)
        XCTAssertTrue(defaults.bool(forKey: "advancedExportSettings.includeDataDictionary"))
    }

    func testLosslessHealthRecords_absentPersistedKeyDefaultsOff() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.includeGranularData"))

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertEqual(settings.detailPolicy, .summary)
        XCTAssertFalse(settings.includeGranularData)
        XCTAssertEqual(
            defaults.string(forKey: "advancedExportSettings.compatibilityDetail"),
            "summary"
        )
        XCTAssertEqual(
            defaults.string(forKey: "advancedExportSettings.healthKitSourceArchivePolicy"),
            "none"
        )
    }

    func testLosslessHealthRecords_explicitFalseIsPreserved() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        defaults.set(false, forKey: "advancedExportSettings.includeGranularData")

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertEqual(settings.detailPolicy, .summary)
        XCTAssertFalse(settings.includeGranularData)
        XCTAssertFalse(defaults.bool(forKey: "advancedExportSettings.includeGranularData"))
    }

    func testLosslessHealthRecords_explicitTrueIsPreserved() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        defaults.set(true, forKey: "advancedExportSettings.includeGranularData")

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertEqual(settings.detailPolicy, .lossless)
        XCTAssertTrue(settings.includeGranularData)
        XCTAssertTrue(defaults.bool(forKey: "advancedExportSettings.includeGranularData"))
    }

    func testDetailedTimeSeriesPersistsWithoutEnablingLegacyLosslessBridge() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        settings.detailPolicy = .detailedTimeSeries
        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertEqual(reloaded.detailPolicy, .detailedTimeSeries)
        XCTAssertFalse(reloaded.includeGranularData)
        XCTAssertFalse(defaults.bool(forKey: "advancedExportSettings.includeGranularData"))
    }

    func testLosslessHealthRecords_resetRestoresDefaultOff() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        defaults.set(true, forKey: "advancedExportSettings.includeGranularData")
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertTrue(settings.includeGranularData)

        settings.reset()

        XCTAssertEqual(settings.detailPolicy, .summary)
        XCTAssertFalse(settings.includeGranularData)
        XCTAssertFalse(defaults.bool(forKey: "advancedExportSettings.includeGranularData"))
    }

    func testRangeSummaryMigrationUsesLegacyORAndRemovesOldKeysOnce() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        defaults.set(false, forKey: "advancedExportSettings.generateWeeklyRollups")
        defaults.set(true, forKey: "advancedExportSettings.generateMonthlyRollups")
        defaults.set(false, forKey: "advancedExportSettings.generateYearlyRollups")

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertTrue(settings.generateRangeSummary)
        XCTAssertTrue(defaults.bool(forKey: "advancedExportSettings.generateRangeSummary"))
        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.generateWeeklyRollups"))
        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.generateMonthlyRollups"))
        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.generateYearlyRollups"))
    }

    func testExplicitFalseRangeSummaryOverridesLegacyTrue() {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }
        defaults.set(false, forKey: "advancedExportSettings.generateRangeSummary")
        defaults.set(true, forKey: "advancedExportSettings.generateWeeklyRollups")

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertFalse(settings.generateRangeSummary)
        XCTAssertFalse(defaults.bool(forKey: "advancedExportSettings.generateRangeSummary"))
        XCTAssertNil(defaults.object(forKey: "advancedExportSettings.generateWeeklyRollups"))
    }

    func testMigration_legacyDataTypes_populatesAndPersistsMetricSelection() throws {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        var legacy = DataTypeSelection()
        legacy.sleep = false
        legacy.activity = false
        legacy.workouts = false

        let legacyData = try JSONEncoder().encode(legacy)
        defaults.set(legacyData, forKey: "advancedExportSettings.dataTypes")
        defaults.removeObject(forKey: "advancedExportSettings.metricSelection")

        let settings = AdvancedExportSettings(userDefaults: defaults)
        LifecycleHarness.retain(settings)

        let expected = legacy.toMetricSelectionState()
        LifecycleHarness.retain(expected)
        XCTAssertEqual(settings.metricSelection.enabledMetrics, expected.enabledMetrics)
        XCTAssertEqual(settings.metricSelection.enabledCategories, expected.enabledCategories)

        let persistedData = defaults.data(forKey: "advancedExportSettings.metricSelection")
        XCTAssertNotNil(persistedData, "Migrated metricSelection should be persisted immediately")
    }

    func testMigration_existingMetricSelectionTakesPrecedenceOverLegacyDataTypes() throws {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        var legacy = DataTypeSelection()
        legacy.deselectAll()
        defaults.set(try JSONEncoder().encode(legacy), forKey: "advancedExportSettings.dataTypes")

        let metricSelection = MetricSelectionState()
        metricSelection.deselectAll()
        metricSelection.enabledMetrics.insert("steps")
        LifecycleHarness.retain(metricSelection)
        defaults.set(try JSONEncoder().encode(metricSelection), forKey: "advancedExportSettings.metricSelection")

        let settings = AdvancedExportSettings(userDefaults: defaults)
        LifecycleHarness.retain(settings)

        XCTAssertTrue(settings.metricSelection.isMetricEnabled("steps"))
        XCTAssertEqual(settings.metricSelection.enabledMetrics, ["steps"])
    }

    /// Clinical Health Records are compiled in only for the iOS app
    /// (`HEALTHMD_HEALTH_RECORDS_ACCESS`). Saved selections survive where the
    /// build supports them and are dropped where it does not (macOS).
    func testMigration_clinicalHealthRecordSelectionsFollowBuildGate() throws {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        // Skip the one-time legacy verifiable-records opt-out so only the build
        // gate decides what survives.
        defaults.set(
            true,
            forKey: "advancedExportSettings.verifiableClinicalRecordsOptInMigration.v1"
        )
        let clinicalIDs: Set<String> = [
            "clinical_lab_result_records",
            "cda_documents",
            "verifiable_clinical_records",
        ]
        let selection = MetricSelectionState()
        selection.deselectAll()
        selection.enabledMetrics = clinicalIDs
        selection.enabledCategories = [
            HealthMetricCategory.clinicalRecords.rawValue,
            HealthMetricCategory.clinicalDocuments.rawValue,
        ]
        LifecycleHarness.retain(selection)
        defaults.set(
            try JSONEncoder().encode(selection),
            forKey: "advancedExportSettings.metricSelection"
        )

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let enabled = ClinicalHealthRecordsBuildConfiguration.isEnabled

        for id in clinicalIDs {
            XCTAssertEqual(settings.metricSelection.isMetricEnabled(id), enabled, id)
            XCTAssertTrue(HealthMetrics.all.contains { $0.id == id }, "\(id) stays in the schema")
            XCTAssertEqual(HealthMetrics.availableMetricIDsInCurrentBuild.contains(id), enabled, id)
        }
        XCTAssertEqual(settings.metricSelection.isCategoryEnabled(.clinicalRecords), enabled)
        XCTAssertEqual(settings.metricSelection.isCategoryEnabled(.clinicalDocuments), enabled)

        let persistedData = try XCTUnwrap(defaults.data(
            forKey: "advancedExportSettings.metricSelection"
        ))
        let persisted = try JSONDecoder().decode(MetricSelectionState.self, from: persistedData)
        LifecycleHarness.retain(persisted)
        XCTAssertEqual(persisted.enabledMetrics.isSuperset(of: clinicalIDs), enabled)
        XCTAssertEqual(persisted.enabledMetrics.isDisjoint(with: clinicalIDs), !enabled)
    }

    func testLegacyVerifiableRecordsOptInMigrationStillRequiresFreshOptIn() throws {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        let selection = MetricSelectionState()
        selection.deselectAll()
        selection.enabledMetrics = ["verifiable_clinical_records"]
        LifecycleHarness.retain(selection)
        defaults.set(
            try JSONEncoder().encode(selection),
            forKey: "advancedExportSettings.metricSelection"
        )

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertFalse(settings.metricSelection.isMetricEnabled("verifiable_clinical_records"))
        XCTAssertTrue(defaults.bool(
            forKey: "advancedExportSettings.verifiableClinicalRecordsOptInMigration.v1"
        ))
    }

    func testClinicalRecordsAreOptInAndNeverDefaultSelected() {
        XCTAssertTrue(HealthMetricCategory.clinicalRecords.requiresSeparateAuthorization)
        XCTAssertTrue(HealthMetricCategory.clinicalDocuments.requiresSeparateAuthorization)
        XCTAssertFalse(HealthMetricCategory.clinicalRecords.isEnabledByDefault)
        XCTAssertFalse(HealthMetricCategory.clinicalDocuments.isEnabledByDefault)

        let fresh = LifecycleHarness.retain(MetricSelectionState())
        XCTAssertFalse(fresh.isCategoryEnabled(.clinicalRecords))
        XCTAssertTrue(fresh.enabledMetrics.isDisjoint(with: Set(HealthMetrics.clinicalRecords.map(\.id))))
    }

    func testMigrationIndividualTrackingFollowsBuildGateAndPreservesUnknownFutureIDs() throws {
        let (defaults, suiteName) = makeIsolatedDefaults()
        defer { cleanup(defaults, suiteName: suiteName) }

        let tracking = IndividualTrackingSettings()
        tracking.globalEnabled = true
        tracking.metricConfigs = [
            "steps": MetricTrackingConfig(trackIndividually: true),
            "clinical_lab_result_records": MetricTrackingConfig(trackIndividually: true),
            "cda_documents": MetricTrackingConfig(trackIndividually: true),
            "future_metric": MetricTrackingConfig(trackIndividually: true),
        ]
        LifecycleHarness.retain(tracking)
        defaults.set(
            try JSONEncoder().encode(tracking),
            forKey: "advancedExportSettings.individualTracking"
        )

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let enabled = ClinicalHealthRecordsBuildConfiguration.isEnabled

        XCTAssertNotNil(settings.individualTracking.metricConfigs["steps"])
        XCTAssertEqual(settings.individualTracking.metricConfigs["clinical_lab_result_records"] != nil, enabled)
        XCTAssertEqual(settings.individualTracking.metricConfigs["cda_documents"] != nil, enabled)
        XCTAssertNotNil(settings.individualTracking.metricConfigs["future_metric"])

        let persistedData = try XCTUnwrap(defaults.data(
            forKey: "advancedExportSettings.individualTracking"
        ))
        let persisted = try JSONDecoder().decode(IndividualTrackingSettings.self, from: persistedData)
        LifecycleHarness.retain(persisted)
        XCTAssertEqual(persisted.metricConfigs["clinical_lab_result_records"] != nil, enabled)
        XCTAssertEqual(persisted.metricConfigs["cda_documents"] != nil, enabled)
        XCTAssertNotNil(persisted.metricConfigs["future_metric"])
    }

    private func makeIsolatedDefaults() -> (UserDefaults, String) {
        let suiteName = "healthmd.tests.advanced-export-settings.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: suiteName) else {
            fatalError("Failed to create isolated UserDefaults suite")
        }
        defaults.removePersistentDomain(forName: suiteName)
        return (defaults, suiteName)
    }

    private func cleanup(_ defaults: UserDefaults, suiteName: String) {
        defaults.removePersistentDomain(forName: suiteName)
    }
}

// MARK: - AdvancedExportSettings Nested Persistence Tests

final class AdvancedExportSettingsNestedPersistenceTests: XCTestCase {

    func testOrganizeFormatsIntoFoldersPersistsAndFormatsPaths() throws {
        let suiteName = "healthmd.tests.format-folder-persistence.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 6, day: 13))!

        settings.exportFormats = [.markdown, .obsidianBases]
        settings.folderStructure = "{year}"
        settings.organizeFormatsIntoFolders = true

        XCTAssertEqual(settings.formatFolderPath(for: date, format: .markdown), "Markdown/2026")
        XCTAssertEqual(settings.formatFolderPath(for: date, format: .obsidianBases), "Bases/2026")
        XCTAssertEqual(settings.filename(for: date, format: .markdown), "2026-06-13.md")
        XCTAssertEqual(settings.filename(for: date, format: .obsidianBases), "2026-06-13.md")

        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertTrue(reloaded.organizeFormatsIntoFolders)
        XCTAssertEqual(reloaded.formatFolderPath(for: date, format: .json), "JSON/2026")
    }

    func testFilenamePrefixAppliesSanitisesPersistsAndSurvivesSnapshot() throws {
        let suiteName = "healthmd.tests.filename-prefix.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 12, day: 9))!
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        XCTAssertEqual(settings.filenamePrefix, "")
        XCTAssertEqual(settings.filename(for: date, format: .markdown), "2026-12-09.md")

        settings.filenamePrefix = "hp-"
        XCTAssertEqual(settings.filename(for: date, format: .markdown), "hp-2026-12-09.md")

        settings.filenamePrefix = " a/b:c\\*?\"<>|{date}% "
        XCTAssertEqual(settings.filenamePrefix, "abcdate")
        XCTAssertEqual(AdvancedExportSettings.sanitizedFilenamePrefix("/:"), "")

        settings.filenamePrefix = "hp-"
        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertEqual(reloaded.filenamePrefix, "hp-")

        let snapshot = ExportSettingsSnapshot.from(settings)
        let data = try JSONEncoder().encode(snapshot)
        XCTAssertEqual(try JSONDecoder().decode(ExportSettingsSnapshot.self, from: data).filenamePrefix, "hp-")
        settings.filenamePrefix = ""
        var legacy = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        legacy.removeValue(forKey: "filenamePrefix")
        let legacyData = try JSONSerialization.data(withJSONObject: legacy)
        XCTAssertEqual(try JSONDecoder().decode(ExportSettingsSnapshot.self, from: legacyData).filenamePrefix, "")

        settings.reset()
        XCTAssertEqual(settings.filenamePrefix, "")
    }

    /// Shared with Android: packages/contracts/filename-prefix/cases.json.
    func testFilenamePrefixMatchesSharedCases() throws {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while !FileManager.default.fileExists(atPath: directory.appendingPathComponent("packages/contracts").path), directory.path != "/" {
            directory.deleteLastPathComponent()
        }
        let url = directory.appendingPathComponent("packages/contracts/filename-prefix/cases.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(root["cases"] as? [[String: String]])
        XCTAssertFalse(cases.isEmpty)
        let suiteName = "healthmd.tests.filename-prefix-cases.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 12, day: 9))!
        for entry in cases {
            settings.filenamePrefix = try XCTUnwrap(entry["raw"])
            XCTAssertEqual(
                settings.filename(for: date, format: .markdown),
                try XCTUnwrap(entry["expected"]) + "2026-12-09.md",
                entry["name"] ?? ""
            )
        }
    }

    func testTwoDigitYearPlaceholderFormatsFilenameAndFolderPath() throws {
        let suiteName = "healthmd.tests.two-digit-year-placeholder.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let date = Calendar(identifier: .gregorian).date(
            from: DateComponents(year: 2026, month: 7, day: 10)
        )!

        settings.filenameFormat = "{day}-{month}-{YR}"
        settings.folderStructure = "{YR}"

        XCTAssertEqual(settings.formatFilename(for: date), "10-07-26")
        XCTAssertEqual(settings.filename(for: date, format: .markdown), "10-07-26.md")
        XCTAssertEqual(settings.formatFolderPath(for: date), "26")
    }

    func testRollupSummarySettingsPersist() throws {
        let suiteName = "healthmd.tests.rollup-settings-persistence.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.generateRangeSummary = true
        settings.summaryOnlyExport = true

        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertTrue(reloaded.generateRangeSummary)
        XCTAssertTrue(reloaded.summaryOnlyExport)
        XCTAssertTrue(reloaded.summaryOnlyModeEnabled)
        XCTAssertEqual(reloaded.enabledRollupPeriods, [.range])
    }

    func testSchemaAffectingExportOptionsDefaultOffForFreshInstall() throws {
        let suiteName = "healthmd.tests.schema-rollout-defaults.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 6, day: 15))!

        XCTAssertEqual(settings.exportFormats, [.markdown])
        XCTAssertFalse(settings.organizeFormatsIntoFolders, "Format-folder migration must stay opt-in for existing flat vault paths")
        XCTAssertNil(settings.formatFolderPath(for: date, format: .markdown))
        XCTAssertFalse(settings.generateWeeklyRollups)
        XCTAssertFalse(settings.generateMonthlyRollups)
        XCTAssertFalse(settings.generateYearlyRollups)
        XCTAssertFalse(settings.rollupSummariesEnabled)
        XCTAssertFalse(settings.summaryOnlyExport)
        XCTAssertFalse(settings.summaryOnlyModeEnabled)
        XCTAssertTrue(settings.enabledRollupPeriods.isEmpty)
        XCTAssertFalse(settings.includeGranularData)
    }

    func testDailyNotesOnlyModeOverridesOtherFileOutputsWithoutDestroyingPreferences() throws {
        let suiteName = "healthmd.tests.daily-note-only-mode.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.exportFormats = [.markdown, .json]
        settings.archiveExportFiles = true
        settings.summaryOnlyExport = true
        settings.generateRangeSummary = true
        settings.individualTracking.globalEnabled = true
        settings.dailyNoteInjection.enabled = true
        settings.dailyNoteInjection.dailyNotesOnly = true

        XCTAssertTrue(settings.dailyNotesOnlyModeEnabled)
        XCTAssertEqual(settings.effectiveFileExportMode, .dailyNotesOnly)
        XCTAssertTrue(settings.hasFileDestinationOutput)
        XCTAssertFalse(settings.archiveModeEnabled)
        XCTAssertFalse(settings.writesDailyAggregateFiles)
        XCTAssertFalse(settings.writesIndividualEntryFiles)
        XCTAssertFalse(settings.writesExternalProviderSidecars)
        XCTAssertEqual(settings.effectiveDetailPolicy, .summary)
        XCTAssertTrue(settings.enabledRollupPeriods.isEmpty)
        XCTAssertEqual(settings.looseFormatsPerDate, 0)
        XCTAssertEqual(settings.exportFormats, [.markdown, .json])
        XCTAssertTrue(settings.archiveExportFiles)

        settings.dailyNoteInjection.enabled = false

        XCTAssertFalse(settings.dailyNotesOnlyModeEnabled)
        XCTAssertEqual(settings.effectiveFileExportMode, .summaryOnly)
        XCTAssertTrue(settings.archiveModeEnabled)
        XCTAssertEqual(settings.enabledRollupPeriods, [.range])
    }

    func testISOWeekPathsUseOwnerTimezoneAndPreserveCalendarYear() throws {
        let suite = "healthmd.tests.iso-week.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        let daily = LifecycleHarness.retain(DailyNoteInjectionSettings())
        settings.exportTimeZoneOverride = TimeZone(secondsFromGMT: 0)!
        settings.folderStructure = ISOWeekDateTokens.folderTemplate
        daily.filenamePattern = "{weekYear}/Week {week}/{date}"
        let parser = ISO8601DateFormatter()
        for (day, expected) in [
            ("2026-11-01", "2026/Week 44"),
            ("2027-01-01", "2026/Week 53"),
            ("2027-01-04", "2027/Week 01"),
            ("2029-12-31", "2030/Week 01"),
        ] {
            let date = try XCTUnwrap(parser.date(from: day + "T12:00:00Z"))
            XCTAssertEqual(settings.formatFolderPath(for: date), expected)
            XCTAssertEqual(settings.formatFilename(for: date), day)
            XCTAssertEqual(daily.formatFilename(for: date, timeZone: TimeZone(secondsFromGMT: 0)!), "\(expected)/\(day)")
        }
        let boundary = try XCTUnwrap(parser.date(from: "2027-01-04T00:30:00Z"))
        settings.exportTimeZoneOverride = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        XCTAssertEqual(settings.formatFolderPath(for: boundary), "2026/Week 53")
        XCTAssertEqual(settings.formatFilename(for: boundary), "2027-01-03")
    }

    func testDailyNotesOnlyAllowsFileDestinationWithoutAggregateFormats() throws {
        let suiteName = "healthmd.tests.daily-note-only-no-formats.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.exportFormats = []
        XCTAssertFalse(settings.hasFileDestinationOutput)

        settings.dailyNoteInjection.enabled = true
        settings.dailyNoteInjection.dailyNotesOnly = true

        XCTAssertTrue(settings.hasFileDestinationOutput)
        XCTAssertEqual(settings.effectiveFileExportMode, .dailyNotesOnly)
    }

    func testDailyNoteInjectionDisabledStatePersistsAfterToggleOff() throws {
        let suiteName = "healthmd.tests.daily-note-injection-persistence.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))

        settings.dailyNoteInjection.enabled = true
        XCTAssertTrue(waitForPersistedDailyNoteInjection(true, in: defaults))

        settings.dailyNoteInjection.enabled = false
        XCTAssertTrue(waitForPersistedDailyNoteInjection(false, in: defaults))

        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertFalse(
            reloaded.dailyNoteInjection.enabled,
            "Disabling Daily Note Injection should persist the post-toggle false value"
        )
    }

    private func waitForPersistedDailyNoteInjection(
        _ expectedEnabled: Bool,
        in defaults: UserDefaults,
        timeout: TimeInterval = 1
    ) -> Bool {
        let key = "advancedExportSettings.dailyNoteInjection"
        let deadline = Date(timeIntervalSinceNow: timeout)

        repeat {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
            if let data = defaults.data(forKey: key),
               let persisted = try? JSONDecoder().decode(DailyNoteInjectionSettings.self, from: data),
               persisted.enabled == expectedEnabled {
                return true
            }
        } while Date() < deadline

        return false
    }
}

// MARK: - MetricSelectionState Observation Tests

final class MetricSelectionStateObservationTests: XCTestCase {
    private var cancellables: Set<AnyCancellable> = []

    override func tearDown() {
        cancellables.removeAll()
        super.tearDown()
    }

    func testToggleMetricPublishesChangeForLiveCounterUpdates() {
        let state = MetricSelectionState()
        LifecycleHarness.retain(state)

        guard let metric = HealthMetrics.all.first(where: { !$0.isPendingAppleApproval }) else {
            return XCTFail("Expected at least one metric available for selection")
        }

        let initialCount = state.totalEnabledCount
        let published = expectation(description: "Metric selection publishes a live counter update")
        published.assertForOverFulfill = false

        state.objectWillChange
            .sink { _ in
                published.fulfill()
            }
            .store(in: &cancellables)

        state.toggleMetric(metric.id)

        wait(for: [published], timeout: 1.0)
        XCTAssertEqual(state.totalEnabledCount, initialCount - 1)
    }
}

// MARK: - DailyNoteInjectionSettings Tests
// Static instances avoid the macOS 26 / Swift 6 ObservableObject deinit crash.

final class DailyNoteInjectionSettingsTests: XCTestCase {

    // Static read-only instances to avoid the macOS 26 / Swift 6 ObservableObject
    // deinit crash. These are immutable shared fixtures — per-test factories are
    // not needed because no test mutates them. See docs/testing/lifecycle-audit.md.
    private static let defaultSettings = LifecycleHarness.create({ DailyNoteInjectionSettings() })
    // resetSettings: migrated to per-test factory (mutable, used only in testReset)
    private static let yearMonthDaySettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.filenamePattern = "{year}/{month}/{day}"
        return s
    }()
    private static let quarterSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.filenamePattern = "{date}_{quarter}"
        return s
    }()
    private static let twoDigitYearSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.filenamePattern = "{day}-{month}-{YR}"
        return s
    }()
    private static let dailyFolderSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.folderPath = "Daily"
        return s
    }()
    private static let emptyFolderSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.folderPath = ""
        return s
    }()
    private static let testDate: Date = {
        var comps = DateComponents()
        comps.year = 2026; comps.month = 3; comps.day = 27
        return Calendar.current.date(from: comps)!
    }()

    private static let julyDate: Date = {
        var comps = DateComponents()
        comps.year = 2026; comps.month = 7; comps.day = 27
        return Calendar.current.date(from: comps)!
    }()

    func testDefaults() {
        let s = Self.defaultSettings
        XCTAssertFalse(s.enabled)
        XCTAssertEqual(s.folderPath, "Daily")
        XCTAssertEqual(s.filenamePattern, "{date}")
        XCTAssertFalse(s.createIfMissing)
        XCTAssertFalse(s.dailyNotesOnly)
    }

    func testReset() {
        let s = LifecycleHarness.create({ DailyNoteInjectionSettings() }) { s in
            s.enabled = true
            s.folderPath = "Custom"
            s.filenamePattern = "{year}-{month}-{day}"
            s.createIfMissing = true
            s.dailyNotesOnly = true
        }
        s.reset()
        XCTAssertFalse(s.enabled)
        XCTAssertEqual(s.folderPath, "Daily")
        XCTAssertEqual(s.filenamePattern, "{date}")
        XCTAssertFalse(s.createIfMissing)
        XCTAssertFalse(s.dailyNotesOnly)
    }

    func testFormatFilename_defaultPattern() {
        let s = LifecycleHarness.create({ DailyNoteInjectionSettings() })
        XCTAssertEqual(s.formatFilename(for: Self.testDate), "2026-03-27")
    }

    func testFormatFilename_yearMonthDay() {
        XCTAssertEqual(Self.yearMonthDaySettings.formatFilename(for: Self.testDate), "2026/03/27")
    }

    func testFormatFilename_twoDigitYear() {
        XCTAssertEqual(Self.twoDigitYearSettings.formatFilename(for: Self.testDate), "27-03-26")
    }

    func testFormatFilename_quarter() {
        XCTAssertEqual(Self.quarterSettings.formatFilename(for: Self.testDate), "2026-03-27_Q1")
        XCTAssertEqual(Self.quarterSettings.formatFilename(for: Self.julyDate), "2026-07-27_Q3")
    }

    func testPreviewPath_noSubfolder() {
        XCTAssertEqual(Self.dailyFolderSettings.previewPath(for: Self.testDate), "Daily/2026-03-27.md")
    }

    func testPreviewPath_ignoresHealthSubfolderAndStaysVaultRelative() {
        XCTAssertEqual(Self.dailyFolderSettings.previewPath(for: Self.testDate, healthSubfolder: "Health"), "Daily/2026-03-27.md")
    }

    func testPreviewPath_emptyFolderPath() {
        XCTAssertEqual(Self.emptyFolderSettings.previewPath(for: Self.testDate), "2026-03-27.md")
    }

    func testCodable() throws {
        let settings = LifecycleHarness.create({ DailyNoteInjectionSettings() }) { s in
            s.enabled = true
            s.folderPath = "Journal"
            s.filenamePattern = "{date}"
            s.createIfMissing = true
            s.dailyNotesOnly = true
        }

        let data = try JSONEncoder().encode(settings)
        let decoded = try JSONDecoder().decode(DailyNoteInjectionSettings.self, from: data)
        LifecycleHarness.retain(decoded)

        XCTAssertTrue(decoded.enabled)
        XCTAssertEqual(decoded.folderPath, "Journal")
        XCTAssertEqual(decoded.filenamePattern, "{date}")
        XCTAssertTrue(decoded.createIfMissing)
        XCTAssertTrue(decoded.dailyNotesOnly)
    }

    func testLegacyCodableDefaultsDailyNotesOnlyOff() throws {
        let data = Data("""
        {
          "enabled": true,
          "folderPath": "Daily",
          "filenamePattern": "{date}",
          "createIfMissing": false,
          "injectMarkdownSections": false
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(DailyNoteInjectionSettings.self, from: data)
        LifecycleHarness.retain(decoded)

        XCTAssertFalse(decoded.dailyNotesOnly)
    }
}

// MARK: - IndividualTrackingSettings Tests
// Static read-only instances avoid the macOS 26 / Swift 6 ObservableObject deinit
// crash. Mutable instances (toggleSettings, resetSettings) use per-test factories
// via LifecycleHarness.create() for test isolation. See docs/testing/lifecycle-audit.md.

final class IndividualTrackingSettingsTests: XCTestCase {

    private static let defaultSettings = LifecycleHarness.create({ IndividualTrackingSettings() })

    private static let globalDisabledWithWeight: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.globalEnabled = false
        s.setTrackIndividually("weight", enabled: true)
        return s
    }()

    private static let globalEnabledWithWeight: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.globalEnabled = true
        s.setTrackIndividually("weight", enabled: true)
        return s
    }()

    private static let globalEnabledEmpty: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.globalEnabled = true
        return s
    }()

    // toggleSettings: migrated to per-test factory (mutable, used in testToggleMetric)

    private static let threeMetrics: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.globalEnabled = true
        s.setTrackIndividually("weight", enabled: true)
        s.setTrackIndividually("blood_glucose", enabled: true)
        s.setTrackIndividually("steps", enabled: true)
        return s
    }()

    // resetSettings: migrated to per-test factory (mutable, used in testReset)

    private static let categoryFolderSettings: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.useCategoryFolders = true
        return s
    }()

    private static let noCategoryFolderSettings: IndividualTrackingSettings = {
        let s = IndividualTrackingSettings()
        s.useCategoryFolders = false
        return s
    }()

    private static let filenameSettings = IndividualTrackingSettings()

    private static let weightMetric = HealthMetricDefinition(
        id: "weight", name: "Weight", category: .bodyMeasurements,
        unit: "kg", healthKitIdentifier: nil, metricType: .quantity, aggregation: .mostRecent
    )

    private static let testDate: Date = {
        var comps = DateComponents()
        comps.year = 2026; comps.month = 3; comps.day = 27
        comps.hour = 10; comps.minute = 30
        return Calendar.current.date(from: comps)!
    }()

    func testDefaults() {
        XCTAssertFalse(Self.defaultSettings.globalEnabled)
        XCTAssertTrue(Self.defaultSettings.metricConfigs.isEmpty)
        XCTAssertEqual(Self.defaultSettings.entriesFolder, "entries")
        XCTAssertTrue(Self.defaultSettings.useCategoryFolders)
    }

    func testShouldTrackIndividually_globalDisabled() {
        XCTAssertFalse(Self.globalDisabledWithWeight.shouldTrackIndividually("weight"))
    }

    func testShouldTrackIndividually_enabled() {
        XCTAssertTrue(Self.globalEnabledWithWeight.shouldTrackIndividually("weight"))
    }

    func testShouldTrackIndividually_notConfigured() {
        XCTAssertFalse(Self.globalEnabledEmpty.shouldTrackIndividually("weight"))
    }

    func testToggleMetric() {
        let s = LifecycleHarness.create({ IndividualTrackingSettings() }) { s in
            s.globalEnabled = true
        }
        XCTAssertFalse(s.shouldTrackIndividually("blood_glucose"))
        s.toggleMetric("blood_glucose")
        XCTAssertTrue(s.shouldTrackIndividually("blood_glucose"))
        s.toggleMetric("blood_glucose")
        XCTAssertFalse(s.shouldTrackIndividually("blood_glucose"))
    }

    func testTotalEnabledCount() {
        XCTAssertEqual(Self.threeMetrics.totalEnabledCount, 3)
    }

    func testTotalEnabledCount_globalDisabled() {
        XCTAssertEqual(Self.globalDisabledWithWeight.totalEnabledCount, 0)
    }

    func testReset() {
        let s = LifecycleHarness.create({ IndividualTrackingSettings() }) { s in
            s.globalEnabled = true
            s.entriesFolder = "custom"
            s.useCategoryFolders = false
            s.filenameTemplate = "custom_{date}"
            s.setTrackIndividually("weight", enabled: true)
        }
        s.reset()
        XCTAssertFalse(s.globalEnabled)
        XCTAssertTrue(s.metricConfigs.isEmpty)
        XCTAssertEqual(s.entriesFolder, "entries")
        XCTAssertTrue(s.useCategoryFolders)
        XCTAssertEqual(s.filenameTemplate, "{date}_{time}_{metric}")
    }

    func testFolderPath_withCategoryFolders() {
        XCTAssertEqual(Self.categoryFolderSettings.folderPath(for: Self.weightMetric), "entries/body_measurements")
    }

    func testFolderPath_withoutCategoryFolders() {
        XCTAssertEqual(Self.noCategoryFolderSettings.folderPath(for: Self.weightMetric), "entries")
    }

    func testFilename_defaultTemplate() {
        let filename = Self.filenameSettings.filename(for: Self.weightMetric, date: Self.testDate, time: Self.testDate)
        XCTAssertEqual(filename, "2026_03_27_1030_weight.md")
    }

    /// Shared with Android: packages/contracts/individual-entry-filenames/path-matrix.json.
    func testFilename_matchesSharedPathMatrix() throws {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while !FileManager.default.fileExists(atPath: directory.appendingPathComponent("packages/contracts").path), directory.path != "/" {
            directory.deleteLastPathComponent()
        }
        let url = directory.appendingPathComponent("packages/contracts/individual-entry-filenames/path-matrix.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(root["cases"] as? [[String: String]])
        XCTAssertFalse(cases.isEmpty)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let parser = DateFormatter()
        parser.calendar = calendar
        parser.timeZone = calendar.timeZone
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        for entry in cases {
            let settings = IndividualTrackingSettings()
            settings.filenameTemplate = try XCTUnwrap(entry["template"])
            let category = try XCTUnwrap(HealthMetricCategory(rawValue: try XCTUnwrap(entry["appleCategory"])))
            let metric = HealthMetricDefinition(
                id: try XCTUnwrap(entry["appleMetricId"]), name: "", category: category,
                unit: "", healthKitIdentifier: nil, metricType: .quantity, aggregation: .mostRecent
            )
            let date = try XCTUnwrap(parser.date(from: try XCTUnwrap(entry["localDateTime"])))
            XCTAssertEqual(
                settings.filename(for: metric, date: date, time: date, calendarTimeZone: calendar.timeZone),
                entry["expectedFileName"]
            )
            XCTAssertEqual(settings.folderPath(for: metric), entry["expectedFolder"])
            // Absent only for workout notes, whose type still differs between the platforms.
            if let expectedType = entry["expectedType"] {
                let sample = IndividualHealthSample(
                    metricId: metric.id, metricName: "", category: category, timestamp: date, value: 1.0, unit: ""
                )
                let content = IndividualEntryExporter().previewEntryContent(
                    for: sample, formatSettings: FormatCustomization(), calendarTimeZone: calendar.timeZone
                )
                XCTAssertTrue(content.components(separatedBy: "\n").contains("type: \(expectedType)"), content)
            } else {
                XCTAssertEqual(metric.id, "workouts")
            }
        }
    }

    func testCodable() throws {
        let settings = LifecycleHarness.create({ IndividualTrackingSettings() }) { s in
            s.globalEnabled = true
            s.entriesFolder = "data"
            s.setTrackIndividually("weight", enabled: true)
        }

        let data = try JSONEncoder().encode(settings)
        let decoded = try JSONDecoder().decode(IndividualTrackingSettings.self, from: data)
        LifecycleHarness.retain(decoded)

        XCTAssertTrue(decoded.globalEnabled)
        XCTAssertEqual(decoded.entriesFolder, "data")
        XCTAssertTrue(decoded.metricConfigs["weight"]?.trackIndividually ?? false)
    }

    func testIsSuggested() {
        XCTAssertTrue(IndividualTrackingSettings.isSuggested("daily_mood"))
        XCTAssertTrue(IndividualTrackingSettings.isSuggested("workouts"))
        XCTAssertTrue(IndividualTrackingSettings.isSuggested("blood_glucose"))
        XCTAssertFalse(IndividualTrackingSettings.isSuggested("steps"))
        XCTAssertFalse(IndividualTrackingSettings.isSuggested("weight"))
    }
}

// MARK: - StateOfMindEntry Tests

final class StateOfMindEntryTests: XCTestCase {

    func testValenceDescription_ranges() {
        let entry = makeEntry(valence: 0.7)
        XCTAssertEqual(entry.valenceDescription, "Very Pleasant")

        XCTAssertEqual(makeEntry(valence: -0.8).valenceDescription, "Very Unpleasant")
        XCTAssertEqual(makeEntry(valence: -0.4).valenceDescription, "Unpleasant")
        XCTAssertEqual(makeEntry(valence: 0.0).valenceDescription, "Neutral")
        XCTAssertEqual(makeEntry(valence: 0.4).valenceDescription, "Pleasant")
    }

    func testValencePercent() {
        XCTAssertEqual(makeEntry(valence: -1.0).valencePercent, 0)
        XCTAssertEqual(makeEntry(valence: 0.0).valencePercent, 50)
        XCTAssertEqual(makeEntry(valence: 1.0).valencePercent, 100)
    }

    func testCodable() throws {
        let entry = makeEntry(valence: 0.5, labels: ["Happy"], associations: ["Exercise"])
        let data = try JSONEncoder().encode(entry)
        let decoded = try JSONDecoder().decode(StateOfMindEntry.self, from: data)
        XCTAssertEqual(decoded.valence, 0.5)
        XCTAssertEqual(decoded.labels, ["Happy"])
        XCTAssertEqual(decoded.associations, ["Exercise"])
        XCTAssertEqual(decoded.kind, .dailyMood)
    }

    func testMindfulnessData_averageValence() {
        var mind = MindfulnessData()
        mind.stateOfMind = [
            makeEntry(valence: 0.5),
            makeEntry(valence: -0.5)
        ]
        XCTAssertEqual(mind.averageValence!, 0.0, accuracy: 0.001)
    }

    func testMindfulnessData_averageValence_empty() {
        let mind = MindfulnessData()
        XCTAssertNil(mind.averageValence)
    }

    func testMindfulnessData_allLabels() {
        var mind = MindfulnessData()
        mind.stateOfMind = [
            makeEntry(valence: 0.5, labels: ["Happy", "Calm"]),
            makeEntry(valence: -0.3, labels: ["Anxious", "Happy"])
        ]
        let labels = mind.allLabels
        XCTAssertEqual(labels.count, 3) // Anxious, Calm, Happy (sorted, deduplicated)
        XCTAssertEqual(labels, ["Anxious", "Calm", "Happy"])
    }

    // MARK: - Helpers

    private func makeEntry(
        valence: Double,
        labels: [String] = [],
        associations: [String] = []
    ) -> StateOfMindEntry {
        StateOfMindEntry(
            timestamp: Date(),
            kind: .dailyMood,
            valence: valence,
            labels: labels,
            associations: associations
        )
    }
}

// MARK: - WorkoutData Tests

final class WorkoutDataTests: XCTestCase {

    func testWorkoutTypeName() {
        let workout = WorkoutData(workoutType: .running, startTime: Date(), duration: 1800, calories: 320, distance: 5000)
        XCTAssertEqual(workout.workoutTypeName, "Running")
    }

    func testAllWorkoutTypes_haveDisplayNames() {
        for type in WorkoutType.allCases {
            XCTAssertFalse(type.displayName.isEmpty, "\(type.rawValue) should have a display name")
        }
    }

    func testCodable() throws {
        let workout = WorkoutData(
            workoutType: .cycling,
            healthKitActivityType: "cycling",
            healthKitActivityTypeRawValue: 13,
            startTime: Date(),
            duration: 3600,
            calories: 500,
            distance: 20_000
        )
        let data = try JSONEncoder().encode(workout)
        let decoded = try JSONDecoder().decode(WorkoutData.self, from: data)
        XCTAssertEqual(decoded.workoutType, .cycling)
        XCTAssertEqual(decoded.healthKitActivityType, "cycling")
        XCTAssertEqual(decoded.healthKitActivityTypeRawValue, 13)
        XCTAssertEqual(decoded.duration, 3600)
        XCTAssertEqual(decoded.calories, 500)
        XCTAssertEqual(decoded.distance, 20_000)
    }

    func testCodable_decodesLegacyWorkoutWithoutHealthKitIdentity() throws {
        let json = #"{"id":"00000000-0000-0000-0000-000000000001","workoutType":"running","startTime":0,"duration":1800}"#
        let decoded = try JSONDecoder().decode(WorkoutData.self, from: Data(json.utf8))

        XCTAssertEqual(decoded.workoutType, .running)
        XCTAssertNil(decoded.healthKitActivityType)
        XCTAssertNil(decoded.healthKitActivityTypeRawValue)
    }

    func testUnknownHealthKitActivity_hasDistinctExportNames() {
        let workout = WorkoutData(
            workoutType: .other,
            healthKitActivityTypeRawValue: 99999,
            startTime: Date(),
            duration: 600,
            calories: nil,
            distance: nil
        )

        XCTAssertEqual(workout.workoutTypeName, "Unknown HealthKit Activity")
        XCTAssertEqual(workout.workoutSportName, "healthkit-99999")
    }

    func testHealthKitOther_remainsOther() {
        let workout = WorkoutData(
            workoutType: .other,
            healthKitActivityType: "other",
            healthKitActivityTypeRawValue: 3000,
            startTime: Date(),
            duration: 600,
            calories: nil,
            distance: nil
        )

        XCTAssertEqual(workout.workoutTypeName, "Other")
        XCTAssertEqual(workout.workoutSportName, "other")
    }
}

// MARK: - SubData hasData Tests

final class SubDataHasDataTests: XCTestCase {

    func testSleepData_hasData() {
        var sleep = SleepData()
        XCTAssertFalse(sleep.hasData)
        sleep.deepSleep = 3600
        XCTAssertTrue(sleep.hasData)
    }

    func testActivityData_hasData() {
        var activity = ActivityData()
        XCTAssertFalse(activity.hasData)
        activity.vo2Max = 42.5
        XCTAssertTrue(activity.hasData)
    }

    func testHeartData_hasData() {
        var heart = HeartData()
        XCTAssertFalse(heart.hasData)
        heart.hrv = 38.5
        XCTAssertTrue(heart.hasData)
    }

    func testVitalsData_hasData() {
        var vitals = VitalsData()
        XCTAssertFalse(vitals.hasData)
        vitals.bloodGlucoseAvg = 95.0
        XCTAssertTrue(vitals.hasData)
    }

    func testVitalsData_bloodPressureSamplesCountAsData() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let vitals = VitalsData(
            bloodPressureSamples: [
                BloodPressureSample(systolic: 120, diastolic: 80, startDate: date, endDate: date)
            ]
        )

        XCTAssertTrue(vitals.hasData)
    }

    func testVitalsData_convenienceProperties() {
        var vitals = VitalsData()
        vitals.respiratoryRateAvg = 14.5
        vitals.bloodOxygenAvg = 0.98
        vitals.bodyTemperatureAvg = 36.8
        vitals.bloodPressureSystolicAvg = 120
        vitals.bloodPressureDiastolicAvg = 80
        vitals.bloodGlucoseAvg = 95

        XCTAssertEqual(vitals.respiratoryRate, 14.5)
        XCTAssertEqual(vitals.bloodOxygen, 0.98)
        XCTAssertEqual(vitals.bodyTemperature, 36.8)
        XCTAssertEqual(vitals.bloodPressureSystolic, 120)
        XCTAssertEqual(vitals.bloodPressureDiastolic, 80)
        XCTAssertEqual(vitals.bloodGlucose, 95)
    }

    func testBodyData_hasData() {
        var body = BodyData()
        XCTAssertFalse(body.hasData)
        body.bmi = 22.5
        XCTAssertTrue(body.hasData)
    }

    func testNutritionData_hasData() {
        var nutrition = NutritionData()
        XCTAssertFalse(nutrition.hasData)
        nutrition.caffeine = 200
        XCTAssertTrue(nutrition.hasData)
    }

    func testMindfulnessData_hasData() {
        var mind = MindfulnessData()
        XCTAssertFalse(mind.hasData)
        mind.stateOfMind = [StateOfMindEntry(timestamp: Date(), kind: .dailyMood, valence: 0.5, labels: [], associations: [])]
        XCTAssertTrue(mind.hasData)
    }

    func testMobilityData_hasData() {
        var mobility = MobilityData()
        XCTAssertFalse(mobility.hasData)
        mobility.sixMinuteWalkDistance = 500
        XCTAssertTrue(mobility.hasData)
    }

    func testHearingData_hasData() {
        var hearing = HearingData()
        XCTAssertFalse(hearing.hasData)
        hearing.environmentalSoundLevel = 55
        XCTAssertTrue(hearing.hasData)
    }
}
