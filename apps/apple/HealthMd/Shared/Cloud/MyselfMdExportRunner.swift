import Foundation

/// Sends one automation's run to myself.md: the Agent Data v1 upload path with
/// the automation's upload credential, records-only output, and a Recent runs
/// record for every run (automation-runs-v1).
@MainActor
enum MyselfMdExportRunner {
    static let destination = AgentDataGatewayDestinationSnapshot(
        endpointURLString: MyselfMdService.baseURL.absoluteString
    )!

    static func export(
        dates: [Date],
        profileID: UUID?,
        trigger: AutomationRunTrigger,
        healthKitManager: HealthKitManager,
        settings: AdvancedExportSettings,
        externalIntegrations: ExternalIntegrationDailyRecordProviding? = nil,
        connections: MyselfMdConnectionStore = .shared,
        runs: AutomationRunStore = .shared,
        uploader: AgentDataGatewayExportRunner.Uploader? = nil,
        materialize: AgentDataGatewayExportRunner.Materializer? = nil,
        now: () -> Date = Date.init,
        onProgress: AgentDataGatewayExportRunner.ProgressHandler? = nil
    ) async -> AgentDataGatewayExportResult {
        let runID = UUID().uuidString.lowercased()
        let metricCount = settings.metricSelection.totalEnabledCount
        let ownerDates = dates.map { APIExportClient.dayString(from: $0, timeZone: settings.exportTimeZoneOverride ?? .current) }

        guard let profileID, let credential = connections.credential(profileID: profileID),
              connections.record(profileID: profileID)?.signedOutAt == nil else {
            // Nothing to send with: the run is Signed out until the person signs in.
            if let profileID {
                record(runID: runID, profileID: profileID, trigger: trigger, metricCount: metricCount, at: now(),
                       artifacts: ownerDates.enumerated().map { index, day in
                           AutomationRunArtifact(ownerDate: day, result: index == 0 ? .unauthorized : .notAttempted)
                       }, into: runs)
            }
            return signedOutResult(dates: dates)
        }

        let outcome = await AgentDataGatewayExportRunner.export(
            dates: dates,
            healthKitManager: healthKitManager,
            settings: settings,
            destination: destination,
            authorization: AgentDataIngestAuthorization(
                uploadCredential: credential,
                purpose: trigger == .scheduled ? .scheduled : .manual
            ),
            sendsRecordsOnly: true,
            externalIntegrations: externalIntegrations,
            client: AgentDataIngestClient(session: MyselfMdTestServer.session ?? .shared),
            materialize: materialize ?? MyselfMdTestServer.materializer,
            uploader: uploader,
            onProgress: onProgress
        )

        let artifacts = outcome.uploads.automationRunArtifacts
        record(runID: runID, profileID: profileID, trigger: trigger, metricCount: metricCount, at: now(),
               artifacts: artifacts.isEmpty ? failedArtifacts(outcome.export, ownerDates: ownerDates) : artifacts,
               into: runs)
        if artifacts.contains(where: { $0.result == .unauthorized }) {
            connections.markSignedOut(profileID: profileID)
        }
        return outcome
    }

    /// A run that failed before uploading (capture or staging) still gets a row.
    private static func failedArtifacts(_ result: ExportOrchestrator.ExportResult, ownerDates: [String]) -> [AutomationRunArtifact] {
        result.totalCount == 0 ? [] : ownerDates.map { AutomationRunArtifact(ownerDate: $0, result: .failed) }
    }

    private static func record(
        runID: String,
        profileID: UUID,
        trigger: AutomationRunTrigger,
        metricCount: Int,
        at date: Date,
        artifacts: [AutomationRunArtifact],
        into runs: AutomationRunStore
    ) {
        guard let record = try? AutomationRunRecord(
            runID: runID,
            automationID: profileID.uuidString.lowercased(),
            trigger: trigger,
            destination: .myselfMd,
            finishedAt: date,
            metricCount: metricCount,
            artifacts: artifacts
        ) else { return }
        runs.put(record)
    }

    private static func signedOutResult(dates: [Date]) -> AgentDataGatewayExportResult {
        AgentDataGatewayExportResult(
            export: ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map {
                    FailedDateDetail(date: $0, reason: .myselfMdSignedOut, errorDetails: nil)
                },
                formatsPerDate: 1,
                looseAggregateFileCount: 0,
                isFileCategoryBreakdownComplete: true,
                completedDates: []
            ),
            uploads: AgentDataGatewayUploadSummary()
        )
    }
}
