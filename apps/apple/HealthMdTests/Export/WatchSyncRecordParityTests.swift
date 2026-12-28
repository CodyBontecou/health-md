//
//  WatchSyncRecordParityTests.swift
//  HealthMdTests
//
//  The Apple Watch API sync builds its daily records without the iPhone exporter
//  (Packages/HealthMdWatchSync). This pins that record to what the iPhone JSONExporter
//  produces for the same values, so a receiver sees one daily shape from both devices.
//

import XCTest
@testable import HealthMd

final class WatchSyncRecordParityTests: XCTestCase {
    private static let fixtureURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // Export
        .deletingLastPathComponent() // HealthMdTests
        .deletingLastPathComponent() // apps/apple
        .appendingPathComponent("Packages/HealthMdWatchSync/Tests/HealthMdWatchSyncTests/Fixtures/watch-api-export-v1.json")

    private static let metric: FormatCustomization = {
        let customization = FormatCustomization()
        customization.unitPreference = .metric
        return customization
    }()

    /// The same synthetic values as the Watch package's golden fixture.
    private var watchEquivalentDay: HealthData {
        var data = HealthData(date: ExportFixtures.referenceDate, timeContext: ExportFixtures.timeContext)
        var activity = ActivityData()
        activity.steps = 8412
        activity.activeCalories = 512.5
        activity.exerciseMinutes = 32
        activity.standHours = 9
        data.activity = activity
        var heart = HeartData()
        heart.restingHeartRate = 54
        heart.hrv = 48.25
        data.heart = heart
        var vitals = VitalsData()
        vitals.bloodOxygenAvg = 0.975
        vitals.bloodOxygenMin = 0.94
        vitals.bloodOxygenMax = 0.99
        data.vitals = vitals
        return data
    }

    func testWatchDailyRecordMatchesIPhoneSummaryRecord() throws {
        let fixture = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: Self.fixtureURL)) as? [String: Any]
        )
        XCTAssertEqual(fixture["daily_record_schema_version"] as? Int, HealthMdExportSchema.appleV8Version)
        let watchRecord = try XCTUnwrap((fixture["records"] as? [[String: Any]])?.first)

        let iPhoneData = try watchEquivalentDay.appleV8Projection().toJSONDataThrowing(
            customization: Self.metric, outputFormatting: [.sortedKeys]
        )
        let iPhoneRecord = try XCTUnwrap(JSONSerialization.jsonObject(with: iPhoneData) as? [String: Any])

        XCTAssertEqual(
            Set(watchRecord.keys), Set(iPhoneRecord.keys),
            "Top-level keys differ: watch-only \(Set(watchRecord.keys).subtracting(iPhoneRecord.keys)), " +
            "iPhone-only \(Set(iPhoneRecord.keys).subtracting(watchRecord.keys))"
        )
        for key in iPhoneRecord.keys.sorted() {
            XCTAssertEqual(
                watchRecord[key] as? NSObject, iPhoneRecord[key] as? NSObject,
                "Record member \(key) differs between the Watch sync and the iPhone exporter"
            )
        }
    }
}
