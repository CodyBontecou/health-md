//
//  RecoveryHRVRMSSDExportTests.swift
//  HealthMdTests
//
//  Recovery HRV (RMSSD, iOS 27+) is exported next to SDNN HRV, never merged with it.
//

import XCTest
@testable import HealthMd

final class RecoveryHRVRMSSDExportTests: XCTestCase {
    private static let customization = FormatCustomization()

    private func day(rmssd: Double?, samples: Bool) -> HealthData {
        var data = HealthData(date: Date(timeIntervalSince1970: 1_750_000_000))
        data.heart.hrv = 44.0
        data.heart.hrvRMSSD = rmssd
        if samples {
            data.heart.hrvSamples = [TimeSample(timestamp: data.date, value: 44)]
            data.heart.hrvRMSSDSamples = [
                TimeSample(timestamp: data.date, value: 55.5),
                TimeSample(timestamp: data.date.addingTimeInterval(600), value: 61.25),
            ]
        }
        return data
    }

    func testDailyValueIsDistinctFromSDNN() {
        let snapshot = day(rmssd: 52.34, samples: false).exportSnapshot(customization: Self.customization)
        let lines = snapshot.frontmatterLines(using: Self.customization.frontmatterConfig)
        XCTAssertTrue(lines.contains("hrv_ms: 44.0"))
        XCTAssertTrue(lines.contains("hrv_rmssd_ms: 52.3"))
        XCTAssertTrue(lines.contains("  hrv_rmssd_ms: ms"))
    }

    func testDetailedSamplesInJSONCSVAndMarkdown() throws {
        let data = day(rmssd: 52.3, samples: true)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(data.toJSON(customization: Self.customization).utf8)) as? [String: Any])
        let heart = try XCTUnwrap(json["heart"] as? [String: Any])
        XCTAssertEqual(heart["hrv"] as? Double, 44.0)
        XCTAssertEqual(heart["hrvRMSSD"] as? Double, 52.3)
        XCTAssertEqual((heart["hrvRMSSDSamples"] as? [[String: Any]])?.count, 2)
        XCTAssertEqual((heart["hrvSamples"] as? [[String: Any]])?.count, 1)

        let csv = data.toCSV(customization: Self.customization)
        XCTAssertTrue(csv.contains(",Heart,Recovery HRV (RMSSD),52.3,ms"))
        XCTAssertEqual(csv.components(separatedBy: ",Heart,Recovery HRV (RMSSD) Sample,").count - 1, 2)

        let md = data.toMarkdown(customization: Self.customization)
        XCTAssertTrue(md.contains("**Recovery HRV (RMSSD):** 52.3 ms"))
        XCTAssertTrue(md.contains("Recovery HRV (RMSSD) Samples (2 readings)"))
    }

    func testFieldOmittedWhenUnavailable() throws {
        let data = day(rmssd: nil, samples: false)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(data.toJSON(customization: Self.customization).utf8)) as? [String: Any])
        let heart = try XCTUnwrap(json["heart"] as? [String: Any])
        XCTAssertNil(heart["hrvRMSSD"])
        XCTAssertNil(heart["hrvRMSSDSamples"])
        XCTAssertFalse(data.toCSV(customization: Self.customization).contains("RMSSD"))
        XCTAssertFalse(data.toMarkdown(customization: Self.customization).contains("RMSSD"))
    }

    func testMetricDefinitionIsDistinctAndGatedToIOS27() throws {
        let metric = try XCTUnwrap(HealthMetrics.all.first { $0.id == "hrv_rmssd" })
        XCTAssertEqual(metric.name, "Recovery HRV (RMSSD)")
        XCTAssertEqual(metric.healthKitIdentifier, "HKQuantityTypeIdentifierHeartRateVariabilityRMSSD")
        XCTAssertEqual(metric.availability, .healthKit27)
        XCTAssertEqual(HealthMetricAvailability.healthKit27.minimumVersion(for: .iOS).majorVersion, 27)
        XCTAssertEqual(HealthMetricExportMapping.metricIdToFrontmatterKeys["hrv_rmssd"], ["hrv_rmssd_ms"])
    }
}
