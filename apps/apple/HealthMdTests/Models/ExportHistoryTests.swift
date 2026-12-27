//
//  ExportHistoryTests.swift
//  HealthMdTests
//
//  TDD tests for ExportHistoryEntry, ExportFailureReason, and FailedDateDetail.
//

import XCTest
@testable import HealthMd

final class ExportHistoryTests: XCTestCase {

    func testRecordResultIsIdempotentWhenJobKeyIsProvided() {
        let history = ExportHistoryManager.shared
        history.clearHistory()
        defer { history.clearHistory() }
        let jobID = UUID()
        let result = ExportOrchestrator.ExportResult(
            successCount: 1,
            totalCount: 1,
            failedDateDetails: [],
            formatsPerDate: 1
        )
        for _ in 0..<2 {
            ExportOrchestrator.recordResult(
                result,
                source: .macAgent,
                dateRangeStart: Date(),
                dateRangeEnd: Date(),
                idempotencyKey: jobID
            )
        }
        XCTAssertEqual(history.history.map(\.id), [jobID])
    }

    func testRecordResultPersistsTerminalCLIJobWithNoSuccessfulDays() {
        let history = ExportHistoryManager.shared
        history.clearHistory()
        defer { history.clearHistory() }
        let jobID = UUID()
        let details = ExportHistoryOperationDetails(
            kind: .rawExport,
            requestID: jobID,
            dateSelection: "exact_range",
            settingsPolicy: "requested_dates_only",
            failedDayCount: 2
        )
        let failedDate = Date()
        let result = ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: 2,
            failedDateDetails: [
                FailedDateDetail(date: failedDate, reason: .healthKitError)
            ],
            formatsPerDate: 0
        )

        ExportOrchestrator.recordResult(
            result,
            source: .macAgent,
            dateRangeStart: failedDate,
            dateRangeEnd: failedDate,
            targetLabel: "Health.md CLI",
            fileCount: 0,
            idempotencyKey: jobID,
            operationDetails: details
        )

        XCTAssertEqual(history.history.count, 1)
        XCTAssertEqual(history.history.first?.id, jobID)
        XCTAssertFalse(history.history.first?.success ?? true)
        XCTAssertEqual(history.history.first?.operationDetails, details)
    }

    // MARK: - ExportHistoryEntry

    func testEntry_fullSuccess() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 5,
            totalCount: 5,
            fileCount: 10
        )
        XCTAssertTrue(entry.isFullSuccess)
        XCTAssertFalse(entry.isPartialSuccess)
        XCTAssertTrue(entry.summaryDescription.contains("10"))
    }

    func testEntry_failedDetailsRejectFullSuccessEvenWhenCountsAndSuccessFlagMatch() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 2,
            totalCount: 2,
            failedDateDetails: [
                FailedDateDetail(
                    date: Date(),
                    reason: .fileWriteError,
                    errorDetails: GoogleDriveErrorID.partialCompletion.rawValue
                )
            ],
            exportTarget: .googleDrive,
            fileCount: 1
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertEqual(entry.presentationStatus, .partialSuccess)
    }

    func testEntry_cliRawExportUsesSentDaysInsteadOfZeroFiles() {
        let jobID = UUID()
        let details = ExportHistoryOperationDetails(
            kind: .rawExport,
            requestID: jobID,
            dateSelection: "exact_range",
            settingsPolicy: "requested_dates_only",
            profile: "canonical_source_records_v1",
            detailLevel: "lossless",
            metricIDs: ["steps", "heart_rate"],
            sourceIDs: ["apple_health"],
            partitionCount: 2,
            transferredBytes: 4_096,
            sampleCount: 12,
            recordCount: 14
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 2,
            totalCount: 2,
            targetLabel: "Health.md CLI",
            fileCount: 0,
            operationDetails: details
        )

        XCTAssertTrue(entry.isCLIRawDelivery)
        XCTAssertTrue(entry.isFullSuccess)
        XCTAssertEqual(entry.resultCountLabel, "Days Sent")
        XCTAssertEqual(entry.resultCountDescription, "2 of 2")
        XCTAssertTrue(entry.summaryDescription.contains("Sent 2 day"))
        XCTAssertFalse(entry.summaryDescription.contains("0 file"))
        XCTAssertEqual(entry.operationDetails?.requestID, jobID)
        XCTAssertEqual(entry.sourceLabelForDisplay, "Health.md CLI")
        XCTAssertEqual(entry.sourceIconForDisplay, "terminal.fill")
    }

    func testEntry_cliRawWarningsArePartialEvenWhenEveryDayWasSent() {
        let details = ExportHistoryOperationDetails(
            kind: .canonicalExtraction,
            requestID: UUID(),
            dateSelection: "all_available",
            settingsPolicy: "requested_dates_only",
            warningDayCount: 1
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 3,
            totalCount: 3,
            fileCount: 0,
            operationDetails: details
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertTrue(entry.summaryDescription.contains("Partial: sent 3/3 days"))
    }

    func testEntry_generatedFileMetricWarningsArePartial() {
        let details = ExportHistoryOperationDetails(
            kind: .generatedFiles,
            requestID: UUID(),
            dateSelection: "exact_range",
            settingsPolicy: "current_iphone_settings",
            partialFailureCount: 1
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 1,
            operationDetails: details
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
    }

    func testEntry_legacyCLIRawExportInfersDeliveryFromTarget() {
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            targetLabel: "Direct CLI raw response",
            fileCount: 0
        )

        XCTAssertTrue(entry.isCLIRawDelivery)
        XCTAssertEqual(entry.summaryDescription, "Sent 1 day(s) to CLI")
    }

    func testEntry_apiUploadUsesUploadedDaysInsteadOfZeroFiles() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            targetLabel: "api.example.com",
            exportTarget: .apiEndpoint,
            fileCount: 0
        )

        XCTAssertTrue(entry.isAPIEndpointDelivery)
        XCTAssertEqual(entry.resultCountLabel, "Days Uploaded")
        XCTAssertEqual(entry.resultCountDescription, "1 of 1")
        XCTAssertTrue(entry.summaryDescription.contains("Uploaded 1 day"))
        XCTAssertFalse(entry.summaryDescription.contains("0 file"))
    }

    func testEntry_legacyAPIUploadInfersEndpointFromHostname() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            targetLabel: "health.example.com",
            fileCount: 0
        )

        XCTAssertTrue(entry.isAPIEndpointDelivery)
        XCTAssertEqual(entry.resultCountLabel, "Days Uploaded")
    }

    func testEntry_dailyNotesOnlyUsesNoteSummaryAndCodableCounts() throws {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 2,
            totalCount: 2,
            fileCount: 0,
            dailyNoteUpdateCount: 2,
            dailyNoteSkipCount: 0
        )

        XCTAssertTrue(entry.summaryDescription.contains("Updated 2 daily note"))
        XCTAssertFalse(entry.summaryDescription.contains("0 file"))

        let decoded = try JSONDecoder().decode(
            ExportHistoryEntry.self,
            from: JSONEncoder().encode(entry)
        )
        XCTAssertEqual(decoded.dailyNoteUpdateCount, 2)
        XCTAssertEqual(decoded.dailyNoteSkipCount, 0)
    }

    func testEntry_terminalDailyNoteSkipsAreNotReportedAsFailure() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 2,
            failedDateDetails: [],
            fileCount: 0,
            dailyNoteUpdateCount: 0,
            dailyNoteSkipCount: 2
        )

        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertEqual(entry.summaryDescription, "Skipped 2 missing daily note(s)")
    }

    func testEntry_partialSuccess() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 3,
            totalCount: 5
        )
        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertTrue(entry.summaryDescription.contains("3"))
        XCTAssertTrue(entry.summaryDescription.contains("5"))
    }

    func testEntry_terminalFailureWithConfirmedFilesUsesPartialPresentation() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 2,
            failureReason: .fileWriteError,
            fileCount: 1
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertEqual(entry.presentationStatus, .partialSuccess)
        XCTAssertEqual(entry.localizedStatusDescription, "Partial success")
        XCTAssertEqual(entry.statusSystemImage, "exclamationmark.circle.fill")
        XCTAssertTrue(entry.summaryDescription.contains("1 generated file"))
        XCTAssertTrue(entry.summaryDescription.contains("0 of 2 data day"))
    }

    func testEntry_generatedFileWordingDistinguishesFilesFromDataDays() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 40
        )

        XCTAssertEqual(entry.resultCountLabel, "Generated Files")
        XCTAssertEqual(entry.generatedFileCountCompactDescription, "40 generated files")
        XCTAssertEqual(entry.dataDayCountDescription, "1 of 1 data day(s)")
        XCTAssertEqual(entry.resultCountDescription, "40 generated file(s) · 1 of 1 data day(s)")
        XCTAssertEqual(entry.summaryDescription, "Exported 40 generated file(s) from 1 data day(s)")
        XCTAssertTrue(entry.resultCountAccessibilityDescription.contains("40 generated file"))
        XCTAssertTrue(entry.resultCountAccessibilityDescription.contains("1 of 1 data day"))
    }

    func testEntry_informationalWorkoutPlanOmissionKeepsFullSuccess() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 3,
            partialFailures: [
                ExportPartialFailure(
                    date: Date(),
                    dataType: "HealthKit workout child 5F0741E3-68B1-4545-8549-48F6127F7F1F:workoutPlan",
                    dateRangeDescription: "2026-08-31",
                    errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
                    isInformational: true
                ),
                ExportPartialFailure(
                    date: Date(),
                    dataType: "HealthKit workout child 154B9A3E-E019-42C1-8467-BF0278B20974:workoutPlan",
                    dateRangeDescription: "2026-08-31",
                    errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
                    isInformational: true
                )
            ]
        )

        XCTAssertTrue(entry.isFullSuccess)
        XCTAssertFalse(entry.isPartialSuccess)
        XCTAssertEqual(
            entry.summaryDescription,
            "Exported 3 generated file(s) from 1 data day(s)"
        )
        // The omission stays visible in details for transparency.
        XCTAssertEqual(entry.partialFailures.count, 2)
    }

    func testEntry_informationalNotesWithDegradingFreeOperationDetailsStayFullSuccess() {
        // Direct iPhone→Mac transfers persist aggregate operation counts.
        // When those counts exclude informational omissions, an entry whose
        // only warnings are notes must stay a full success even though
        // `operationDetails` is present (its `hasWarnings` gate remains the
        // authority for genuinely degrading aggregates).
        let informational = ExportPartialFailure(
            date: Date(),
            dataType: "HealthKit workout child 5F0741E3-68B1-4545-8549-48F6127F7F1F:workoutPlan",
            dateRangeDescription: "2026-08-31",
            errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
            isInformational: true
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 2,
            partialFailures: [informational],
            operationDetails: ExportHistoryOperationDetails(
                kind: .generatedFiles,
                requestID: UUID(),
                dateSelection: "exact_range",
                settingsPolicy: "frozen",
                partitionCount: 1,
                transferredBytes: 128,
                sampleCount: 4,
                recordCount: 4,
                warningDayCount: 0,
                failedDayCount: 0,
                integrityWarningCount: 0,
                partialFailureCount: 0
            )
        )

        XCTAssertTrue(entry.isFullSuccess)
        XCTAssertFalse(entry.isPartialSuccess)
    }

    func testEntry_operationDetailsWarningCountsStillBlockFullSuccess() {
        let informational = ExportPartialFailure(
            date: Date(),
            dataType: "HealthKit workout child 5F0741E3-68B1-4545-8549-48F6127F7F1F:workoutPlan",
            dateRangeDescription: "2026-08-31",
            errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
            isInformational: true
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 2,
            partialFailures: [informational],
            operationDetails: ExportHistoryOperationDetails(
                kind: .generatedFiles,
                requestID: UUID(),
                dateSelection: "exact_range",
                settingsPolicy: "frozen",
                partitionCount: 1,
                transferredBytes: 128,
                warningDayCount: 1,
                failedDayCount: 0,
                integrityWarningCount: 0,
                partialFailureCount: 0
            )
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
    }

    func testEntry_degradingWarningStillBlocksFullSuccess() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            partialFailures: [
                ExportPartialFailure(
                    date: Date(),
                    dataType: "HealthKit workout child 5F0741E3-68B1-4545-8549-48F6127F7F1F:workoutPlan",
                    dateRangeDescription: "2026-08-31",
                    errorDescription: "WorkoutKit could not decode the workout plan attached to this workout (WorkoutKit.ImportError error 3).",
                    isInformational: true
                ),
                ExportPartialFailure(
                    date: Date(),
                    dataType: "workouts",
                    dateRangeDescription: "2026-08-31",
                    errorDescription: "HealthKit query failed"
                )
            ]
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
    }

    func testEntry_partialMetricFailure_isPartialAndSummarizesWarning() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            partialFailures: [
                ExportPartialFailure(
                    date: Date(),
                    dataType: "workouts",
                    dateRangeDescription: "2026-03-15 00:00:00 - 2026-03-15 23:59:59",
                    errorDescription: "HealthKit query failed"
                )
            ]
        )

        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertTrue(entry.isPartialSuccess)
        XCTAssertTrue(entry.summaryDescription.contains("warning"))
        XCTAssertTrue(entry.partialFailureSummary?.contains("workouts") ?? false)
    }

    func testEntry_failure() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 3,
            failureReason: .noVaultSelected
        )
        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertFalse(entry.isPartialSuccess)
        XCTAssertTrue(entry.summaryDescription.contains("vault"))
    }

    func testEntry_failureNoReason() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 1
        )
        XCTAssertFalse(entry.isFullSuccess)
        XCTAssertEqual(entry.failureReasonForDisplay, .unknown)
        XCTAssertEqual(entry.summaryDescription, "Export failed: Unknown error")
    }

    func testEntry_failureSummaryMakesFailureAndCauseExplicit() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 1,
            failureReason: .deviceLocked
        )

        XCTAssertEqual(entry.summaryDescription, "Export failed: Device locked")
        XCTAssertEqual(entry.failureReasonForDisplay, .deviceLocked)
        XCTAssertTrue(entry.failureRecoverySuggestion?.contains("Unlock") == true)
    }

    func testEntry_failureReasonFallsBackToFailedDateForLegacyHistory() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 1,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .accessDenied)
            ]
        )

        XCTAssertEqual(entry.failureReasonForDisplay, .accessDenied)
        XCTAssertEqual(entry.summaryDescription, "Export failed: Vault access denied")
    }

    func testEntry_apiEndpointNotConfiguredNamesTheActualCause() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 1,
            failureReason: .apiEndpointNotConfigured
        )

        XCTAssertEqual(entry.summaryDescription, "Export failed: API endpoint not configured")
        XCTAssertEqual(entry.failureReasonForDisplay, .apiEndpointNotConfigured)
        XCTAssertTrue(entry.failureRecoverySuggestion?.contains("Export → API Endpoint") == true)
    }

    func testEntry_decodesUnknownFailureReasonRawValueAsUnknown() throws {
        // History may be read by an older build; an unrecognized reason raw
        // value must not make the whole history undecodable.
        let newerReasonJSON = """
        {"id":"8A7F3B2E-1C1C-4D4D-9E9E-111111111111","timestamp":700000000,"source":"Scheduled","success":false,"dateRangeStart":700000000,"dateRangeEnd":700000000,"successCount":0,"totalCount":1,"failureReason":"api_quota_exceeded_future_case"}
        """
        let decoded = try JSONDecoder().decode(ExportHistoryEntry.self, from: Data(newerReasonJSON.utf8))

        XCTAssertEqual(decoded.failureReason, .unknown)

        let knownRawJSON = """
        {"id":"8A7F3B2E-1C1C-4D4D-9E9E-111111111111","timestamp":700000000,"source":"Scheduled","success":false,"dateRangeStart":700000000,"dateRangeEnd":700000000,"successCount":0,"totalCount":1,"failureReason":"api_endpoint_not_configured"}
        """
        let known = try JSONDecoder().decode(ExportHistoryEntry.self, from: Data(knownRawJSON.utf8))
        XCTAssertEqual(known.failureReason, .apiEndpointNotConfigured)
    }

    func testEntry_failureDiagnosticDetailsAreTrimmedAndDeduplicated() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 3,
            failureReason: .fileWriteError,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .fileWriteError, errorDetails: "  Disk is full.  "),
                FailedDateDetail(date: Date().addingTimeInterval(86_400), reason: .fileWriteError, errorDetails: "Disk is full."),
                FailedDateDetail(date: Date().addingTimeInterval(172_800), reason: .fileWriteError, errorDetails: "   ")
            ]
        )

        XCTAssertEqual(entry.failureDiagnosticDetails, ["Disk is full."])
        XCTAssertEqual(entry.failureListMessage, "Disk is full.")
    }

    func testEntry_knownFailureUsesRecoverySuggestionInHistoryList() {
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: false,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 0,
            totalCount: 1,
            failureReason: .deviceLocked,
            failedDateDetails: [
                FailedDateDetail(date: Date(), reason: .deviceLocked, errorDetails: "Protected data unavailable")
            ]
        )

        XCTAssertEqual(entry.failureListMessage, ExportFailureReason.deviceLocked.recoverySuggestion)
    }

    func testEntry_successDoesNotExposeFailureHelp() {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1
        )

        XCTAssertNil(entry.failureReasonForDisplay)
        XCTAssertNil(entry.failureRecoverySuggestion)
        XCTAssertNil(entry.failureListMessage)
        XCTAssertTrue(entry.failureDiagnosticDetails.isEmpty)
    }

    func testEntry_codable() throws {
        let pin = try makeSyntheticAppleExportEnginePin()
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 3,
            totalCount: 3,
            targetLabel: "MacBook Pro",
            exportTarget: .connectedMac,
            fileCount: 6,
            appleExportEnginePin: pin,
            profileName: "Morning"
        )
        let data = try JSONEncoder().encode(entry)
        let decoded = try JSONDecoder().decode(ExportHistoryEntry.self, from: data)
        XCTAssertEqual(decoded.id, entry.id)
        XCTAssertEqual(decoded.source, entry.source)
        XCTAssertEqual(decoded.success, entry.success)
        XCTAssertEqual(decoded.successCount, entry.successCount)
        XCTAssertEqual(decoded.totalCount, entry.totalCount)
        XCTAssertEqual(decoded.targetLabel, "MacBook Pro")
        XCTAssertEqual(decoded.exportTarget, .connectedMac)
        XCTAssertEqual(decoded.fileCount, 6)
        XCTAssertEqual(decoded.appleExportEnginePin, pin)
        XCTAssertEqual(decoded.profileName, "Morning")
        XCTAssertNil(decoded.operationDetails)

        var legacyObject = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        legacyObject.removeValue(forKey: "appleExportEnginePin")
        legacyObject.removeValue(forKey: "profileName")
        let legacy = try JSONDecoder().decode(
            ExportHistoryEntry.self,
            from: JSONSerialization.data(withJSONObject: legacyObject)
        )
        XCTAssertNil(legacy.appleExportEnginePin)
        XCTAssertNil(legacy.profileName)
    }

    func testAPIHistoryDestinationDescriptionRedactsCredentialsAndQuery() {
        let label = APIExportSettings.redactedEndpointDescription(
            for: "https://user:password@api.example.com:8443/v1/export?token=secret#fragment",
            fallback: "API Endpoint"
        )

        XCTAssertEqual(label, "https://api.example.com:8443/v1/export")
        XCTAssertFalse(label.contains("user"))
        XCTAssertFalse(label.contains("password"))
        XCTAssertFalse(label.contains("secret"))
        XCTAssertFalse(label.contains("fragment"))
    }

    func testEntry_codablePreservesCLIOperationDetails() throws {
        let details = ExportHistoryOperationDetails(
            kind: .canonicalExtraction,
            requestID: UUID(),
            dateSelection: "all_available",
            settingsPolicy: "requested_dates_only",
            profile: "health_data_projection",
            detailLevel: "summary",
            metricIDs: ["steps", "heart_rate", "steps"],
            categoryIDs: ["activity"],
            sourceIDs: ["apple_health"],
            objectPaths: ["daily.activity"],
            fieldPointers: ["/daily/activity/steps"],
            partitionCount: 3,
            transferredBytes: 8_192,
            sampleCount: 40,
            recordCount: 41,
            warningDayCount: 1,
            failedDayCount: 0,
            integrityWarningCount: 2,
            partialFailureCount: 1
        )
        let entry = ExportHistoryEntry(
            source: .macAgent,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 2,
            totalCount: 2,
            fileCount: 0,
            operationDetails: details
        )

        let data = try JSONEncoder().encode(entry)
        let decoded = try JSONDecoder().decode(ExportHistoryEntry.self, from: data)
        XCTAssertEqual(decoded.operationDetails, details)
        XCTAssertEqual(decoded.operationDetails?.metricIDs, ["heart_rate", "steps"])

        var legacyObject = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        legacyObject.removeValue(forKey: "operationDetails")
        let legacy = try JSONDecoder().decode(
            ExportHistoryEntry.self,
            from: JSONSerialization.data(withJSONObject: legacyObject)
        )
        XCTAssertNil(legacy.operationDetails)
    }

    func testOperationDetailsBoundsPersistedRequestScope() {
        let details = ExportHistoryOperationDetails(
            kind: .canonicalExtraction,
            requestID: UUID(),
            dateSelection: "exact_range",
            settingsPolicy: "requested_dates_only",
            metricIDs: (0..<600).map { "metric_\($0)" },
            objectPaths: [String(repeating: "x", count: 1_025)] +
                (0..<150).map { "object.\($0)" },
            fieldPointers: (0..<300).map { "/field/\($0)" }
        )

        XCTAssertEqual(details.metricIDs.count, 512)
        XCTAssertEqual(details.objectPaths.count, 128)
        XCTAssertEqual(details.fieldPointers.count, 256)
        XCTAssertFalse(details.objectPaths.contains(String(repeating: "x", count: 1_025)))
    }

    func testEntry_codablePreservesPartialFailures() throws {
        let entry = ExportHistoryEntry(
            source: .manual,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            partialFailures: [
                ExportPartialFailure(
                    date: Date(),
                    dataType: "sleep",
                    dateRangeDescription: "2026-03-15 00:00:00 - 2026-03-15 23:59:59",
                    errorDescription: "Protected data unavailable"
                )
            ]
        )

        let data = try JSONEncoder().encode(entry)
        let decoded = try JSONDecoder().decode(ExportHistoryEntry.self, from: data)

        XCTAssertEqual(decoded.partialFailures, entry.partialFailures)
        XCTAssertTrue(decoded.isPartialSuccess)
    }

    // MARK: - ExportSource

    func testExportSource_rawValues() {
        XCTAssertEqual(ExportSource.manual.rawValue, "Manual")
        XCTAssertEqual(ExportSource.scheduled.rawValue, "Scheduled")
        XCTAssertEqual(ExportSource.shortcut.rawValue, "Shortcut")
        XCTAssertEqual(ExportSource.macAgent.rawValue, "iPhone → Mac")
    }

    func testExportSource_icons() {
        XCTAssertFalse(ExportSource.manual.icon.isEmpty)
        XCTAssertFalse(ExportSource.scheduled.icon.isEmpty)
        XCTAssertFalse(ExportSource.shortcut.icon.isEmpty)
        XCTAssertFalse(ExportSource.macAgent.icon.isEmpty)
    }

    func testExportSource_codable() throws {
        for source in [ExportSource.manual, .scheduled, .shortcut, .macAgent] {
            let data = try JSONEncoder().encode(source)
            let decoded = try JSONDecoder().decode(ExportSource.self, from: data)
            XCTAssertEqual(decoded, source)
        }
    }

    // MARK: - ExportFailureReason

    func testAPIUploadFailureHasDestinationSpecificCopyAndRoundTrips() throws {
        let reason = ExportFailureReason.apiUploadFailed
        XCTAssertEqual(reason.shortDescription, "API upload failed")
        XCTAssertTrue(reason.detailedDescription.contains("API endpoint"))
        XCTAssertTrue(reason.recoverySuggestion.contains("credentials"))
        XCTAssertFalse(reason.alertMessage().contains("files"))
        XCTAssertEqual(try JSONDecoder().decode(ExportFailureReason.self,
            from: JSONEncoder().encode(reason)), reason)
        XCTAssertEqual(try JSONDecoder().decode(ExportFailureReason.self,
            from: Data("\"future_upload_reason\"".utf8)), .unknown)
        XCTAssertEqual(ExportFailureReason.fileWriteError.shortDescription, "File write failed")
    }

    func testFailureReason_shortDescriptions() {
        for reason in [ExportFailureReason.noVaultSelected, .accessDenied, .noHealthData,
                       .healthKitError, .deviceLocked, .fileWriteError, .backgroundTaskExpired, .unknown] {
            XCTAssertFalse(reason.shortDescription.isEmpty, "\(reason.rawValue) should have a short description")
        }
    }

    func testFailureReason_noDataUsesInformationalAlertCopy() {
        XCTAssertEqual(ExportFailureReason.noHealthData.alertTitle, "No Health Data Found")
        XCTAssertNotEqual(
            ExportFailureReason.noHealthData.alertTitle,
            ExportFailureReason.fileWriteError.alertTitle
        )
        XCTAssertTrue(ExportFailureReason.noHealthData.detailedDescription.contains("new or empty device"))
        XCTAssertTrue(ExportFailureReason.noHealthData.recoverySuggestion.contains("All Time"))
    }

    func testFailureReason_noDataAlertIncludesDescriptionAndRecovery() {
        let reason = ExportFailureReason.noHealthData
        XCTAssertEqual(reason.alertMessage(), "\(reason.detailedDescription)\n\n\(reason.recoverySuggestion)")
    }

    func testFailureReason_noDataAlertPreservesTechnicalDetailAndRecovery() {
        let reason = ExportFailureReason.noHealthData
        let detail = FailedDateDetail(date: Date(), reason: reason, errorDetails: "Synthetic query detail")
        XCTAssertEqual(reason.alertMessage(detail: detail), "\(detail.detailedMessage)\n\n\(reason.recoverySuggestion)")
    }

    func testFailureReason_otherAlertsPreserveOriginalDescriptionAndDetail() {
        for reason in [ExportFailureReason.noVaultSelected, .accessDenied, .healthKitError,
                       .deviceLocked, .fileWriteError, .backgroundTaskExpired,
                       .apiEndpointNotConfigured, .apiUploadFailed, .unknown] {
            XCTAssertEqual(reason.alertMessage(), reason.detailedDescription)
            let detail = FailedDateDetail(date: Date(), reason: reason, errorDetails: "Synthetic failure detail")
            XCTAssertEqual(reason.alertMessage(detail: detail), detail.detailedMessage)
        }
    }

    func testFailureReason_detailedDescriptions() {
        for reason in [ExportFailureReason.noVaultSelected, .accessDenied, .noHealthData,
                       .healthKitError, .deviceLocked, .fileWriteError, .backgroundTaskExpired, .unknown] {
            XCTAssertFalse(reason.detailedDescription.isEmpty, "\(reason.rawValue) should have a detailed description")
            XCTAssertTrue(
                reason.detailedDescription.count > reason.shortDescription.count,
                "\(reason.rawValue) detailed description should be longer than short description"
            )
        }
    }

    func testFailureReason_recoverySuggestionsAreActionable() {
        for reason in [ExportFailureReason.noVaultSelected, .accessDenied, .noHealthData,
                       .healthKitError, .deviceLocked, .fileWriteError, .backgroundTaskExpired, .unknown] {
            XCTAssertFalse(reason.recoverySuggestion.isEmpty, "\(reason.rawValue) should explain what to do next")
            XCTAssertNotEqual(reason.recoverySuggestion, reason.detailedDescription)
        }
    }

    func testFailureReason_codable() throws {
        let reasons: [ExportFailureReason] = [.noVaultSelected, .accessDenied, .noHealthData,
                                               .healthKitError, .deviceLocked, .fileWriteError,
                                               .backgroundTaskExpired, .unknown]
        for reason in reasons {
            let data = try JSONEncoder().encode(reason)
            let decoded = try JSONDecoder().decode(ExportFailureReason.self, from: data)
            XCTAssertEqual(decoded, reason)
        }
    }

    // MARK: - FailedDateDetail

    func testFailedDateDetail_dateString() {
        var comps = DateComponents()
        comps.year = 2026; comps.month = 3; comps.day = 27
        let date = Calendar.current.date(from: comps)!

        let detail = FailedDateDetail(date: date, reason: .noHealthData)
        XCTAssertEqual(detail.dateString, "2026-03-27")
    }

    func testFailedDateDetail_detailedMessageWithErrorDetails() {
        let detail = FailedDateDetail(
            date: Date(),
            reason: .unknown,
            errorDetails: "Connection timed out"
        )
        XCTAssertTrue(detail.detailedMessage.contains("Connection timed out"))
        XCTAssertTrue(detail.detailedMessage.contains("unexpected error"))
        XCTAssertFalse(detail.detailedMessage.contains(".."), "description period and the Details join must not double up")
        XCTAssertTrue(detail.detailedMessage.contains("section. Details: Connection timed out"))
    }

    func testFailedDateDetail_detailedMessageWithoutErrorDetails() {
        let detail = FailedDateDetail(date: Date(), reason: .noHealthData)
        XCTAssertEqual(detail.detailedMessage, ExportFailureReason.noHealthData.detailedDescription)
    }

    func testFailedDateDetail_codable() throws {
        let detail = FailedDateDetail(
            date: Date(),
            reason: .accessDenied,
            errorDetails: "some error"
        )
        let data = try JSONEncoder().encode(detail)
        let decoded = try JSONDecoder().decode(FailedDateDetail.self, from: data)
        XCTAssertEqual(decoded.reason, .accessDenied)
        XCTAssertEqual(decoded.errorDetails, "some error")
    }
}

final class ExportHistoryOutputBreakdownCompatibilityTests: XCTestCase {
    func testBreakdownRoundTripsWithoutChangingHealthDataSchema() throws {
        let breakdown = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            looseAggregateFileCount: 4,
            individualEntryFileCount: 35,
            dataDictionaryFileCount: 1
        )
        let entry = ExportHistoryEntry(
            source: .scheduled,
            success: true,
            dateRangeStart: Date(),
            dateRangeEnd: Date(),
            successCount: 1,
            totalCount: 1,
            fileCount: 40,
            outputBreakdown: breakdown
        )
        let decoded = try JSONDecoder().decode(
            ExportHistoryEntry.self,
            from: JSONEncoder().encode(entry)
        )
        XCTAssertEqual(decoded.outputBreakdown, breakdown)
        XCTAssertEqual(decoded.fileCount, 40)
    }

    func testBreakdownRejectsNegativeAndOversizedPerFieldDecodedCounts() throws {
        let valid = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            looseAggregateFileCount: 1
        )
        let encoded = try JSONEncoder().encode(valid)
        let base = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        )

        for invalidValue in [-1, ExportHistoryOutputBreakdown.maximumPersistedCount + 1] {
            var object = base
            object["looseAggregateFileCount"] = invalidValue
            let malformed = try JSONSerialization.data(withJSONObject: object)
            XCTAssertThrowsError(
                try JSONDecoder().decode(
                    ExportHistoryOutputBreakdown.self,
                    from: malformed
                )
            )
        }

    }

    func testLegacyPersistedArrayMigratesAggregateOverBudgetEntryWithoutErasingSiblings() throws {
        let firstID = UUID()
        let legacyID = UUID()
        let entries = [firstID, legacyID].map { id in
            ExportHistoryEntry(
                id: id,
                source: .scheduled,
                success: true,
                dateRangeStart: Date(timeIntervalSince1970: 1_700_000_000),
                dateRangeEnd: Date(timeIntervalSince1970: 1_700_000_000),
                successCount: 1,
                totalCount: 1,
                fileCount: 1,
                outputBreakdown: ExportHistoryOutputBreakdown(
                    requestedDataDayCount: 1,
                    successfulDataDayCount: 1,
                    looseAggregateFileCount: 1
                )
            )
        }
        var objects = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(entries))
                as? [[String: Any]]
        )
        var legacyBreakdown = try XCTUnwrap(
            objects[1]["outputBreakdown"] as? [String: Any]
        )
        let budget = ExportHistoryOutputBreakdown.maximumPersistedCount
        legacyBreakdown["looseAggregateFileCount"] = budget
        legacyBreakdown["individualEntryFileCount"] = 1
        legacyBreakdown.removeValue(forKey: "wasTruncated")
        legacyBreakdown.removeValue(forKey: "isFileCategoryBreakdownCompleteV2")
        objects[1]["outputBreakdown"] = legacyBreakdown
        objects[1]["fileCount"] = budget

        let decoded = try JSONDecoder().decode(
            [ExportHistoryEntry].self,
            from: JSONSerialization.data(withJSONObject: objects)
        )

        XCTAssertEqual(decoded.map(\.id), [firstID, legacyID])
        XCTAssertEqual(decoded[0].fileCount, 1)
        XCTAssertEqual(decoded[1].outputBreakdown?.generatedFileCount, budget)
        XCTAssertEqual(decoded[1].outputBreakdown?.individualEntryFileCount, 0)
        XCTAssertEqual(decoded[1].outputBreakdown?.wasTruncated, true)
        XCTAssertNil(decoded[1].fileCount)
    }

    func testSyncEventPreservesLowerBoundAuthorityWithoutDisplayingAnExactCount() throws {
        let event = SyncEvent(
            peerName: "iPhone",
            kind: .macExportSucceeded,
            recordCount: 4,
            recordCountIsLowerBound: true
        )

        XCTAssertEqual(event.summaryDescription, String(localized: "Export complete"))
        let decoded = try JSONDecoder().decode(
            SyncEvent.self,
            from: JSONEncoder().encode(event)
        )
        XCTAssertEqual(decoded.recordCount, 4)
        XCTAssertEqual(decoded.recordCountIsLowerBound, true)
    }

    #if os(macOS)
    func testExportResponseEncodesLowerBoundFileCountAuthority() throws {
        let response = MacIPhoneExportRequestCoordinator.ExportResponse(
            status: .success,
            jobID: UUID(),
            message: "Exported at least 4 files.",
            successCount: 2,
            totalCount: 2,
            filesWritten: 4,
            filesWrittenIsLowerBound: true,
            externalRecordCount: nil,
            destinationDisplayName: "Vault",
            destinationPath: nil,
            failureReason: nil,
            rawData: nil,
            rawResult: nil
        )

        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any]
        )
        XCTAssertEqual(object["files_written"] as? Int, 4)
        XCTAssertEqual(object["files_written_is_lower_bound"] as? Bool, true)
    }
    #endif
}

final class ExportHistoryOutputBreakdownBudgetTests: XCTestCase {
    private let budget = ExportHistoryOutputBreakdown.maximumPersistedCount

    func testBudgetExhaustionBeforeUnclassifiedPreservesRawIncompleteness() {
        let breakdown = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 30,
            successfulDataDayCount: 30,
            looseAggregateFileCount: budget - 2,
            individualEntryFileCount: 5,
            dataDictionaryFileCount: 4,
            zipArchiveFileCount: 3,
            rollupFileCount: 2,
            providerSidecarFileCount: 1,
            unclassifiedFileCount: 9
        )

        // Categories are funded in declaration order until the budget runs out.
        XCTAssertEqual(breakdown.looseAggregateFileCount, budget - 2)
        XCTAssertEqual(breakdown.individualEntryFileCount, 2)
        XCTAssertEqual(breakdown.dataDictionaryFileCount, 0)
        XCTAssertEqual(breakdown.zipArchiveFileCount, 0)
        XCTAssertEqual(breakdown.rollupFileCount, 0)
        XCTAssertEqual(breakdown.providerSidecarFileCount, 0)
        XCTAssertEqual(breakdown.unclassifiedFileCount, 0)
        XCTAssertEqual(breakdown.generatedFileCount, budget)
        XCTAssertTrue(breakdown.wasTruncated)
        // The raw positive unclassified count still makes the measured-category
        // fact incomplete even though its last-priority allocation received zero.
        XCTAssertFalse(breakdown.isFileCategoryBreakdownComplete)
    }

    func testPerFieldClampingReducesCountsAndFlagsTruncation() {
        let oversized = ExportHistoryOutputBreakdown(
            requestedDataDayCount: budget + 5,
            successfulDataDayCount: budget + 9,
            looseAggregateFileCount: budget * 3
        )
        XCTAssertEqual(oversized.requestedDataDayCount, budget)
        XCTAssertEqual(oversized.successfulDataDayCount, budget)
        XCTAssertEqual(oversized.looseAggregateFileCount, budget)
        XCTAssertEqual(oversized.generatedFileCount, budget)
        XCTAssertTrue(oversized.wasTruncated)

        let negative = ExportHistoryOutputBreakdown(
            requestedDataDayCount: -3,
            successfulDataDayCount: -7,
            looseAggregateFileCount: -1,
            individualEntryFileCount: 2
        )
        XCTAssertEqual(negative.requestedDataDayCount, 0)
        XCTAssertEqual(negative.successfulDataDayCount, 0)
        XCTAssertEqual(negative.looseAggregateFileCount, 0)
        XCTAssertEqual(negative.individualEntryFileCount, 2)
        // Raw negative file counts were reduced to the persisted floor.
        XCTAssertTrue(negative.wasTruncated)
    }

    func testWasTruncatedStaysFalseWhenBudgetIsExactlyConsumedOrUntouched() {
        let exactFit = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            looseAggregateFileCount: budget / 2,
            individualEntryFileCount: budget / 2
        )
        XCTAssertFalse(exactFit.wasTruncated)
        XCTAssertEqual(exactFit.generatedFileCount, budget)

        let everyday = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 3,
            successfulDataDayCount: 3,
            looseAggregateFileCount: 4,
            individualEntryFileCount: 35,
            dataDictionaryFileCount: 1
        )
        XCTAssertFalse(everyday.wasTruncated)
    }

    func testTruncationDoesNotFlipFileCategoryCompleteness() {
        let truncatedButMeasured = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            looseAggregateFileCount: budget,
            individualEntryFileCount: budget,
            isFileCategoryBreakdownComplete: true
        )
        XCTAssertTrue(truncatedButMeasured.isFileCategoryBreakdownComplete)
        XCTAssertTrue(truncatedButMeasured.wasTruncated)
        XCTAssertEqual(truncatedButMeasured.individualEntryFileCount, 0)

        // Existing completeness semantics are preserved: confirmed-but-unclassified
        // files still flip it, independently of truncation.
        let withUnclassified = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            unclassifiedFileCount: 2
        )
        XCTAssertFalse(withUnclassified.isFileCategoryBreakdownComplete)
        XCTAssertFalse(withUnclassified.wasTruncated)
    }

    func testEncodedLegacyCompletenessIsConservativeForOlderReaders() throws {
        let truncatedButMeasured = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 1,
            successfulDataDayCount: 1,
            looseAggregateFileCount: budget,
            individualEntryFileCount: 1,
            isFileCategoryBreakdownComplete: true
        )
        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(truncatedButMeasured))
                as? [String: Any]
        )

        XCTAssertEqual(object["isFileCategoryBreakdownComplete"] as? Bool, false)
        XCTAssertEqual(object["isFileCategoryBreakdownCompleteV2"] as? Bool, true)
        object.removeValue(forKey: "isFileCategoryBreakdownCompleteV2")
        object.removeValue(forKey: "wasTruncated")

        let legacyReaderView = try JSONDecoder().decode(
            ExportHistoryOutputBreakdown.self,
            from: JSONSerialization.data(withJSONObject: object)
        )
        XCTAssertFalse(legacyReaderView.isFileCategoryBreakdownComplete)
        XCTAssertFalse(legacyReaderView.wasTruncated)
    }

    func testLegacyJSONWithoutWasTruncatedDecodesAsUntruncated() throws {
        let truncated = ExportHistoryOutputBreakdown(
            requestedDataDayCount: 2,
            successfulDataDayCount: 2,
            looseAggregateFileCount: budget,
            individualEntryFileCount: budget
        )
        XCTAssertTrue(truncated.wasTruncated)

        let encoded = try JSONEncoder().encode(truncated)
        let roundTripped = try JSONDecoder().decode(
            ExportHistoryOutputBreakdown.self,
            from: encoded
        )
        XCTAssertEqual(roundTripped, truncated)
        XCTAssertTrue(roundTripped.wasTruncated)

        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        )
        XCTAssertEqual(object["wasTruncated"] as? Bool, true)
        object["wasTruncated"] = nil

        // Entries persisted before the flag existed decode as untruncated.
        let legacy = try JSONDecoder().decode(
            ExportHistoryOutputBreakdown.self,
            from: JSONSerialization.data(withJSONObject: object)
        )
        XCTAssertFalse(legacy.wasTruncated)
        XCTAssertEqual(legacy.looseAggregateFileCount, budget)
        XCTAssertEqual(legacy.individualEntryFileCount, 0)
    }

    func testInitNeverPersistsABreakdownItsOwnDecoderRejects() throws {
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        let extremeInputs: [[Int]] = [
            [budget, budget, budget, budget, budget, budget, budget],
            [budget / 2, budget / 2, 1, 1, 1, 1, 1],
            [-1, -2, -3, 0, Int.max, Int.min, 99],
            [0, 0, 0, 0, 0, 0, 0]
        ]

        for counts in extremeInputs {
            let breakdown = ExportHistoryOutputBreakdown(
                requestedDataDayCount: Int.max,
                successfulDataDayCount: Int.max,
                looseAggregateFileCount: counts[0],
                individualEntryFileCount: counts[1],
                dataDictionaryFileCount: counts[2],
                zipArchiveFileCount: counts[3],
                rollupFileCount: counts[4],
                providerSidecarFileCount: counts[5],
                unclassifiedFileCount: counts[6],
                isFileCategoryBreakdownComplete: false
            )
            XCTAssertLessThanOrEqual(breakdown.generatedFileCount, budget)

            let decoded = try decoder.decode(
                ExportHistoryOutputBreakdown.self,
                from: encoder.encode(breakdown)
            )
            XCTAssertEqual(decoded, breakdown)
        }
    }
}
