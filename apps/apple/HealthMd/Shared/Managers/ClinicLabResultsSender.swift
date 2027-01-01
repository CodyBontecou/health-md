import Foundation

/// Sends the lab results a patient chose to share, apart from the daily upload. Every daily send and
/// refresh carries the whole 90-day window, so a message that fails is simply made up by the next one.
@MainActor
enum ClinicLabResultsSender {
    /// `APIExportClient.sendClinicControlMessage`, which authorizes the clinic endpoint again.
    typealias Transport = (_ body: Data, _ messageType: String, _ endpoint: URL) async throws -> Void

    enum Outcome: Equatable {
        case sent
        /// No readable result in the window, or the patient has just turned lab results off.
        case nothingToSend
        case failed(ExportFailureReason, message: String)
    }

    /// Names a lab failure in an export result and its history.
    static let failureDataType = "Lab results"

    static func send(
        endpoint: URL,
        healthKitManager: HealthKitManager,
        timeZone: TimeZone,
        now: Date = Date(),
        isStillChosen: () -> Bool,
        transport: Transport
    ) async -> Outcome {
        do {
            let records = try await healthKitManager.fetchLabRecords(collectedSince: windowStart(now: now, timeZone: timeZone))
            let normalized = LabResults.normalize(records, today: LabResults.day(now, timeZone: timeZone), timeZone: timeZone)
            guard !normalized.results.isEmpty, isStillChosen() else { return .nothingToSend }
            try await transport(LabResults.Message(normalized, exportedAt: now).encoded(), LabResults.messageType, endpoint)
            return .sent
        } catch HealthKitManager.LabRecordReadError.deviceLocked {
            return .failed(.deviceLocked, message: "Lab results can't be read while the iPhone is locked.")
        } catch is HealthKitManager.LabRecordReadError {
            return .failed(.healthKitError, message: "Lab results could not be read.")
        } catch {
            return .failed(.apiUploadFailed, message: error.localizedDescription)
        }
    }

    static func partialFailure(message: String, now: Date, timeZone: TimeZone) -> ExportPartialFailure {
        let start = LabResults.day(windowStart(now: now, timeZone: timeZone), timeZone: timeZone)
        return ExportPartialFailure(date: now, dataType: failureDataType,
            dateRangeDescription: "\(start) to \(LabResults.day(now, timeZone: timeZone))", errorDescription: message)
    }

    private static func windowStart(now: Date, timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let today = calendar.startOfDay(for: now)
        return calendar.date(byAdding: .day, value: 1 - LabResults.windowDays, to: today) ?? today
    }
}

extension ExportOrchestrator.ExportResult {
    /// The daily data was handled, but the patient's lab results did not reach the clinic.
    var missedLabResults: Bool {
        partialFailures.contains { $0.dataType == ClinicLabResultsSender.failureDataType }
    }
}
