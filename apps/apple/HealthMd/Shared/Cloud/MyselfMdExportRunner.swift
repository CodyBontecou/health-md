import Foundation

/// Sends one automation's run to myself.md: the Agent Data v1 upload path with
/// the automation's upload credential, records-only output, and a Recent runs
/// record for every run (automation-runs-v1).
@MainActor
enum MyselfMdExportRunner {
    static let destination = AgentDataGatewayDestinationSnapshot(
        endpointURLString: MyselfMdService.baseURL.absoluteString
    )!

    /// Builds the upload seam for one authorization (normal or backfill
    /// purpose). Tests inject one; production uses the ingest client.
    typealias UploaderFactory = (AgentDataIngestAuthorization) -> AgentDataGatewayExportRunner.Uploader

    static func export(
        dates: [Date],
        profileID: UUID?,
        trigger: AutomationRunTrigger,
        healthKitManager: HealthKitManager,
        settings: AdvancedExportSettings,
        externalIntegrations: ExternalIntegrationDailyRecordProviding? = nil,
        connections: MyselfMdConnectionStore = .shared,
        runs: AutomationRunStore = .shared,
        uploader: UploaderFactory? = nil,
        materialize: AgentDataGatewayExportRunner.Materializer? = nil,
        firstRecordDate: (() async -> Date?)? = nil,
        serverEarliestDate: ((String) async -> String?)? = nil,
        now: () -> Date = Date.init,
        onProgress: AgentDataGatewayExportRunner.ProgressHandler? = nil
    ) async -> AgentDataGatewayExportResult {
        let runID = UUID().uuidString.lowercased()
        let metricCount = settings.metricSelection.totalEnabledCount
        let timeZone = settings.exportTimeZoneOverride ?? .current
        let ownerDates = dates.map { APIExportClient.dayString(from: $0, timeZone: timeZone) }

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

        let materialize = materialize ?? MyselfMdTestServer.materializer
        func send(_ sendDates: [Date], purpose: AgentDataIngestAuthorization.Purpose,
                  progress: AgentDataGatewayExportRunner.ProgressHandler?) async -> AgentDataGatewayExportResult {
            let authorization = AgentDataIngestAuthorization(uploadCredential: credential, purpose: purpose)
            return await AgentDataGatewayExportRunner.export(
                dates: sendDates,
                healthKitManager: healthKitManager,
                settings: settings,
                destination: destination,
                authorization: authorization,
                sendsRecordsOnly: true,
                externalIntegrations: externalIntegrations,
                client: AgentDataIngestClient(session: MyselfMdTestServer.session ?? .shared),
                materialize: materialize,
                uploader: uploader?(authorization),
                now: now,
                onProgress: progress
            )
        }

        // When history follows, progress counts the run's days and its history
        // days together, so the run's own upload doesn't read as a finished run.
        let historyMayFollow = connections.record(profileID: profileID).map {
            $0.historyRange != .none && ($0.historyQueuedAt == nil || $0.historyNext != nil)
        } ?? false
        let ownProgress: AgentDataGatewayExportRunner.ProgressHandler? = onProgress.map { handler in
            { phase in
                if historyMayFollow, case .uploading = phase { return }
                handler(phase)
            }
        }
        let outcome = await send(dates, purpose: trigger == .scheduled ? .scheduled : .manual, progress: ownProgress)
        var artifacts = outcome.uploads.automationRunArtifacts
        if artifacts.isEmpty { artifacts = failedArtifacts(outcome.export, ownerDates: ownerDates) }
        var results = [outcome]

        // History goes after the run's own days, and only while myself.md
        // still accepts uploads: a stop (signed out, storage full, history
        // limit) ends the run.
        let stopped = artifacts.contains {
            [.unauthorized, .consentRequired, .quotaExceeded, .historyLimit].contains($0.result)
        }
        if !stopped, !Task.isCancelled {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            if connections.record(profileID: profileID)?.historyQueuedAt == nil,
               let range = connections.record(profileID: profileID)?.historyRange, range != .none {
                let first: Date?
                if let firstRecordDate {
                    first = await firstRecordDate()
                } else if let synthetic = MyselfMdTestServer.firstRecordDate {
                    first = synthetic
                } else {
                    first = await healthKitManager.discoverEarliestHealthDataDate(
                        enabledMetricIDs: settings.metricSelection.enabledMetrics, timeZone: timeZone
                    ).earliestDate
                }
                let earliest: String?
                if let serverEarliestDate {
                    earliest = await serverEarliestDate(credential)
                } else {
                    earliest = try? await MyselfMdAPIClient(session: MyselfMdTestServer.session ?? .shared)
                        .status(credential: credential).backfill?.earliestDate
                }
                connections.startHistory(
                    MyselfMdHistory.plan(range: range, today: now(), firstRecordDate: first,
                                         serverEarliestDate: earliest, calendar: calendar),
                    profileID: profileID, at: now()
                )
            }
            let history = await sendHistory(
                profileID: profileID, skipping: Set(ownerDates), limit: MyselfMdHistory.daysPerRun(for: trigger),
                connections: connections, calendar: calendar, runDayCount: ownerDates.count, onProgress: onProgress,
                send: { day in await send([day], purpose: .backfill, progress: nil) }
            )
            artifacts += history.artifacts
            results += history.results
        }

        record(runID: runID, profileID: profileID, trigger: trigger, metricCount: metricCount, at: now(),
               artifacts: artifacts, into: runs)
        if artifacts.contains(where: { $0.result == .unauthorized }) {
            connections.markSignedOut(profileID: profileID)
        }
        return results.count == 1 ? outcome : combined(results)
    }

    /// Sends queued history newest first, one day per request, and moves the
    /// connection's cursor after each day. Stops at the first day that isn't
    /// fully accepted; that day stays queued for the next run, except past the
    /// history limit, where every older day is refused too and history ends.
    /// Progress counts on from the run's own days: day `n` of history reports
    /// `runDayCount + n` of `runDayCount + history days`.
    private static func sendHistory(
        profileID: UUID,
        skipping runDays: Set<String>,
        limit: Int,
        connections: MyselfMdConnectionStore,
        calendar: Calendar,
        runDayCount: Int,
        onProgress: AgentDataGatewayExportRunner.ProgressHandler?,
        send: (Date) async -> AgentDataGatewayExportResult
    ) async -> (artifacts: [AutomationRunArtifact], results: [AgentDataGatewayExportResult]) {
        guard let record = connections.record(profileID: profileID),
              let next = record.historyNext, let from = record.historyFrom else { return ([], []) }
        let days = MyselfMdHistory.days(next: next, from: from, limit: limit, calendar: calendar)
        var artifacts: [AutomationRunArtifact] = []
        var results: [AgentDataGatewayExportResult] = []
        // The run's own days were already counted.
        let total = runDayCount + days.filter { !runDays.contains($0) }.count
        var processed = runDayCount
        for day in days {
            if Task.isCancelled { break }
            let advanced = MyselfMdHistory.next(after: day, from: from, calendar: calendar)
            // This run already sent its own days.
            if runDays.contains(day) {
                connections.advanceHistory(to: advanced, profileID: profileID)
                continue
            }
            guard let date = MyselfMdHistory.date(day, calendar: calendar) else { break }
            onProgress?(.materializing(dateString: day, processed: processed, total: total))
            processed += 1
            let result = await send(date)
            let dayArtifacts = result.uploads.automationRunArtifacts
            if dayArtifacts.isEmpty {
                // A day with no Health data has nothing to send; anything
                // else that left nothing to upload is a failed day.
                let isEmptyDay = !result.export.failedDateDetails.isEmpty
                    && result.export.failedDateDetails.allSatisfy { $0.reason == .noHealthData }
                if isEmptyDay || result.export.totalCount == 0 {
                    connections.advanceHistory(to: advanced, profileID: profileID)
                    continue
                }
                artifacts.append(AutomationRunArtifact(ownerDate: day, result: .failed))
                results.append(result)
                break
            }
            artifacts += dayArtifacts
            results.append(result)
            if dayArtifacts.contains(where: { $0.result == .historyLimit }) {
                connections.endHistory(before: day, calendar: calendar, profileID: profileID)
                break
            }
            guard dayArtifacts.allSatisfy({ $0.result == .accepted }) else { break }
            connections.advanceHistory(to: advanced, profileID: profileID)
        }
        if total > runDayCount { onProgress?(.uploading(processed: processed, total: total)) }
        return (artifacts, results)
    }

    /// One result for the run's own days plus its history days.
    private static func combined(_ results: [AgentDataGatewayExportResult]) -> AgentDataGatewayExportResult {
        let exports = results.map(\.export)
        return AgentDataGatewayExportResult(
            export: ExportOrchestrator.ExportResult(
                successCount: exports.reduce(0) { $0 + $1.successCount },
                totalCount: exports.reduce(0) { $0 + $1.totalCount },
                failedDateDetails: exports.flatMap(\.failedDateDetails),
                partialFailures: exports.flatMap(\.partialFailures),
                formatsPerDate: 1,
                looseAggregateFileCount: exports.reduce(0) { $0 + $1.looseAggregateFileCount },
                isFileCategoryBreakdownComplete: exports.allSatisfy(\.isFileCategoryBreakdownComplete),
                wasCancelled: exports.contains(where: \.wasCancelled),
                completedDates: exports.flatMap { $0.completedDates ?? [] }
            ),
            uploads: AgentDataGatewayUploadSummary(
                outcomes: results.flatMap(\.uploads.outcomes),
                ineligibleStagedFileCount: results.reduce(0) { $0 + $1.uploads.ineligibleStagedFileCount }
            )
        )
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
