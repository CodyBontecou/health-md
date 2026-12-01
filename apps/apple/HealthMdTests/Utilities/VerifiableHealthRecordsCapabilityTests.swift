//
//  VerifiableHealthRecordsCapabilityTests.swift
//  HealthMdTests
//
//  Keeps Clinical Health Records signing, privacy text, and source gates in
//  agreement: the iOS app ships them together, every other HealthKit target
//  (watch, widgets) must never declare the managed entitlement.
//

import Foundation
import XCTest
@testable import HealthMd

final class HealthRecordsCapabilityTests: XCTestCase {

    private static let projectRoot: URL = {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // Utilities/
            .deletingLastPathComponent()  // HealthMdTests/
            .deletingLastPathComponent()  // app/
    }()

    func testIOSAppDeclaresBaseHealthKitAndHealthRecordsAccess() throws {
        let entitlements = try plistDictionary("HealthMd/HealthMd.entitlements")

        XCTAssertEqual(
            entitlements["com.apple.developer.healthkit"] as? Bool,
            true,
            "The iOS app must retain ordinary HealthKit access."
        )
        XCTAssertEqual(
            entitlements["com.apple.developer.healthkit.access"] as? [String],
            ["health-records", "verifiable-health-records"],
            "The iOS app must request exactly health-records and the Apple-approved verifiable-health-records."
        )
    }

    func testNonAppHealthKitTargetsOmitManagedHealthRecordsAccess() throws {
        // watchOS has no Health Records API; a stray (even empty) access key on these
        // targets makes their provisioning profiles disagree with the app's.
        let entitlementPaths = [
            "HealthMdWatch/HealthMdWatch.entitlements",
            "HealthMdWidgets/HealthMdWidgets.entitlements",
            "HealthMdWatchWidgets/HealthMdWatchWidgets.entitlements",
        ]

        for path in entitlementPaths {
            let entitlements = try plistDictionary(path)
            XCTAssertNil(
                entitlements["com.apple.developer.healthkit.access"],
                "\(path) must not declare managed Health Records access."
            )
        }
    }

    func testIOSAppDeclaresClinicalRecordsPrivacyDescription() throws {
        let info = try plistDictionary("HealthMd/Info.plist")
        let clinical = try XCTUnwrap(
            info["NSHealthClinicalHealthRecordsShareUsageDescription"] as? String,
            "Requesting clinical types without this description terminates the app."
        )
        XCTAssertFalse(clinical.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        XCTAssertNotNil(
            info["NSHealthShareUsageDescription"],
            "Ordinary Apple Health read access still requires its privacy description."
        )
    }

    func testEveryIOSAppBuildConfigurationEnablesHealthRecordsSourceFlags() throws {
        let project = try source("HealthMd.xcodeproj/project.pbxproj")
        let configurations = project.components(separatedBy: "isa = XCBuildConfiguration;")
        let appConfigurations = configurations.filter {
            $0.contains("INFOPLIST_FILE = HealthMd/Info.plist;")
                || $0.contains("INFOPLIST_FILE = \"$(HEALTHMD_IOS_INFO_PLIST)\";")
        }

        XCTAssertEqual(
            appConfigurations.count,
            4,
            "Expected Debug, Release, Debug-iOS, and Release-iOS configurations for the iOS app."
        )

        for configuration in appConfigurations {
            if configuration.contains("INFOPLIST_FILE = \"$(HEALTHMD_IOS_INFO_PLIST)\";") {
                XCTAssertTrue(
                    configuration.contains("HEALTHMD_IOS_INFO_PLIST = HealthMd/Info.plist;"),
                    "The UI-test override must default to the canonical iOS app privacy plist."
                )
            }
            XCTAssertTrue(
                configuration.contains("CODE_SIGN_ENTITLEMENTS = HealthMd/HealthMd.entitlements;"),
                "Every iOS app configuration must sign with HealthMd/HealthMd.entitlements."
            )
            XCTAssertTrue(
                configuration.contains("HEALTHMD_HEALTH_RECORDS_ACCESS"),
                "Clinical Health Records source must be enabled in every iOS app configuration."
            )
            XCTAssertTrue(
                configuration.contains("HEALTHMD_VERIFIABLE_HEALTH_RECORDS_ENTITLEMENT"),
                "Verifiable Health Records source must be enabled in every iOS app configuration."
            )
        }

        // Only configurations signed with the app entitlements may switch the source on.
        for configuration in configurations
        where !configuration.contains("CODE_SIGN_ENTITLEMENTS = HealthMd/HealthMd.entitlements;") {
            XCTAssertFalse(configuration.contains("HEALTHMD_HEALTH_RECORDS_ACCESS"))
            XCTAssertFalse(configuration.contains("HEALTHMD_VERIFIABLE_HEALTH_RECORDS_ENTITLEMENT"))
        }
    }

    @MainActor
    func testProductionHealthStoreAdapterMatchesBuildGate() {
        #if os(iOS)
        XCTAssertTrue(ClinicalHealthRecordsBuildConfiguration.isEnabled)
        #else
        XCTAssertFalse(ClinicalHealthRecordsBuildConfiguration.isEnabled)
        #endif
        let enabled = ClinicalHealthRecordsBuildConfiguration.isEnabled
        XCTAssertEqual(HealthMetricCategory.availableCases.contains(.clinicalRecords), enabled)
        XCTAssertEqual(HealthMetricCategory.availableCases.contains(.clinicalDocuments), enabled)
        XCTAssertEqual(
            HealthMetrics.availableMetricIDsInCurrentBuild.isSuperset(of: [
                "clinical_lab_result_records",
                "cda_documents",
                "verifiable_clinical_records",
            ]),
            enabled
        )

        let store = SystemHealthStoreAdapter()
        XCTAssertEqual(store.supportsCDADocuments, enabled)
        XCTAssertEqual(store.supportsVerifiableClinicalRecords, enabled)
        if !enabled {
            XCTAssertFalse(store.supportsHealthRecords)
        }
        // With the gate on, supportsHealthRecords still defers to
        // HKHealthStore.supportsHealthRecords(), which depends on device region.
    }

    private func projectFile(_ relativePath: String) -> URL {
        Self.projectRoot.appendingPathComponent(relativePath)
    }

    private func plistDictionary(_ relativePath: String) throws -> [String: Any] {
        let data = try Data(contentsOf: projectFile(relativePath))
        let object = try PropertyListSerialization.propertyList(from: data, options: [], format: nil)
        return try XCTUnwrap(object as? [String: Any], "\(relativePath) must be a plist dictionary.")
    }

    private func source(_ relativePath: String) throws -> String {
        try String(contentsOf: projectFile(relativePath), encoding: .utf8)
    }
}
