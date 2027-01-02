#if os(iOS)
import XCTest
@testable import HealthMd

final class ScheduleRetryExportPolicyTests: XCTestCase {
    func testDataDictionaryIsWrittenOnlyUntilFirstSuccessfulWrite() {
        XCTAssertTrue(ScheduleRetryExportPolicy.shouldWriteDataDictionary(currentFileCount: 0))
        XCTAssertFalse(ScheduleRetryExportPolicy.shouldWriteDataDictionary(currentFileCount: 1))
        XCTAssertFalse(ScheduleRetryExportPolicy.shouldWriteDataDictionary(currentFileCount: 2))
    }

    func testHistoryRetryIsLimitedToLocalFolderEntries() {
        func failedEntry(
            target: ExportTargetSelection?,
            source: ExportSource = .scheduled,
            targetLabel: String? = nil
        ) -> ExportHistoryEntry {
            ExportHistoryEntry(
                source: source,
                success: false,
                dateRangeStart: Date(),
                dateRangeEnd: Date(),
                successCount: 0,
                totalCount: 1,
                failureReason: .fileWriteError,
                targetLabel: targetLabel,
                exportTarget: target
            )
        }

        XCTAssertTrue(ScheduleRetryExportPolicy.canRetry(failedEntry(target: .localIPhoneFolder)))
        XCTAssertTrue(ScheduleRetryExportPolicy.canRetry(failedEntry(target: nil)))
        XCTAssertTrue(
            ScheduleRetryExportPolicy.canRetry(
                failedEntry(target: nil, targetLabel: "iPhone: Research Exports")
            )
        )
        for label in ["Mac: iPhone: Exports", "iPhone-proxy.example.com", "iPhone:8080"] {
            XCTAssertFalse(ScheduleRetryExportPolicy.canRetry(failedEntry(target: nil, targetLabel: label)), label)
        }
        XCTAssertFalse(ScheduleRetryExportPolicy.canRetry(failedEntry(target: .apiEndpoint)))
        XCTAssertFalse(ScheduleRetryExportPolicy.canRetry(failedEntry(target: .connectedMac)))
        XCTAssertFalse(
            ScheduleRetryExportPolicy.canRetry(
                failedEntry(target: .localIPhoneFolder, source: .macAgent)
            )
        )
    }

    func testLegacyLocalFolderLabelIsRecognizedInEveryShippedLanguage() throws {
        let languages = Bundle.main.localizations.filter { $0 != "Base" }
        XCTAssertTrue(Set(languages).isSuperset(of: ["en", "fr", "ja", "zh-Hans"]))
        for language in languages {
            let bundle = try XCTUnwrap(
                Bundle.main.path(forResource: language, ofType: "lproj").flatMap(Bundle.init(path:)),
                language
            )
            let label = String(localized: "iPhone: \("Research Exports")", bundle: bundle)
            let entry = ExportHistoryEntry(
                source: .scheduled,
                success: false,
                dateRangeStart: Date(),
                dateRangeEnd: Date(),
                successCount: 0,
                totalCount: 1,
                failureReason: .fileWriteError,
                targetLabel: label
            )
            XCTAssertNil(entry.exportTarget)
            XCTAssertTrue(ScheduleRetryExportPolicy.canRetry(entry), "\(language): \(label)")
        }
    }

    func testDriveRecoveryIsJournalOnlyAndNeverGenericFolderRecapture() {
        func entry(target: ExportTargetSelection, success: Bool = false) -> ExportHistoryEntry {
            ExportHistoryEntry(
                source: .scheduled,
                success: success,
                dateRangeStart: Date(),
                dateRangeEnd: Date(),
                successCount: success ? 1 : 0,
                totalCount: 1,
                exportTarget: target
            )
        }
        XCTAssertFalse(ScheduleRetryExportPolicy.canRetry(entry(target: .googleDrive)))
        XCTAssertTrue(ScheduleRetryExportPolicy.canResumeGoogleDrive(entry(target: .googleDrive)))
        XCTAssertFalse(ScheduleRetryExportPolicy.canResumeGoogleDrive(entry(target: .googleDrive, success: true)))
        XCTAssertFalse(ScheduleRetryExportPolicy.canResumeGoogleDrive(entry(target: .localIPhoneFolder)))
        XCTAssertFalse(ScheduleRetryExportPolicy.canResumeGoogleDrive(entry(target: .apiEndpoint)))
        XCTAssertFalse(ScheduleRetryExportPolicy.canResumeGoogleDrive(entry(target: .connectedMac)))
    }

    func testDailyNoteWriteFailureIsClassifiedAsFileWriteFailure() {
        let date = Date(timeIntervalSince1970: 1_700_000_000)
        let error = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)

        let detail = ScheduleRetryExportPolicy.failedWriteDetail(for: date, error: error)

        XCTAssertEqual(detail.reason, .fileWriteError)
        XCTAssertEqual(detail.errorDetails, error.localizedDescription)
    }

    func testExportErrorsPreserveDestinationAndWriteClassifications() {
        let date = Date(timeIntervalSince1970: 1_700_000_000)

        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedWriteDetail(for: date, error: ExportError.accessDenied).reason,
            .accessDenied
        )
        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedWriteDetail(
                for: date,
                error: ExportError.destinationChanged
            ).reason,
            .accessDenied
        )
        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedWriteDetail(
                for: date,
                error: ExportError.dailyNotePathConflict(path: "Daily/2026-08-12.md")
            ).reason,
            .fileWriteError
        )
        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedWriteDetail(
                for: date,
                error: ExportError.invalidExportPath(path: "../outside.md")
            ).reason,
            .fileWriteError
        )
        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedWriteDetail(for: date, error: ExportError.noHealthData).reason,
            .noHealthData
        )
    }

    func testDailyNoteOutcomesPreserveSkipAndFailureSemantics() {
        let date = Date(timeIntervalSince1970: 1_700_000_000)
        let skipped = ScheduleRetryExportPolicy.failedDailyNoteDetail(
            for: date,
            result: .skipped(reason: "No daily note content")
        )
        XCTAssertEqual(skipped?.reason, .noHealthData)
        XCTAssertEqual(skipped?.errorDetails, "No daily note content")

        let missing = ScheduleRetryExportPolicy.failedDailyNoteDetail(for: date, result: nil)
        XCTAssertEqual(missing?.reason, .fileWriteError)
        XCTAssertEqual(missing?.errorDetails, "Daily note update was not performed.")

        XCTAssertNil(
            ScheduleRetryExportPolicy.failedDailyNoteDetail(for: date, result: .updated(path: "Daily/note.md"))
        )
    }

    func testHealthKitErrorsAreNotMisclassifiedAsWriteFailures() {
        let date = Date(timeIntervalSince1970: 1_700_000_000)

        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedHealthKitDetail(
                for: date,
                error: HealthKitManager.HealthKitError.dataProtectedWhileLocked
            ).reason,
            .deviceLocked
        )
        XCTAssertEqual(
            ScheduleRetryExportPolicy.failedHealthKitDetail(
                for: date,
                error: HealthKitManager.HealthKitError.notAuthorized
            ).reason,
            .healthKitError
        )
    }
}
#endif
