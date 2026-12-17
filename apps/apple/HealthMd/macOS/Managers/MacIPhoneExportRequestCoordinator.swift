#if os(macOS)
import Combine
import CryptoKit
import Darwin
import Foundation
import HealthMdConnectionCore

/// Owns the durable Mac side of a connected-iPhone export. HTTP requests are
/// only transient waiters on these records: losing a waiter never cancels the
/// export or removes its journal.
@MainActor
final class MacIPhoneExportRequestCoordinator: ObservableObject {
    static let jobLifetime: TimeInterval = 7 * 24 * 60 * 60

    enum StrictSpoolCompletion: Equatable {
        case installed
        case retryable
        case rejected
    }

    struct ExportRequest {
        let jobID: UUID?
        let dateSelection: IPhoneExportRequest.DateSelection
        let startDate: Date
        let endDate: Date
        let requestedDateIdentifiers: [String]?
        let requestedBy: IPhoneExportRequest.RequestSource
        let settingsPolicy: IPhoneExportRequest.SettingsPolicy
        let responseMode: IPhoneExportRequest.ResponseMode
        let rawProfile: IPhoneExportRequest.RawProfile?
        let canonicalSelection: CanonicalHealthDataSelection?
        let waitTimeoutSeconds: TimeInterval

        init(
            jobID: UUID? = nil,
            dateSelection: IPhoneExportRequest.DateSelection = .explicitRange,
            startDate: Date,
            endDate: Date,
            requestedDateIdentifiers: [String]? = nil,
            requestedBy: IPhoneExportRequest.RequestSource,
            settingsPolicy: IPhoneExportRequest.SettingsPolicy,
            responseMode: IPhoneExportRequest.ResponseMode,
            rawProfile: IPhoneExportRequest.RawProfile?,
            canonicalSelection: CanonicalHealthDataSelection? = nil,
            waitTimeoutSeconds: TimeInterval
        ) {
            self.jobID = jobID
            self.dateSelection = dateSelection
            self.startDate = startDate
            self.endDate = endDate
            self.requestedDateIdentifiers = requestedDateIdentifiers
            self.requestedBy = requestedBy
            self.settingsPolicy = settingsPolicy
            self.responseMode = responseMode
            self.rawProfile = rawProfile
            self.canonicalSelection = canonicalSelection
            self.waitTimeoutSeconds = waitTimeoutSeconds
        }
    }

    struct ExportResponse: Codable {
        enum Status: String, Codable {
            case accepted
            case preparing
            case success
            case partialSuccess = "partial_success"
            case failure
            case cancelled
            case unavailable
            case timedOut = "timed_out"
        }

        let status: Status
        let jobID: UUID?
        let message: String
        let successCount: Int?
        let totalCount: Int?
        let filesWritten: Int?
        /// True when `filesWritten` is a confirmed lower bound from a legacy or interrupted producer.
        let filesWrittenIsLowerBound: Bool?
        let externalRecordCount: Int?
        let dailyNotesUpdated: Int?
        let dailyNotesSkipped: Int?
        let destinationDisplayName: String?
        let destinationPath: String?
        let failureReason: String?
        let rawData: IPhoneExportRawDataPayload?
        let rawResult: CanonicalRawResultEnvelope?
        let paused: Bool?
        let fractionComplete: Double?
        let processedDays: Int?
        let expiresAt: Date?
        var durable: Bool?
        var durableState: String?
        var sessionID: UUID?
        var committedPartitions: Int?
        var committedBytes: Int64?
        /// Transport-only durable artifact metadata; never encoded in JSON.
        var spooledControlResponse: ConnectedTransferPreparedFile? = nil
        var spooledRawDateRangeStart: String? = nil
        var spooledRawDateRangeEnd: String? = nil
        var spooledRawTotalDays: Int? = nil

        enum CodingKeys: String, CodingKey {
            case status
            case jobID = "job_id"
            case message
            case successCount = "success_count"
            case totalCount = "total_count"
            case filesWritten = "files_written"
            case filesWrittenIsLowerBound = "files_written_is_lower_bound"
            case externalRecordCount = "external_record_count"
            case dailyNotesUpdated = "daily_notes_updated"
            case dailyNotesSkipped = "daily_notes_skipped"
            case destinationDisplayName = "destination_display_name"
            case destinationPath = "destination_path"
            case failureReason = "failure_reason"
            case rawData = "raw_data"
            case rawResult = "raw_result"
            case paused
            case fractionComplete = "fraction_complete"
            case processedDays = "processed_days"
            case expiresAt = "expires_at"
            case durable
            case durableState = "state"
            case sessionID = "session_id"
            case committedPartitions = "committed_partitions"
            case committedBytes = "committed_bytes"
        }

        init(
            status: Status,
            jobID: UUID?,
            message: String,
            successCount: Int?,
            totalCount: Int?,
            filesWritten: Int?,
            filesWrittenIsLowerBound: Bool? = nil,
            externalRecordCount: Int?,
            dailyNotesUpdated: Int? = nil,
            dailyNotesSkipped: Int? = nil,
            destinationDisplayName: String?,
            destinationPath: String?,
            failureReason: String?,
            rawData: IPhoneExportRawDataPayload?,
            rawResult: CanonicalRawResultEnvelope?,
            paused: Bool? = nil,
            fractionComplete: Double? = nil,
            processedDays: Int? = nil,
            expiresAt: Date? = nil,
            durable: Bool? = nil,
            durableState: String? = nil,
            sessionID: UUID? = nil,
            committedPartitions: Int? = nil,
            committedBytes: Int64? = nil
        ) {
            self.status = status
            self.jobID = jobID
            self.message = message
            self.successCount = successCount
            self.totalCount = totalCount
            self.filesWritten = filesWritten
            self.filesWrittenIsLowerBound = filesWrittenIsLowerBound
            self.externalRecordCount = externalRecordCount
            self.dailyNotesUpdated = dailyNotesUpdated
            self.dailyNotesSkipped = dailyNotesSkipped
            self.destinationDisplayName = destinationDisplayName
            self.destinationPath = destinationPath
            self.failureReason = failureReason
            self.rawData = rawData
            self.rawResult = rawResult
            self.paused = paused
            self.fractionComplete = fractionComplete
            self.processedDays = processedDays
            self.expiresAt = expiresAt
            self.durable = durable
            self.durableState = durableState
            self.sessionID = sessionID
            self.committedPartitions = committedPartitions
            self.committedBytes = committedBytes
        }

        static func unavailable(_ message: String, reason: String? = nil, jobID: UUID? = nil) -> Self {
            Self(
                status: .unavailable, jobID: jobID, message: message,
                successCount: nil, totalCount: nil, filesWritten: nil, externalRecordCount: nil,
                destinationDisplayName: nil, destinationPath: nil, failureReason: reason,
                rawData: nil, rawResult: nil
            )
        }

        func controlAPIData(using encoder: JSONEncoder) throws -> Data {
            precondition(spooledControlResponse == nil, "Spooled control responses must be streamed from disk.")
            let encoded = try encoder.encode(self)
            guard let rawResult else { return encoded }
            guard var object = try JSONSerialization.jsonObject(with: encoded) as? [String: Any] else {
                return encoded
            }
            object["raw_result"] = try rawResult.controlAPIJSONObject()
            return try JSONSerialization.data(
                withJSONObject: object,
                options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            )
        }
    }

    struct DurableProgress: Codable, Equatable {
        var processedDays: Int
        var totalDays: Int
        var currentDate: Date?
        var message: String
        var filesWritten: Int?
        var committedPartitions: Int? = nil
        var committedBytes: Int64? = nil

        var fractionComplete: Double {
            guard totalDays > 0 else { return 0 }
            return Double(processedDays) / Double(totalDays)
        }
    }

    struct JobRecord: Codable {
        enum State: String, Codable {
            case queued, sent, accepted, preparing, transferring, paused, completed, failed, cancelled

            var isTerminal: Bool {
                self == .completed || self == .failed || self == .cancelled
            }
        }

        struct SpoolArtifact: Codable {
            let relativePath: String
            let byteCount: Int64
            let sha256: String
            let dateRangeStart: String
            let dateRangeEnd: String
            let totalDays: Int
            /// Binds the response spool to the app-private job directory that installed it.
            let directoryDeviceID: UInt64?
            let directoryInode: UInt64?
        }

        static let currentVersion = 6
        var version = currentVersion
        let request: IPhoneExportRequest
        let createdAt: Date
        /// Fixed at creation; progress and resume never extend retention.
        var expiresAt: Date
        var updatedAt: Date
        var state: State
        var paused: Bool
        var progress: DurableProgress?
        var terminalResponse: ExportResponse?
        var spoolArtifact: SpoolArtifact?
        var corpusSessionID: UUID?
        var corpusRequestFingerprint: ConnectedCorpusRequestFingerprint?
        /// Extends coordinator retention to the exact connected-corpus recovery window.
        var corpusSessionCreatedAt: Date? = nil
        var nextPartitionIndex: Int?
        /// Exact iPhone-resolved range for an `all_available` request. This is
        /// persisted before corpus admission so replay cannot drift as new
        /// historical records appear.
        var resolvedDateRangeStart: Date? = nil
        var resolvedDateRangeEnd: Date? = nil
        var resolvedDateIdentifiers: [String]? = nil
        /// Source-device ordering watermark for additive status snapshots.
        var lastCorpusStatusUpdatedAt: Date? = nil
        /// Stable installation binding for durable protocol-v2 recovery.
        var sourceInstallationID: UUID? = nil
        var destinationInstallationID: UUID? = nil
        /// Times the Mac re-sent this job after a reconnect without the iPhone
        /// acknowledging it. Breaks a replay loop when handling it kills the iPhone.
        var unacknowledgedReplays: Int? = nil
    }

    private struct PendingWaiter {
        let continuation: CheckedContinuation<ExportResponse, Never>
        let timeoutSeconds: TimeInterval
        var timeoutToken: UUID
        var timeoutTask: Task<Void, Never>
    }

    /// A paused job is re-sent after reconnects at most this many times without an
    /// acknowledgement, and never after it has been paused this long.
    static let maxUnacknowledgedReplays = 2
    static let stalePausedJobLifetime: TimeInterval = 30 * 60

    @Published private(set) var activeJobID: UUID?
    @Published private(set) var latestProgress: IPhoneExportPreparationProgress?
    /// Performs local receiver/session cleanup. `notifyPeer` is true only when
    /// the currently connected iPhone matches this durable job's binding.
    var onRequestTermination: ((_ jobID: UUID, _ notifyPeer: Bool) -> Void)?

    /// Additional admission for phone-initiated jobs only; ordinary exports
    /// retain their existing transport behavior.
    var contextAutomationPeerAdmission: ((UUID, SyncService, IPhoneExportRequest.ResponseMode) -> Bool)?
    var contextAutomationOwnsJob: ((UUID) -> Bool)?

    func contextRequest(jobID: UUID) -> IPhoneExportRequest? {
        guard resolveStorageRoot() else { return nil }
        return records[jobID]?.request
    }
    func canExplicitlyResumeContext(jobID: UUID) -> Bool {
        guard let record = records[jobID], record.request.responseMode == .contextStore,
              !record.state.isTerminal, waiters[jobID] == nil else { return false }
        return record.state == .sent || record.paused
    }

    private let fileManager: FileManager
    private let storageRoot: MacConnectedExportJobStorageRoot
    private var rootURL: URL? { storageRoot.url }
    private let now: () -> Date
    private var records: [UUID: JobRecord] = [:]
    private var waiters: [UUID: PendingWaiter] = [:]
    #if DEBUG
    var failNextPersistForTesting = false
    #endif

    init(
        rootURL: URL? = nil,
        storageRoot: MacConnectedExportJobStorageRoot? = nil,
        fileManager: FileManager = .default,
        now: @escaping () -> Date = Date.init
    ) {
        self.fileManager = fileManager
        self.now = now
        if let rootURL {
            self.storageRoot = MacConnectedExportJobStorageRoot(resolver: { rootURL })
        } else if let storageRoot {
            self.storageRoot = storageRoot
        } else if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil {
            // Explicit isolated test storage; never a production fallback.
            let testRoot = fileManager.temporaryDirectory
                .appendingPathComponent("HealthMdConnectedExportTests-\(UUID().uuidString)", isDirectory: true)
            self.storageRoot = MacConnectedExportJobStorageRoot(resolver: { testRoot })
        } else {
            self.storageRoot = MacConnectedExportJobStorageRoot(fileManager: fileManager)
        }
        _ = try? self.storageRoot.resolve()
        restoreJobs()
    }

    private func resolveStorageRoot() -> Bool {
        if rootURL != nil { return true }
        do {
            _ = try storageRoot.resolve()
            restoreJobs()
            return true
        } catch {
            // No reads, writes, admission or durable response from temporary
            // storage. The same coordinator can retry resolution after recovery.
            return false
        }
    }

    func requestExport(
        _ exportRequest: ExportRequest,
        syncService: SyncService,
        destinationStatus: MacDestinationStatus,
        onDurableAdmission: (() -> Void)? = nil
    ) async -> ExportResponse {
        guard resolveStorageRoot() else {
            return .unavailable("The Mac could not access durable export job storage.",
                                reason: "job_storage_unavailable", jobID: exportRequest.jobID)
        }
        cleanupExpiredJobs()
        if let jobID = exportRequest.jobID,
           contextAutomationPeerAdmission?(jobID, syncService, exportRequest.responseMode) == false {
            return .unavailable("Authenticated context peer is unavailable.", reason: "context_peer_unavailable")
        }
        guard exportRequest.rawProfile != .healthDataProjection
                || exportRequest.canonicalSelection != nil,
              exportRequest.rawProfile != .canonicalSourceRecordsV1
                || exportRequest.canonicalSelection == nil,
              exportRequest.canonicalSelection == nil
                || exportRequest.rawProfile == .healthDataProjection
                || exportRequest.responseMode == .writeFiles
                || exportRequest.responseMode == .contextStore,
              exportRequest.canonicalSelection == nil
                || exportRequest.settingsPolicy == .requestedDatesOnly else {
            return .unavailable(
                "Canonical projection selection is inconsistent.",
                reason: "invalid_canonical_selection"
            )
        }
        if exportRequest.canonicalSelection != nil,
           syncService.remoteCapabilities?.supportsCanonicalHealthDataSelection != true {
            return .unavailable(
                "The connected iPhone cannot apply canonical export selection.",
                reason: "unsupported_canonical_selection"
            )
        }
        if let selection = exportRequest.canonicalSelection,
           !Set(selection.metricIDs).isSubset(of: HealthMetrics.availableMetricIDsInCurrentBuild) {
            // Rejected before anything is persisted, so it can never be replayed.
            return .unavailable(
                "The selection contains metric identifiers this Health.md build does not support.",
                reason: "unsupported_canonical_selection"
            )
        }
        if exportRequest.responseMode == .contextStore {
            guard exportRequest.requestedBy == .cli,
                  exportRequest.rawProfile == nil,
                  exportRequest.settingsPolicy == .requestedDatesOnly,
                  let selection = exportRequest.canonicalSelection,
                  !selection.metricIDs.isEmpty,
                  !selection.sourceIDs.isEmpty,
                  selection.objectPaths.isEmpty,
                  selection.fieldPointers.isEmpty else {
                return .unavailable(
                    "Request-scoped context fields are inconsistent.",
                    reason: "invalid_context_selection"
                )
            }
        }
        if let jobID = exportRequest.jobID, let existing = records[jobID] {
            guard Self.matches(existing: existing, request: exportRequest) else {
                return .unavailable(
                    "This job identifier is already bound to a different immutable request.",
                    reason: "job_id_request_mismatch",
                    jobID: jobID
                )
            }
            return await resumeExport(
                jobID: jobID,
                waitTimeoutSeconds: exportRequest.waitTimeoutSeconds,
                syncService: syncService,
                destinationStatus: destinationStatus
            )
        }
        if let rejection = preflight(
            dateSelection: exportRequest.dateSelection,
            responseMode: exportRequest.responseMode,
            rawProfile: exportRequest.rawProfile,
            syncService: syncService,
            destinationStatus: destinationStatus
        ) { return rejection }
        guard activeJobID == nil else {
            return .unavailable("Another iPhone export request is already active.", reason: "export_in_progress")
        }
        if exportRequest.dateSelection == .explicitRange {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = .current
            let dates = ExportOrchestrator.dateRange(
                from: exportRequest.startDate,
                to: exportRequest.endDate,
                calendar: calendar
            )
            guard !dates.isEmpty else {
                return .unavailable("Choose a valid date range.", reason: "invalid_date_range")
            }
        } else if exportRequest.requestedDateIdentifiers != nil {
            return .unavailable(
                "All-available requests cannot include a pre-resolved date set.",
                reason: "invalid_date_selection"
            )
        }

        let createdAt = now()
        let request = IPhoneExportRequest(
            jobID: exportRequest.jobID ?? UUID(),
            createdAt: createdAt,
            dateSelection: exportRequest.dateSelection,
            dateRangeStart: exportRequest.startDate,
            dateRangeEnd: exportRequest.endDate,
            requestedDateIdentifiers: exportRequest.requestedDateIdentifiers,
            requestedBy: exportRequest.requestedBy,
            settingsPolicy: exportRequest.settingsPolicy,
            responseMode: exportRequest.responseMode,
            rawProfile: exportRequest.rawProfile,
            canonicalSelection: exportRequest.canonicalSelection
        )
        let peerBinding = syncService.remoteCapabilities.flatMap {
            ConnectedCorpusTransferNegotiator.negotiateDurable(
                source: $0,
                destination: syncService.localCapabilities
            )?.peerBinding
        }
        let record = JobRecord(
            request: request,
            createdAt: createdAt,
            expiresAt: createdAt.addingTimeInterval(Self.jobLifetime),
            updatedAt: createdAt,
            state: .sent,
            paused: false,
            progress: nil,
            terminalResponse: nil,
            spoolArtifact: nil,
            corpusSessionID: nil,
            corpusRequestFingerprint: nil,
            nextPartitionIndex: nil,
            sourceInstallationID: peerBinding?.sourceInstallationID,
            destinationInstallationID: peerBinding?.destinationInstallationID
        )
        do {
            try persist(record)
        } catch {
            return .unavailable("The Mac could not create the durable export job.", reason: "job_persistence_failed")
        }
        records[request.jobID] = record
        activeJobID = request.jobID
        latestProgress = nil
        onDurableAdmission?()
        syncService.send(.iphoneExportRequest(request))
        return await waitForJob(jobID: request.jobID, timeoutSeconds: exportRequest.waitTimeoutSeconds)
    }

    func jobResponse(jobID: UUID) -> ExportResponse {
        guard resolveStorageRoot() else {
            return .unavailable("The Mac could not access durable export job storage.",
                                reason: "job_storage_unavailable", jobID: jobID)
        }
        cleanupExpiredJobs()
        guard let record = records[jobID] else {
            return .unavailable("No durable export job exists for this identifier.", reason: "job_not_found", jobID: jobID)
        }
        return response(for: record)
    }

    func resolvedDateIdentifiers(jobID: UUID) -> [String]? {
        cleanupExpiredJobs()
        guard let record = records[jobID] else { return nil }
        let identifiers = expectedDateIdentifiers(for: record)
        return identifiers.isEmpty ? nil : identifiers
    }

    func appJobResponse(jobID: UUID) -> ExportResponse {
        cleanupExpiredJobs()
        guard let record = records[jobID] else {
            return .unavailable("No durable export job exists for this identifier.", reason: "job_not_found", jobID: jobID)
        }
        return response(for: record)
    }

    func resumeExport(
        jobID: UUID,
        waitTimeoutSeconds: TimeInterval,
        syncService: SyncService,
        destinationStatus: MacDestinationStatus
    ) async -> ExportResponse {
        cleanupExpiredJobs()
        guard var record = records[jobID] else {
            return .unavailable("No durable export job exists for this identifier.", reason: "job_not_found", jobID: jobID)
        }
        if record.state.isTerminal { return response(for: record) }
        guard matchesBoundPeer(record, syncService: syncService) else {
            return .unavailable(
                "This durable export belongs to a different iPhone installation.",
                reason: "peer_changed",
                jobID: jobID
            )
        }
        if record.request.canonicalSelection != nil,
           syncService.remoteCapabilities?.supportsCanonicalHealthDataSelection != true {
            return .unavailable(
                "The connected iPhone cannot resume canonical export selection.",
                reason: "unsupported_canonical_selection",
                jobID: jobID
            )
        }
        if let rejection = preflight(
            dateSelection: record.request.dateSelection,
            responseMode: record.request.responseMode,
            rawProfile: record.request.rawProfile,
            syncService: syncService,
            destinationStatus: destinationStatus,
            jobID: jobID
        ) { return rejection }
        if let activeJobID, activeJobID != jobID {
            return .unavailable("Another iPhone export request is already active.", reason: "export_in_progress", jobID: jobID)
        }
        guard waiters[jobID] == nil else {
            return .unavailable("Another client is already waiting on this job.", reason: "job_waiter_exists", jobID: jobID)
        }
        record.state = .sent
        record.paused = false
        record.updatedAt = now()
        let persisted = update(record)
        if contextAutomationOwnsJob?(jobID) == true && !persisted {
            return .unavailable("Could not durably resume context job.", reason: "job_persistence_failed", jobID: jobID)
        }
        activeJobID = jobID
        // This is the exact Codable request created by the original POST,
        // including its original createdAt and immutable date identifiers.
        syncService.send(.iphoneExportRequest(record.request))
        return await waitForJob(jobID: jobID, timeoutSeconds: waitTimeoutSeconds)
    }

    func cancelExport(
        jobID: UUID,
        syncService: SyncService
    ) -> ExportResponse {
        cleanupExpiredJobs()
        guard var record = records[jobID] else {
            return .unavailable("No durable export job exists for this identifier.", reason: "job_not_found", jobID: jobID)
        }
        if record.state.isTerminal { return response(for: record) }

        let notifyPeer = matchesBoundPeer(record, syncService: syncService)
        onRequestTermination?(jobID, notifyPeer)
        if notifyPeer {
            sendRemoteCancellation(jobID: jobID, syncService: syncService)
        }
        removeSpoolArtifact(record)
        let terminal = ExportResponse(
            status: .cancelled, jobID: jobID, message: "Export cancelled.",
            successCount: nil, totalCount: nil, filesWritten: nil, externalRecordCount: nil,
            destinationDisplayName: nil, destinationPath: nil,
            failureReason: IPhoneExportFailureReason.cancelled.rawValue,
            rawData: nil,
            rawResult: nil,
            paused: false,
            expiresAt: record.expiresAt,
            durable: true,
            durableState: JobRecord.State.cancelled.rawValue,
            sessionID: record.corpusSessionID,
            committedPartitions: record.progress?.committedPartitions
                ?? record.nextPartitionIndex,
            committedBytes: record.progress?.committedBytes
        )
        record.state = .cancelled
        record.paused = false
        record.terminalResponse = terminal
        record.spoolArtifact = nil
        record.updatedAt = now()
        update(record)
        finishWaiter(jobID: jobID, response: terminal)
        refreshActiveJobID()
        return terminal
    }

    /// Called after hello negotiation. Persisted paused jobs can be resent even
    /// when no HTTP waiter survived the disconnect or app relaunch.
    func resumePausedJobsAfterHello(
        syncService: SyncService,
        destinationStatus: MacDestinationStatus? = nil
    ) {
        cleanupExpiredJobs()
        guard syncService.connectionState == .connected,
              syncService.remoteCapabilities?.supportsIPhoneExportRequests == true else { return }
        // A cancelled job is also a bounded tombstone. If cancellation happened
        // while the bound iPhone was absent, deliver it on the next matching hello
        // so the iPhone can remove its retained outbound checkpoint.
        for (jobID, record) in records where record.state == .cancelled
            && record.sourceInstallationID != nil
            && matchesBoundPeer(record, syncService: syncService) {
            sendRemoteCancellation(jobID: jobID, syncService: syncService)
        }
        for (jobID, record) in records where !record.state.isTerminal && record.paused {
            let invalid = record.request.canonicalSelection.map {
                !Set($0.metricIDs).isSubset(of: HealthMetrics.availableMetricIDsInCurrentBuild)
            } ?? false
            let stale = now().timeIntervalSince(record.updatedAt) > Self.stalePausedJobLifetime
            let looping = record.corpusSessionID == nil
                && (record.unacknowledgedReplays ?? 0) >= Self.maxUnacknowledgedReplays
            guard !(invalid || stale || looping) else {
                _ = finish(jobID: jobID, response: .unavailable(
                    "The paused export was discarded instead of being re-sent to the iPhone.",
                    reason: invalid ? "unsupported_canonical_selection" : "stale_paused_job",
                    jobID: jobID
                ))
                continue
            }
        }
        for (jobID, var record) in records where !record.state.isTerminal && record.paused {
            guard matchesBoundPeer(record, syncService: syncService),
                  record.request.responseMode != .contextStore
                    || record.request.canonicalSelection != nil else { continue }
            if record.request.responseMode == .writeFiles {
                guard let destinationStatus,
                      destinationStatus.destinationFolderSelected,
                      destinationStatus.folderAccessHealthy else { continue }
            }
            record.paused = false
            record.state = .sent
            record.updatedAt = now()
            record.unacknowledgedReplays = (record.unacknowledgedReplays ?? 0) + 1
            let persisted = update(record)
            if contextAutomationOwnsJob?(jobID) == true && !persisted { continue }
            activeJobID = jobID
            syncService.send(.iphoneExportRequest(record.request))
            break // The control plane intentionally serializes connected exports.
        }
    }

    func handleAccepted(_ acknowledgement: IPhoneExportAcknowledgement) {
        cleanupExpiredJobs()
        guard var record = records[acknowledgement.jobID],
              !record.state.isTerminal,
              !record.paused else { return }
        if record.request.dateSelection == .allAvailable {
            guard let start = acknowledgement.resolvedDateRangeStart,
                  let end = acknowledgement.resolvedDateRangeEnd,
                  let identifiers = acknowledgement.resolvedDateIdentifiers,
                  start <= end,
                  !identifiers.isEmpty,
                  identifiers == identifiers.sorted(),
                  Set(identifiers).count == identifiers.count else {
                _ = complete(with: IPhoneExportFailure(
                    jobID: acknowledgement.jobID,
                    reason: .invalidDateRange,
                    message: "The iPhone did not pin a valid all-available-history date set."
                ))
                return
            }
            if let existing = record.resolvedDateIdentifiers {
                guard existing == identifiers,
                      record.resolvedDateRangeStart == start,
                      record.resolvedDateRangeEnd == end else {
                    _ = complete(with: IPhoneExportFailure(
                        jobID: acknowledgement.jobID,
                        reason: .invalidDateRange,
                        message: "The iPhone changed the pinned all-available-history date set."
                    ))
                    return
                }
            } else {
                record.resolvedDateRangeStart = start
                record.resolvedDateRangeEnd = end
                record.resolvedDateIdentifiers = identifiers
            }
        }
        record.state = record.corpusSessionID == nil ? .accepted : .transferring
        record.paused = false
        record.unacknowledgedReplays = nil
        record.updatedAt = now()
        do {
            // All-available corpus admission depends on this exact pinned set.
            // Never acknowledge it only in memory and then accept partition bytes.
            try persist(record)
            records[record.request.jobID] = record
        } catch {
            _ = complete(with: IPhoneExportFailure(
                jobID: acknowledgement.jobID,
                reason: .unknown,
                message: "The Mac could not persist the pinned export range."
            ))
            return
        }
        activeJobID = acknowledgement.jobID
        resetWaiterTimeout(for: acknowledgement.jobID)
    }

    func handlePreparationProgress(_ progress: IPhoneExportPreparationProgress) {
        cleanupExpiredJobs()
        guard var record = records[progress.jobID],
              !record.state.isTerminal,
              !record.paused else { return }
        let previousProgress = record.progress
        record.state = record.corpusSessionID == nil ? .preparing : .transferring
        record.paused = false
        record.progress = DurableProgress(
            processedDays: max(previousProgress?.processedDays ?? 0, progress.processedDays),
            totalDays: progress.totalDays,
            currentDate: progress.processedDays >= (previousProgress?.processedDays ?? 0)
                ? progress.currentDate : previousProgress?.currentDate,
            message: progress.message,
            filesWritten: previousProgress?.filesWritten,
            committedPartitions: previousProgress?.committedPartitions,
            committedBytes: previousProgress?.committedBytes
        )
        record.updatedAt = now()
        update(record)
        latestProgress = progress
        resetWaiterTimeout(for: progress.jobID)
    }

    func handleMacExportProgress(_ progress: MacExportProgress) {
        cleanupExpiredJobs()
        guard var record = records[progress.jobID],
              !record.state.isTerminal,
              !record.paused else { return }
        let previousProgress = record.progress
        record.state = .transferring
        record.paused = false
        record.progress = DurableProgress(
            processedDays: max(previousProgress?.processedDays ?? 0, progress.processedDays),
            totalDays: progress.totalDays,
            currentDate: progress.processedDays >= (previousProgress?.processedDays ?? 0)
                ? progress.currentDate : previousProgress?.currentDate,
            message: progress.message,
            filesWritten: progress.filesWritten,
            committedPartitions: previousProgress?.committedPartitions,
            committedBytes: previousProgress?.committedBytes
        )
        record.updatedAt = now()
        update(record)
        resetWaiterTimeout(for: progress.jobID)
    }

    func handleValidatedTransferProgress(jobID: UUID) {
        cleanupExpiredJobs()
        guard var record = records[jobID],
              !record.state.isTerminal,
              !record.paused else { return }
        record.state = .transferring
        record.paused = false
        record.updatedAt = now()
        update(record)
        resetWaiterTimeout(for: jobID)
    }

    func handleCorpusStatus(
        _ snapshot: ConnectedCorpusProgressSnapshot,
        syncService: SyncService
    ) {
        cleanupExpiredJobs()
        guard var record = records[snapshot.jobID],
              !record.state.isTerminal,
              matchesBoundPeer(record, syncService: syncService),
              record.corpusSessionID.map({ $0 == snapshot.sessionID }) ?? true,
              record.corpusRequestFingerprint.map({ $0 == snapshot.requestFingerprint }) ?? true else {
            return
        }
        let previousProgress = record.progress
        if let lastUpdatedAt = record.lastCorpusStatusUpdatedAt,
           snapshot.updatedAt < lastUpdatedAt {
            return
        }
        record.lastCorpusStatusUpdatedAt = max(
            record.lastCorpusStatusUpdatedAt ?? snapshot.updatedAt,
            snapshot.updatedAt
        )
        record.corpusSessionID = snapshot.sessionID
        record.corpusRequestFingerprint = snapshot.requestFingerprint
        let committedPartitions = max(
            previousProgress?.committedPartitions ?? record.nextPartitionIndex ?? 0,
            snapshot.committedPartitionCount
        )
        let committedBytes = max(previousProgress?.committedBytes ?? 0, snapshot.committedBytes)
        let processedDays = max(previousProgress?.processedDays ?? 0, snapshot.processedDays)
        record.nextPartitionIndex = committedPartitions
        record.progress = DurableProgress(
            processedDays: processedDays,
            totalDays: snapshot.totalDays,
            currentDate: snapshot.processedDays >= (previousProgress?.processedDays ?? 0)
                ? snapshot.currentDate : previousProgress?.currentDate,
            message: snapshot.message ?? "Durable export \(snapshot.state.rawValue).",
            filesWritten: previousProgress?.filesWritten,
            committedPartitions: committedPartitions,
            committedBytes: committedBytes
        )
        record.paused = snapshot.state == .paused
        switch snapshot.state {
        case .preparing: record.state = .preparing
        case .transferring: record.state = .transferring
        case .paused: record.state = .paused
        case .finalizing, .completed, .partialSuccess:
            // The application result remains authoritative; status keeps the
            // durable job visible while finalization/result delivery catches up.
            record.state = .transferring
        case .failed, .expired, .cancelled:
            // The peer's terminal snapshot is authoritative, but local receiver
            // state and spools still require cleanup if its explicit cancel or
            // rejection frame was lost.
            onRequestTermination?(snapshot.jobID, false)
            record.updatedAt = now()
            update(record)
            let status: ExportResponse.Status = snapshot.state == .cancelled ? .cancelled : .failure
            _ = finish(jobID: snapshot.jobID, response: ExportResponse(
                status: status,
                jobID: snapshot.jobID,
                message: snapshot.message ?? "Durable export \(snapshot.state.rawValue).",
                successCount: nil,
                totalCount: snapshot.totalDays,
                filesWritten: record.progress?.filesWritten,
                externalRecordCount: nil,
                destinationDisplayName: nil,
                destinationPath: nil,
                failureReason: snapshot.state.rawValue,
                rawData: nil,
                rawResult: nil,
                paused: false,
                fractionComplete: Double(processedDays) / Double(max(snapshot.totalDays, 1)),
                processedDays: processedDays,
                expiresAt: record.expiresAt,
                durable: true,
                durableState: snapshot.state.rawValue,
                sessionID: snapshot.sessionID,
                committedPartitions: committedPartitions,
                committedBytes: committedBytes
            ))
            return
        }
        record.updatedAt = now()
        update(record)
        resetWaiterTimeout(for: snapshot.jobID)
    }

    func handleCorpusSession(
        _ open: ConnectedCorpusTransferOpen,
        disposition: ConnectedCorpusTransferDisposition
    ) {
        cleanupExpiredJobs()
        guard disposition.disposition != .reject,
              var record = records[open.session.jobID], !record.state.isTerminal,
              open.session.createdAt.timeIntervalSinceReferenceDate.isFinite,
              open.session.createdAt <= now().addingTimeInterval(5 * 60),
              record.corpusSessionCreatedAt.map({ $0 == open.session.createdAt }) ?? true else {
            return
        }
        record.corpusSessionCreatedAt = open.session.createdAt
        record.expiresAt = max(
            record.createdAt.addingTimeInterval(Self.jobLifetime),
            open.session.createdAt.addingTimeInterval(Self.jobLifetime)
        )
        record.corpusSessionID = open.session.sessionID
        record.corpusRequestFingerprint = open.session.requestFingerprint
        record.nextPartitionIndex = max(
            record.nextPartitionIndex ?? 0,
            disposition.nextPartitionIndex
        )
        record.state = .transferring
        record.paused = false
        record.updatedAt = now()
        update(record)
    }

    func accepts(_ manifest: ConnectedTransferManifest) -> Bool {
        cleanupExpiredJobs()
        guard let record = records[manifest.jobID], !record.state.isTerminal else { return false }
        switch manifest.kind {
        case .canonicalRawResultV1:
            return record.request.responseMode == .rawJSON
                && record.request.rawProfile == .canonicalSourceRecordsV1
                && manifest.payloadSchemaVersion == CanonicalRawResultEnvelope.currentSchemaVersion
        case .macExportJobV1:
            return record.request.responseMode == .writeFiles && manifest.payloadSchemaVersion == 1
        case .connectedCorpusPartitionV1:
            return manifest.corpusPartition?.jobID == record.request.jobID
                && manifest.payloadSchemaVersion == ConnectedCorpusPartitionFileManifest.currentVersion
        }
    }

    func accepts(
        _ open: ConnectedCorpusTransferOpen,
        localInstallationID: UUID?,
        remoteInstallationID: UUID?
    ) -> Bool {
        cleanupExpiredJobs()
        guard var record = records[open.session.jobID], !record.state.isTerminal,
              open.partition.jobID == open.session.jobID,
              let manifest = open.exportManifest,
              record.corpusSessionID.map({ $0 == open.session.sessionID }) ?? true,
              record.corpusRequestFingerprint.map({ $0 == open.session.requestFingerprint }) ?? true,
              manifest.historyObservation.map({ $0.allAvailable == (record.request.dateSelection == .allAvailable) }) ?? true else { return false }
        let matches: Bool
        if record.request.dateSelection == .allAvailable {
            matches = record.resolvedDateIdentifiers == manifest.requestedDateIdentifiers
                && record.resolvedDateRangeStart == manifest.dateRangeStart
                && record.resolvedDateRangeEnd == manifest.dateRangeEnd
        } else if let expected = record.request.requestedDateIdentifiers,
                  let supplied = manifest.requestedDateIdentifiers {
            matches = expected == supplied
        } else {
            matches = Calendar.current.isDate(manifest.dateRangeStart, inSameDayAs: record.request.dateRangeStart)
                && Calendar.current.isDate(manifest.dateRangeEnd, inSameDayAs: record.request.dateRangeEnd)
        }
        let expectedSourceIDs = record.request.canonicalSelection?.sourceIDs
        let normalizedExpectedSourceIDs = expectedSourceIDs.map { Array(Set($0)).sorted() }
        guard matches,
              record.request.canonicalSelection == manifest.canonicalSelection,
              normalizedExpectedSourceIDs == manifest.selectedSourceIDs else {
            return false
        }
        let modeMatches: Bool
        switch manifest.mode {
        case .writeFiles:
            modeMatches = record.request.responseMode == .writeFiles
        case .strictRaw:
            let manifestProfile = manifest.rawProfile ?? .canonicalSourceRecordsV1
            modeMatches = record.request.responseMode == .rawJSON
                && record.request.rawProfile == manifestProfile
                && record.request.canonicalSelection == manifest.canonicalSelection
        case .encryptedContext:
            modeMatches = record.request.responseMode == .contextStore
                && record.request.canonicalSelection != nil
        }
        guard modeMatches else { return false }

        switch (record.sourceInstallationID, record.destinationInstallationID) {
        case let (sourceInstallationID?, destinationInstallationID?):
            return sourceInstallationID == remoteInstallationID
                && destinationInstallationID == localInstallationID
                && open.session.peerBinding == ConnectedCorpusPeerBinding(
                    sourceInstallationID: sourceInstallationID,
                    destinationInstallationID: destinationInstallationID
                )
        case (nil, nil):
            guard let binding = open.session.peerBinding else {
                return true
            }
            // Version 1 predates persisted installation IDs. Adopt one binding
            // only when it exactly matches the authenticated live peers, then
            // persist the migration before admitting any partition bytes.
            guard (1..<JobRecord.currentVersion).contains(record.version),
                  open.session.protocolVersion >= 2,
                  let localInstallationID,
                  let remoteInstallationID,
                  binding.sourceInstallationID == remoteInstallationID,
                  binding.destinationInstallationID == localInstallationID else {
                return false
            }
            record.version = JobRecord.currentVersion
            record.sourceInstallationID = binding.sourceInstallationID
            record.destinationInstallationID = binding.destinationInstallationID
            do {
                try persist(record)
                records[record.request.jobID] = record
                return true
            } catch {
                return false
            }
        default:
            // A partially persisted binding is malformed and must never be
            // completed from untrusted transfer input.
            return false
        }
    }

    @discardableResult
    func complete(with payload: MacExportResultPayload) -> Bool {
        guard let record = records[payload.jobID], !record.state.isTerminal,
              record.request.responseMode != .contextStore else { return false }
        return completeResult(payload, record: record)
    }

    @discardableResult
    func completeEncryptedContext(with evidence: MacEncryptedContextCommitEvidence) -> Bool {
        let payload = evidence.result
        guard let record = records[payload.jobID], !record.state.isTerminal,
              record.request.responseMode == .contextStore,
              evidence.manifest.mode == .encryptedContext,
              evidence.manifest.canonicalSelection == record.request.canonicalSelection,
              evidence.manifest.requestedDateIdentifiers == expectedDateIdentifiers(for: record),
              payload.totalFilesWritten == 0 else { return false }
        return completeResult(payload, record: record)
    }

    private func completeResult(_ payload: MacExportResultPayload, record: JobRecord) -> Bool {
        let status: ExportResponse.Status
        switch payload.status {
        case .success: status = .success
        case .partialSuccess: status = .partialSuccess
        case .failure: status = .failure
        case .cancelled: status = .cancelled
        }
        return finish(jobID: payload.jobID, response: ExportResponse(
            status: status,
            jobID: payload.jobID,
            message: record.request.responseMode == .contextStore
                ? "Committed \(payload.successCount)/\(payload.totalCount) day(s) to encrypted query context."
                : completionMessage(for: payload),
            successCount: payload.successCount,
            totalCount: payload.totalCount,
            filesWritten: payload.totalFilesWritten,
            filesWrittenIsLowerBound: payload.hasAuthoritativeFileCount ? nil : true,
            externalRecordCount: payload.externalRecordFileCount,
            dailyNotesUpdated: payload.dailyNoteUpdateCount > 0 ? payload.dailyNoteUpdateCount : nil,
            dailyNotesSkipped: payload.dailyNoteSkipCount > 0 ? payload.dailyNoteSkipCount : nil,
            destinationDisplayName: payload.destinationDisplayName,
            destinationPath: payload.destinationPathForDisplay,
            failureReason: payload.failedDateDetails.first?.reason.rawValue,
            rawData: nil,
            rawResult: nil,
            paused: false,
            expiresAt: record.expiresAt
        ))
    }

    @discardableResult
    func complete(with strictResult: CanonicalRawResultEnvelope, jobID: UUID) -> Bool {
        guard let record = records[jobID], !record.state.isTerminal else { return false }
        let expectedStrings = expectedDateIdentifiers(for: record)
        guard !expectedStrings.isEmpty else {
            _ = finish(jobID: jobID, response: ExportResponse(
                status: .failure, jobID: jobID,
                message: "The durable export job has no pinned date set.",
                successCount: 0, totalCount: 0, filesWritten: 0, externalRecordCount: 0,
                destinationDisplayName: nil, destinationPath: nil,
                failureReason: "missing_resolved_date_set", rawData: nil, rawResult: nil,
                paused: false, expiresAt: record.expiresAt
            ))
            return false
        }
        let expectedProfile = record.request.rawProfile
        let expectsLosslessArchive = expectedProfile == .canonicalSourceRecordsV1
            || record.request.canonicalSelection?.detailLevel == .lossless
        let issues = expectedProfile.map {
            strictResult.strictValidationIssues(
                expectedDates: expectedStrings,
                expectedProfile: $0,
                expectsLosslessArchive: expectsLosslessArchive
            )
        } ?? ["raw_result_profile_mismatch"]
        guard issues.isEmpty else {
            _ = finish(jobID: jobID, response: ExportResponse(
                status: .failure, jobID: jobID,
                message: "The iPhone returned an invalid strict raw result.",
                successCount: 0, totalCount: expectedStrings.count, filesWritten: 0, externalRecordCount: 0,
                destinationDisplayName: nil, destinationPath: nil,
                failureReason: "raw_profile_response_mismatch", rawData: nil, rawResult: nil,
                paused: false, expiresAt: record.expiresAt
            ))
            return false
        }
        let incomplete = strictResult.hasPartialResult
            || strictResult.totalRequestedDays != expectedStrings.count
            || strictResult.days.count != expectedStrings.count
        let retained = strictResult.calculatedCaptureSummary.retainedDayCount
        return finish(jobID: jobID, response: ExportResponse(
            status: incomplete ? .partialSuccess : .success,
            jobID: jobID,
            message: incomplete
                ? "Fetched canonical raw data for \(retained)/\(expectedStrings.count) day(s) with incomplete capture."
                : "Fetched canonical raw data for all \(expectedStrings.count) requested day(s).",
            successCount: retained, totalCount: expectedStrings.count, filesWritten: 0, externalRecordCount: 0,
            destinationDisplayName: nil, destinationPath: nil,
            failureReason: incomplete ? "incomplete_raw_capture" : nil,
            rawData: nil, rawResult: strictResult, paused: false, expiresAt: record.expiresAt
        ))
    }

    @discardableResult
    func complete(
        with strictSpool: CanonicalRawResultSpool,
        jobID: UUID
    ) async -> StrictSpoolCompletion {
        cleanupExpiredJobs()
        guard let record = records[jobID] else {
            strictSpool.remove()
            return .rejected
        }
        if record.state.isTerminal {
            let status = record.terminalResponse?.status
            guard record.state == .completed,
                  status == .success || status == .partialSuccess else {
                strictSpool.remove()
                return .rejected
            }
            if validateSpoolArtifact(record) {
                strictSpool.remove()
                return .installed
            }
            do {
                guard let terminalResponse = record.terminalResponse else {
                    strictSpool.remove()
                    return .rejected
                }
                let temporary = try await Self.composeControlResponse(
                    terminalResponse,
                    rawResultFile: strictSpool.file,
                    progress: {}
                )
                strictSpool.remove()
                let artifact = try installSpool(
                    temporary,
                    jobID: jobID,
                    start: strictSpool.dateRangeStart,
                    end: strictSpool.dateRangeEnd,
                    totalDays: strictSpool.totalRequestedDays
                )
                var repaired = record
                repaired.spoolArtifact = artifact
                repaired.updatedAt = now()
                guard update(repaired) else { return .retryable }
                return .installed
            } catch {
                strictSpool.remove()
                return .retryable
            }
        }
        let expectedCount = expectedDateIdentifiers(for: record).count
        guard expectedCount > 0,
              let expectedProfile = record.request.rawProfile,
              strictSpool.profile == expectedProfile,
              strictSpool.canonicalSelection == record.request.canonicalSelection,
              strictSpool.totalRequestedDays == expectedCount else {
            strictSpool.remove()
            _ = finish(jobID: jobID, response: ExportResponse(
                status: .failure, jobID: jobID,
                message: "The iPhone returned an invalid partitioned strict raw result.",
                successCount: 0, totalCount: expectedCount, filesWritten: 0, externalRecordCount: 0,
                destinationDisplayName: nil, destinationPath: nil,
                failureReason: "raw_profile_response_mismatch", rawData: nil, rawResult: nil,
                paused: false, expiresAt: record.expiresAt
            ))
            return .rejected
        }
        let incomplete = strictSpool.hasPartialResult
        var response = ExportResponse(
            status: incomplete ? .partialSuccess : .success,
            jobID: jobID,
            message: incomplete
                ? "Fetched canonical raw data for \(strictSpool.captureSummary.retainedDayCount)/\(expectedCount) day(s) with incomplete capture."
                : "Fetched canonical raw data for all \(expectedCount) requested day(s).",
            successCount: strictSpool.captureSummary.retainedDayCount,
            totalCount: expectedCount,
            filesWritten: 0,
            externalRecordCount: 0,
            destinationDisplayName: nil,
            destinationPath: nil,
            failureReason: incomplete ? "incomplete_raw_capture" : nil,
            rawData: nil,
            rawResult: nil,
            paused: false,
            expiresAt: record.expiresAt
        )
        do {
            let temporary = try await Self.composeControlResponse(response, rawResultFile: strictSpool.file) {
                self.cleanupExpiredJobs()
                guard self.records[jobID]?.state.isTerminal == false else { throw CancellationError() }
                self.resetWaiterTimeout(for: jobID)
            }
            strictSpool.remove()
            cleanupExpiredJobs()
            guard records[jobID]?.state.isTerminal == false else {
                temporary.remove()
                return .rejected
            }
            let artifact = try installSpool(
                temporary,
                jobID: jobID,
                start: strictSpool.dateRangeStart,
                end: strictSpool.dateRangeEnd,
                totalDays: strictSpool.totalRequestedDays
            )
            guard var updated = records[jobID], !updated.state.isTerminal else {
                return .rejected
            }
            updated.spoolArtifact = artifact
            updated.updatedAt = now()
            guard update(updated) else { return .retryable }
            response = responseWithSpool(response, artifact: artifact, jobID: jobID)
            return finish(jobID: jobID, response: response, preservingSpool: true)
                ? .installed
                : .retryable
        } catch {
            strictSpool.remove()
            return .retryable
        }
    }

    @discardableResult
    func complete(with rawData: IPhoneExportRawDataPayload) -> Bool {
        guard let record = records[rawData.jobID], !record.state.isTerminal else { return false }
        if record.request.rawProfile != nil {
            return finish(jobID: rawData.jobID, response: ExportResponse(
                status: .failure, jobID: rawData.jobID,
                message: "The iPhone attempted an unbounded strict raw response. Update Health.md on both devices.",
                successCount: 0, totalCount: rawData.totalDays, filesWritten: 0, externalRecordCount: 0,
                destinationDisplayName: nil, destinationPath: nil,
                failureReason: "strict_raw_stream_required", rawData: nil, rawResult: nil,
                paused: false, expiresAt: record.expiresAt
            ))
        }
        let successCount = rawData.records.count
        let externalCount = rawData.externalDailyRecords.filter(\.shouldExport).count
        return finish(jobID: rawData.jobID, response: ExportResponse(
            status: successCount > 0 ? .success : .failure,
            jobID: rawData.jobID,
            message: successCount > 0
                ? "Fetched raw health data for \(successCount)/\(rawData.totalDays) day(s)."
                : "No raw health data was found for the requested date range.",
            successCount: successCount, totalCount: rawData.totalDays, filesWritten: 0,
            externalRecordCount: externalCount,
            destinationDisplayName: nil, destinationPath: nil,
            failureReason: rawData.failedDateDetails.first?.reason.rawValue,
            rawData: rawData, rawResult: nil, paused: false, expiresAt: record.expiresAt
        ))
    }

    @discardableResult
    func complete(with failure: MacExportFailure) -> Bool {
        guard let jobID = failure.jobID, let record = records[jobID], !record.state.isTerminal else { return false }
        return finish(jobID: jobID, response: ExportResponse(
            status: failure.reason == .cancelled ? .cancelled : .failure,
            jobID: jobID, message: failure.message,
            successCount: 0, totalCount: nil, filesWritten: 0, externalRecordCount: nil,
            destinationDisplayName: nil, destinationPath: nil,
            failureReason: failure.reason.rawValue, rawData: nil, rawResult: nil,
            paused: false, expiresAt: record.expiresAt
        ))
    }

    @discardableResult
    func complete(with failure: IPhoneExportFailure) -> Bool {
        guard let jobID = failure.jobID, let record = records[jobID], !record.state.isTerminal else { return false }
        return finish(jobID: jobID, response: ExportResponse(
            status: .unavailable, jobID: jobID, message: failure.message,
            successCount: nil, totalCount: nil, filesWritten: nil, externalRecordCount: nil,
            destinationDisplayName: nil, destinationPath: nil,
            failureReason: failure.reason.rawValue, rawData: nil, rawResult: nil,
            paused: false, expiresAt: record.expiresAt
        ))
    }

    /// Backward-compatible entry point used by the HTTP connection monitor.
    /// Detaching a client is explicitly not cancellation.
    func cancelRequestForDisconnectedClient(jobID: UUID) {
        detachWaiter(jobID: jobID, timedOut: false)
    }

    func handlePeerDisconnectForResume() {
        cleanupExpiredJobs()
        for (jobID, var record) in records where !record.state.isTerminal {
            record.state = .paused
            record.paused = true
            record.progress = DurableProgress(
                processedDays: record.progress?.processedDays ?? 0,
                totalDays: max(record.progress?.totalDays ?? 1, 1),
                currentDate: record.progress?.currentDate,
                message: "Waiting for the iPhone to reconnect and resume…",
                filesWritten: record.progress?.filesWritten,
                committedPartitions: record.progress?.committedPartitions,
                committedBytes: record.progress?.committedBytes
            )
            record.updatedAt = now()
            update(record)
            if activeJobID == nil { activeJobID = jobID }
            detachWaiter(jobID: jobID, timedOut: false)
        }
        latestProgress = nil
    }

    /// User-initiated reset: drops every unfinished durable job and the active
    /// marker. Terminal results and all user settings are untouched.
    @discardableResult
    func resetLingeringJobs() -> Int {
        let lingering = records.values.filter { !$0.state.isTerminal }
        for record in lingering {
            let jobID = record.request.jobID
            finishWaiter(jobID: jobID, response: .unavailable(
                "The export was reset.", reason: "reset_by_user", jobID: jobID
            ))
            removeSpoolArtifact(record)
            records.removeValue(forKey: jobID)
            if let directory = jobDirectory(jobID: jobID) {
                try? fileManager.removeItem(at: directory)
            }
        }
        latestProgress = nil
        refreshActiveJobID()
        return lingering.count
    }

    /// Retained for source compatibility; a disconnect now pauses rather than
    /// cancelling durable work.
    func cancelActiveRequestForDisconnect() {
        handlePeerDisconnectForResume()
    }

    private func sendRemoteCancellation(jobID: UUID, syncService: SyncService) {
        syncService.send(.connectedTransferAbort(ConnectedTransferAbort(
            transferID: jobID,
            jobID: jobID,
            reason: .cancelled,
            message: "Mac explicitly cancelled the connected export transfer."
        )))
        syncService.send(.iphoneExportCancel(jobID: jobID))
    }

    private func matchesBoundPeer(_ record: JobRecord, syncService: SyncService) -> Bool {
        guard contextAutomationPeerAdmission?(record.request.jobID, syncService, record.request.responseMode) != false else { return false }
        guard record.sourceInstallationID != nil || record.destinationInstallationID != nil else {
            return true
        }
        return record.sourceInstallationID == syncService.remoteCapabilities?.installationID
            && record.destinationInstallationID == syncService.installationID
    }

    private func preflight(
        dateSelection: IPhoneExportRequest.DateSelection,
        responseMode: IPhoneExportRequest.ResponseMode,
        rawProfile: IPhoneExportRequest.RawProfile?,
        syncService: SyncService,
        destinationStatus: MacDestinationStatus,
        jobID: UUID? = nil
    ) -> ExportResponse? {
        guard syncService.connectionState == .connected else {
            return .unavailable("No iPhone is connected.", reason: "iphone_not_connected", jobID: jobID)
        }
        guard let capabilities = syncService.remoteCapabilities,
              capabilities.platform == .iOS,
              capabilities.supportsIPhoneExportRequests else {
            return .unavailable(
                "Connected iPhone does not support Mac-initiated exports. Update Health.md on iPhone.",
                reason: "unsupported_iphone", jobID: jobID
            )
        }
        if responseMode == .contextStore {
            guard capabilities.supportsRequestScopedContextAcquisition,
                  syncService.localCapabilities.supportsRequestScopedContextAcquisition else {
                return .unavailable(
                    "Connected iPhone cannot perform request-scoped context acquisition. Update Health.md on both devices.",
                    reason: "unsupported_context_acquisition", jobID: jobID
                )
            }
        }
        if dateSelection == .allAvailable {
            guard capabilities.supportsAllAvailableHistoryExportRequests,
                  syncService.localCapabilities.supportsAllAvailableHistoryExportRequests,
                  syncService.localCapabilities.negotiateConnectedCorpusTransfer(with: capabilities) != nil else {
                return .unavailable(
                    "Connected iPhone cannot pin an all-available-history corpus. Update Health.md on both devices.",
                    reason: "unsupported_all_available_history", jobID: jobID
                )
            }
        }
        if let rawProfile {
            guard responseMode == .rawJSON, capabilities.supports(rawProfile: rawProfile) else {
                return .unavailable(
                    "Connected iPhone cannot provide the requested strict raw profile. Update Health.md on iPhone.",
                    reason: "unsupported_raw_profile", jobID: jobID
                )
            }
        }
        let destinationReady = jobID == nil
            ? destinationStatus.canReceiveExports
            : destinationStatus.isConnected
                && destinationStatus.destinationFolderSelected
                && destinationStatus.folderAccessHealthy
        if responseMode == .writeFiles && !destinationReady {
            return .unavailable(
                destinationStatus.notReadyReason ?? "Mac destination is not ready.",
                reason: "mac_destination_unavailable", jobID: jobID
            )
        }
        return nil
    }

    private static func matches(
        existing: JobRecord,
        request: ExportRequest
    ) -> Bool {
        let stored = existing.request
        return stored.dateSelection == request.dateSelection
            && stored.dateRangeStart == request.startDate
            && stored.dateRangeEnd == request.endDate
            && stored.requestedDateIdentifiers == request.requestedDateIdentifiers
            && stored.requestedBy == request.requestedBy
            && stored.settingsPolicy == request.settingsPolicy
            && stored.responseMode == request.responseMode
            && stored.rawProfile == request.rawProfile
            && stored.canonicalSelection == request.canonicalSelection
    }

    private func waitForJob(jobID: UUID, timeoutSeconds: TimeInterval) async -> ExportResponse {
        guard waiters[jobID] == nil else {
            return .unavailable("Another client is already waiting on this job.", reason: "job_waiter_exists", jobID: jobID)
        }
        return await withCheckedContinuation { continuation in
            let token = UUID()
            waiters[jobID] = PendingWaiter(
                continuation: continuation,
                timeoutSeconds: timeoutSeconds,
                timeoutToken: token,
                timeoutTask: makeTimeoutTask(jobID: jobID, timeoutSeconds: timeoutSeconds, token: token)
            )
        }
    }

    private func makeTimeoutTask(jobID: UUID, timeoutSeconds: TimeInterval, token: UUID) -> Task<Void, Never> {
        Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: UInt64(max(timeoutSeconds, 0.001) * 1_000_000_000))
            } catch { return }
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard self?.waiters[jobID]?.timeoutToken == token else { return }
                self?.detachWaiter(jobID: jobID, timedOut: true)
            }
        }
    }

    private func resetWaiterTimeout(for jobID: UUID) {
        guard var waiter = waiters[jobID] else { return }
        waiter.timeoutTask.cancel()
        let token = UUID()
        waiter.timeoutToken = token
        waiter.timeoutTask = makeTimeoutTask(jobID: jobID, timeoutSeconds: waiter.timeoutSeconds, token: token)
        waiters[jobID] = waiter
    }

    private func detachWaiter(jobID: UUID, timedOut: Bool) {
        guard let waiter = waiters.removeValue(forKey: jobID) else { return }
        waiter.timeoutTask.cancel()
        let record = records[jobID]
        waiter.continuation.resume(returning: ExportResponse(
            status: timedOut ? .timedOut : .accepted,
            jobID: jobID,
            message: timedOut
                ? "Timed out waiting; the durable export job is still running."
                : "Client detached; the durable export job is still running.",
            successCount: nil,
            totalCount: record?.progress?.totalDays,
            filesWritten: record?.progress?.filesWritten,
            externalRecordCount: nil,
            destinationDisplayName: nil,
            destinationPath: nil,
            failureReason: timedOut ? IPhoneExportFailureReason.timedOut.rawValue : nil,
            rawData: nil,
            rawResult: nil,
            paused: record?.paused,
            fractionComplete: record?.progress?.fractionComplete,
            processedDays: record?.progress?.processedDays,
            expiresAt: record?.expiresAt,
            durable: true,
            durableState: record?.state.rawValue,
            sessionID: record?.corpusSessionID,
            committedPartitions: record?.progress?.committedPartitions
                ?? record?.nextPartitionIndex,
            committedBytes: record?.progress?.committedBytes
        ))
    }

    @discardableResult
    private func finish(jobID: UUID, response: ExportResponse, preservingSpool: Bool = false) -> Bool {
        cleanupExpiredJobs()
        guard var record = records[jobID], !record.state.isTerminal else { return false }
        record.state = response.status == .cancelled ? .cancelled
            : (response.status == .success || response.status == .partialSuccess ? .completed : .failed)
        record.paused = false
        if !preservingSpool {
            removeSpoolArtifact(record)
            record.spoolArtifact = nil
        }
        record.updatedAt = now()
        let durableResponse = responseWithDurableMetadata(response, record: record)
        record.terminalResponse = responseWithoutSpool(durableResponse)
        guard update(record) else { return false }
        finishWaiter(jobID: jobID, response: durableResponse)
        if activeJobID == jobID { refreshActiveJobID() }
        latestProgress = nil
        return true
    }

    private func finishWaiter(jobID: UUID, response: ExportResponse) {
        guard let waiter = waiters.removeValue(forKey: jobID) else { return }
        waiter.timeoutTask.cancel()
        waiter.continuation.resume(returning: response)
    }

    private func response(for record: JobRecord) -> ExportResponse {
        if var terminal = record.terminalResponse {
            terminal = responseWithDurableMetadata(terminal, record: record)
            if let artifact = record.spoolArtifact {
                terminal = responseWithSpool(terminal, artifact: artifact, jobID: record.request.jobID)
            }
            return terminal
        }
        return ExportResponse(
            status: record.state == .queued || record.state == .sent || record.state == .accepted ? .accepted : .preparing,
            jobID: record.request.jobID,
            message: record.progress?.message ?? (record.paused ? "Export is paused." : "Export job is active."),
            successCount: nil,
            totalCount: record.progress?.totalDays,
            filesWritten: record.progress?.filesWritten,
            externalRecordCount: nil,
            destinationDisplayName: nil,
            destinationPath: nil,
            failureReason: nil,
            rawData: nil,
            rawResult: nil,
            paused: record.paused,
            fractionComplete: record.progress?.fractionComplete,
            processedDays: record.progress?.processedDays,
            expiresAt: record.expiresAt,
            durable: true,
            durableState: record.state.rawValue,
            sessionID: record.corpusSessionID,
            committedPartitions: record.progress?.committedPartitions
                ?? record.nextPartitionIndex,
            committedBytes: record.progress?.committedBytes
        )
    }

    private func responseWithDurableMetadata(
        _ response: ExportResponse,
        record: JobRecord
    ) -> ExportResponse {
        var response = response
        response.durable = true
        response.durableState = response.durableState ?? record.state.rawValue
        response.sessionID = record.corpusSessionID
        response.committedPartitions = record.progress?.committedPartitions
            ?? record.nextPartitionIndex
        response.committedBytes = record.progress?.committedBytes
        return response
    }

    private func responseWithoutSpool(_ response: ExportResponse) -> ExportResponse {
        var copy = response
        copy.spooledControlResponse = nil
        copy.spooledRawDateRangeStart = nil
        copy.spooledRawDateRangeEnd = nil
        copy.spooledRawTotalDays = nil
        return copy
    }

    private func responseWithSpool(_ response: ExportResponse, artifact: JobRecord.SpoolArtifact, jobID: UUID) -> ExportResponse {
        var response = response
        guard let directory = jobDirectory(jobID: jobID),
              validateSpoolArtifact(artifact, jobID: jobID) else { return response }
        let url = directory.appendingPathComponent(artifact.relativePath)
        response.spooledControlResponse = ConnectedTransferPreparedFile(
            url: url, totalBytes: artifact.byteCount, sha256: artifact.sha256
        )
        response.spooledRawDateRangeStart = artifact.dateRangeStart
        response.spooledRawDateRangeEnd = artifact.dateRangeEnd
        response.spooledRawTotalDays = artifact.totalDays
        return response
    }

    private func installSpool(
        _ prepared: ConnectedTransferPreparedFile,
        jobID: UUID,
        start: String,
        end: String,
        totalDays: Int
    ) throws -> JobRecord.SpoolArtifact {
        defer { prepared.remove() }
        try ensureCoordinatorRootIsDurable()
        guard let directory = jobDirectory(jobID: jobID) else { throw CocoaError(.fileWriteUnknown) }
        try fileManager.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try synchronizeCoordinatorRoot()
        let directoryDescriptor = Darwin.open(
            directory.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard directoryDescriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { Darwin.close(directoryDescriptor) }
        var directoryMetadata = stat()
        guard Darwin.fstat(directoryDescriptor, &directoryMetadata) == 0,
              directoryMetadata.st_mode & S_IFMT == S_IFDIR,
              Darwin.fchmod(directoryDescriptor, mode_t(0o700)) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }

        let sourceDescriptor = Darwin.open(
            prepared.url.path,
            O_RDONLY | O_NOFOLLOW | O_CLOEXEC
        )
        guard sourceDescriptor >= 0 else { throw CocoaError(.fileReadNoSuchFile) }
        defer { Darwin.close(sourceDescriptor) }
        var sourceMetadata = stat()
        guard Darwin.fstat(sourceDescriptor, &sourceMetadata) == 0,
              sourceMetadata.st_mode & S_IFMT == S_IFREG,
              sourceMetadata.st_nlink == 1,
              sourceMetadata.st_size == prepared.totalBytes else {
            throw CocoaError(.fileReadCorruptFile)
        }

        let filename = "control-response.json"
        try removeEntryIfPresent(parentDescriptor: directoryDescriptor, name: filename)
        let temporaryName = ".control-response-\(UUID().uuidString).tmp"
        let temporaryDescriptor = temporaryName.withCString {
            Darwin.openat(
                directoryDescriptor,
                $0,
                O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                mode_t(0o600)
            )
        }
        guard temporaryDescriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        var temporaryIsPresent = true
        defer {
            Darwin.close(temporaryDescriptor)
            if temporaryIsPresent {
                _ = temporaryName.withCString { Darwin.unlinkat(directoryDescriptor, $0, 0) }
            }
        }
        let copied = try copyAndHashSpool(
            sourceDescriptor: sourceDescriptor,
            destinationDescriptor: temporaryDescriptor
        )
        guard copied.byteCount == prepared.totalBytes,
              copied.sha256 == prepared.sha256,
              Darwin.fchmod(temporaryDescriptor, mode_t(0o600)) == 0,
              Darwin.fsync(temporaryDescriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        let renameResult = temporaryName.withCString { temporaryPointer in
            filename.withCString { filenamePointer in
                Darwin.renameatx_np(
                    directoryDescriptor,
                    temporaryPointer,
                    directoryDescriptor,
                    filenamePointer,
                    UInt32(RENAME_EXCL | RENAME_NOFOLLOW_ANY)
                )
            }
        }
        guard renameResult == 0,
              Darwin.fsync(directoryDescriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        temporaryIsPresent = false
        return JobRecord.SpoolArtifact(
            relativePath: filename,
            byteCount: prepared.totalBytes,
            sha256: prepared.sha256,
            dateRangeStart: start,
            dateRangeEnd: end,
            totalDays: totalDays,
            directoryDeviceID: UInt64(directoryMetadata.st_dev),
            directoryInode: UInt64(directoryMetadata.st_ino)
        )
    }

    private func removeEntryIfPresent(parentDescriptor: Int32, name: String) throws {
        var metadata = stat()
        let status = name.withCString {
            Darwin.fstatat(parentDescriptor, $0, &metadata, AT_SYMLINK_NOFOLLOW)
        }
        if status != 0 {
            guard errno == ENOENT else { throw CocoaError(.fileWriteUnknown) }
            return
        }
        if metadata.st_mode & S_IFMT == S_IFDIR {
            let descriptor = name.withCString {
                Darwin.openat(
                    parentDescriptor,
                    $0,
                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
                )
            }
            guard descriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
            var descriptorMetadata = stat()
            guard Darwin.fstat(descriptor, &descriptorMetadata) == 0,
                  descriptorMetadata.st_dev == metadata.st_dev,
                  descriptorMetadata.st_ino == metadata.st_ino else {
                Darwin.close(descriptor)
                throw CocoaError(.fileWriteUnknown)
            }
            do {
                try removeDirectoryContents(descriptor)
                guard Darwin.fsync(descriptor) == 0 else {
                    throw CocoaError(.fileWriteUnknown)
                }
                Darwin.close(descriptor)
            } catch {
                Darwin.close(descriptor)
                throw error
            }
            var liveMetadata = stat()
            guard name.withCString({
                Darwin.fstatat(parentDescriptor, $0, &liveMetadata, AT_SYMLINK_NOFOLLOW)
            }) == 0,
                  liveMetadata.st_dev == descriptorMetadata.st_dev,
                  liveMetadata.st_ino == descriptorMetadata.st_ino,
                  name.withCString({
                    Darwin.unlinkat(parentDescriptor, $0, AT_REMOVEDIR)
                  }) == 0 else {
                throw CocoaError(.fileWriteUnknown)
            }
        } else {
            guard name.withCString({ Darwin.unlinkat(parentDescriptor, $0, 0) }) == 0 else {
                throw CocoaError(.fileWriteUnknown)
            }
        }
        guard Darwin.fsync(parentDescriptor) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    private func removeDirectoryContents(_ descriptor: Int32) throws {
        let streamDescriptor = Darwin.dup(descriptor)
        guard streamDescriptor >= 0, let stream = Darwin.fdopendir(streamDescriptor) else {
            if streamDescriptor >= 0 { Darwin.close(streamDescriptor) }
            throw CocoaError(.fileWriteUnknown)
        }
        defer { Darwin.closedir(stream) }
        while let entry = Darwin.readdir(stream) {
            let name = withUnsafeBytes(of: entry.pointee.d_name) { bytes -> String in
                let end = bytes.firstIndex(of: 0) ?? bytes.endIndex
                return String(decoding: bytes[..<end], as: UTF8.self)
            }
            guard name != ".", name != "..", !name.isEmpty, !name.contains("/") else { continue }
            var metadata = stat()
            guard name.withCString({
                Darwin.fstatat(descriptor, $0, &metadata, AT_SYMLINK_NOFOLLOW)
            }) == 0 else {
                throw CocoaError(.fileWriteUnknown)
            }
            if metadata.st_mode & S_IFMT == S_IFDIR {
                let child = name.withCString {
                    Darwin.openat(
                        descriptor,
                        $0,
                        O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
                    )
                }
                guard child >= 0 else { throw CocoaError(.fileWriteUnknown) }
                do {
                    try removeDirectoryContents(child)
                    guard Darwin.fsync(child) == 0 else { throw CocoaError(.fileWriteUnknown) }
                    Darwin.close(child)
                } catch {
                    Darwin.close(child)
                    throw error
                }
                guard name.withCString({ Darwin.unlinkat(descriptor, $0, AT_REMOVEDIR) }) == 0 else {
                    throw CocoaError(.fileWriteUnknown)
                }
            } else {
                guard name.withCString({ Darwin.unlinkat(descriptor, $0, 0) }) == 0 else {
                    throw CocoaError(.fileWriteUnknown)
                }
            }
        }
        guard Darwin.fsync(descriptor) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    private func validateSpoolArtifact(_ record: JobRecord) -> Bool {
        guard let artifact = record.spoolArtifact else { return false }
        return validateSpoolArtifact(artifact, jobID: record.request.jobID)
    }

    private func validateSpoolArtifact(
        _ artifact: JobRecord.SpoolArtifact,
        jobID: UUID
    ) -> Bool {
        guard artifact.relativePath == "control-response.json",
              artifact.byteCount > 0,
              artifact.sha256.count == 64,
              artifact.sha256.allSatisfy({ $0.isHexDigit && !$0.isUppercase }),
              artifact.totalDays > 0,
              let expectedDeviceID = artifact.directoryDeviceID,
              let expectedInode = artifact.directoryInode else {
            return false
        }
        guard let directory = jobDirectory(jobID: jobID) else { return false }
        let directoryDescriptor = Darwin.open(
            directory.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard directoryDescriptor >= 0 else { return false }
        defer { Darwin.close(directoryDescriptor) }
        var directoryMetadata = stat()
        guard Darwin.fstat(directoryDescriptor, &directoryMetadata) == 0,
              directoryMetadata.st_mode & S_IFMT == S_IFDIR,
              UInt64(directoryMetadata.st_dev) == expectedDeviceID,
              UInt64(directoryMetadata.st_ino) == expectedInode else {
            return false
        }
        let descriptor = artifact.relativePath.withCString {
            Darwin.openat(directoryDescriptor, $0, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        }
        guard descriptor >= 0 else { return false }
        defer { Darwin.close(descriptor) }
        var metadata = stat()
        guard Darwin.fstat(descriptor, &metadata) == 0,
              metadata.st_mode & S_IFMT == S_IFREG,
              metadata.st_nlink == 1,
              metadata.st_mode & 0o077 == 0,
              metadata.st_size == artifact.byteCount else {
            return false
        }
        var hasher = SHA256()
        var totalBytes: Int64 = 0
        var buffer = [UInt8](repeating: 0, count: 1_048_576)
        while true {
            let readCount = buffer.withUnsafeMutableBytes {
                Darwin.read(descriptor, $0.baseAddress, $0.count)
            }
            if readCount < 0, errno == EINTR { continue }
            guard readCount >= 0 else { return false }
            if readCount == 0 { break }
            let sum = totalBytes.addingReportingOverflow(Int64(readCount))
            guard !sum.overflow, sum.partialValue <= artifact.byteCount else { return false }
            totalBytes = sum.partialValue
            hasher.update(data: Data(buffer[0..<readCount]))
        }
        var finalMetadata = stat()
        guard Darwin.fstat(descriptor, &finalMetadata) == 0,
              finalMetadata.st_dev == metadata.st_dev,
              finalMetadata.st_ino == metadata.st_ino,
              finalMetadata.st_nlink == 1,
              finalMetadata.st_size == metadata.st_size,
              totalBytes == artifact.byteCount else {
            return false
        }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return digest == artifact.sha256
    }

    private func copyAndHashSpool(
        sourceDescriptor: Int32,
        destinationDescriptor: Int32
    ) throws -> (byteCount: Int64, sha256: String) {
        var hasher = SHA256()
        var totalBytes: Int64 = 0
        var buffer = [UInt8](repeating: 0, count: 1_048_576)
        while true {
            let readCount = buffer.withUnsafeMutableBytes {
                Darwin.read(sourceDescriptor, $0.baseAddress, $0.count)
            }
            if readCount < 0, errno == EINTR { continue }
            guard readCount >= 0 else { throw CocoaError(.fileReadUnknown) }
            if readCount == 0 { break }
            let sum = totalBytes.addingReportingOverflow(Int64(readCount))
            guard !sum.overflow else { throw CocoaError(.fileReadUnknown) }
            totalBytes = sum.partialValue
            var written = 0
            while written < readCount {
                let writeCount = buffer.withUnsafeBytes { bytes in
                    Darwin.write(
                        destinationDescriptor,
                        bytes.baseAddress?.advanced(by: written),
                        readCount - written
                    )
                }
                if writeCount < 0, errno == EINTR { continue }
                guard writeCount > 0 else { throw CocoaError(.fileWriteUnknown) }
                written += writeCount
            }
            guard written == readCount else { throw CocoaError(.fileWriteUnknown) }
            hasher.update(data: Data(buffer[0..<readCount]))
        }
        return (
            totalBytes,
            hasher.finalize().map { String(format: "%02x", $0) }.joined()
        )
    }

    private func removeSpoolArtifact(_ record: JobRecord) {
        guard let artifact = record.spoolArtifact,
              artifact.relativePath == "control-response.json",
              let directory = jobDirectory(jobID: record.request.jobID) else { return }
        let descriptor = Darwin.open(
            directory.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard descriptor >= 0 else { return }
        defer { Darwin.close(descriptor) }
        var metadata = stat()
        guard Darwin.fstat(descriptor, &metadata) == 0,
              artifact.directoryDeviceID == UInt64(metadata.st_dev),
              artifact.directoryInode == UInt64(metadata.st_ino) else { return }
        _ = artifact.relativePath.withCString { Darwin.unlinkat(descriptor, $0, 0) }
        _ = Darwin.fsync(descriptor)
    }

    private func ensureCoordinatorRootIsDurable() throws {
        guard let rootURL else { throw CocoaError(.fileWriteUnknown) }
        try fileManager.createDirectory(
            at: rootURL,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try synchronizeCoordinatorRoot()
        let parentDescriptor = Darwin.open(
            rootURL.deletingLastPathComponent().path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard parentDescriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { Darwin.close(parentDescriptor) }
        guard Darwin.fsync(parentDescriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private func synchronizeCoordinatorRoot() throws {
        guard let rootURL else { throw CocoaError(.fileWriteUnknown) }
        let descriptor = Darwin.open(
            rootURL.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard descriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { Darwin.close(descriptor) }
        guard Darwin.fchmod(descriptor, mode_t(0o700)) == 0,
              Darwin.fsync(descriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    @discardableResult
    private func update(_ record: JobRecord) -> Bool {
        do {
            try persist(record)
            records[record.request.jobID] = record
            return true
        } catch {
            return false
        }
    }

    private func persist(_ record: JobRecord) throws {
        #if DEBUG
        if failNextPersistForTesting {
            failNextPersistForTesting = false
            throw CocoaError(.fileWriteUnknown)
        }
        #endif
        try ensureCoordinatorRootIsDurable()
        guard let directory = jobDirectory(jobID: record.request.jobID) else { throw CocoaError(.fileWriteUnknown) }
        try fileManager.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try synchronizeCoordinatorRoot()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(record)
        guard !data.isEmpty, data.count <= 8 * 1_024 * 1_024 else {
            throw CocoaError(.fileWriteUnknown)
        }
        let directoryDescriptor = Darwin.open(
            directory.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard directoryDescriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { Darwin.close(directoryDescriptor) }
        var directoryMetadata = stat()
        guard Darwin.fstat(directoryDescriptor, &directoryMetadata) == 0,
              directoryMetadata.st_mode & S_IFMT == S_IFDIR,
              Darwin.fchmod(directoryDescriptor, mode_t(0o700)) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        if let artifact = record.spoolArtifact,
           let expectedDeviceID = artifact.directoryDeviceID,
           let expectedInode = artifact.directoryInode {
            guard UInt64(directoryMetadata.st_dev) == expectedDeviceID,
                  UInt64(directoryMetadata.st_ino) == expectedInode else {
                throw CocoaError(.fileWriteUnknown)
            }
        }
        let temporaryName = ".record-\(UUID().uuidString).tmp"
        let temporaryDescriptor = temporaryName.withCString {
            Darwin.openat(
                directoryDescriptor,
                $0,
                O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                mode_t(0o600)
            )
        }
        guard temporaryDescriptor >= 0 else { throw CocoaError(.fileWriteUnknown) }
        var temporaryIsPresent = true
        defer {
            Darwin.close(temporaryDescriptor)
            if temporaryIsPresent {
                _ = temporaryName.withCString { Darwin.unlinkat(directoryDescriptor, $0, 0) }
            }
        }
        try writeAll(data, descriptor: temporaryDescriptor)
        guard Darwin.fchmod(temporaryDescriptor, mode_t(0o600)) == 0,
              Darwin.fsync(temporaryDescriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        let renameResult = temporaryName.withCString { temporaryPointer in
            "record.json".withCString { destinationPointer in
                Darwin.renameatx_np(
                    directoryDescriptor,
                    temporaryPointer,
                    directoryDescriptor,
                    destinationPointer,
                    UInt32(RENAME_NOFOLLOW_ANY)
                )
            }
        }
        guard renameResult == 0,
              Darwin.fsync(directoryDescriptor) == 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        temporaryIsPresent = false
    }

    private func writeAll(_ data: Data, descriptor: Int32) throws {
        try data.withUnsafeBytes { bytes in
            guard let baseAddress = bytes.baseAddress else { return }
            var offset = 0
            while offset < bytes.count {
                let count = Darwin.write(
                    descriptor,
                    baseAddress.advanced(by: offset),
                    bytes.count - offset
                )
                if count < 0, errno == EINTR { continue }
                guard count > 0 else { throw CocoaError(.fileWriteUnknown) }
                offset += count
            }
        }
    }

    private func restoreJobs() {
        guard let rootURL else { return }
        cleanupExpiredJobsFromDisk()
        guard let directories = try? fileManager.contentsOfDirectory(
            at: rootURL, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
        ) else { return }
        for directory in directories {
            let recordURL = directory.appendingPathComponent("record.json")
            guard let data = try? Data(contentsOf: recordURL),
                  let record = try? JSONDecoder().decode(JobRecord.self, from: data),
                  (1...JobRecord.currentVersion).contains(record.version),
                  record.request.jobID.uuidString.caseInsensitiveCompare(directory.lastPathComponent) == .orderedSame,
                  hasValidExpiry(record),
                  record.expiresAt > now() else {
                try? fileManager.removeItem(at: directory)
                continue
            }
            records[record.request.jobID] = record
        }
        refreshActiveJobID()
    }

    private func cleanupExpiredJobs() {
        let expired = records.values.filter { $0.expiresAt <= now() }
        for record in expired {
            finishWaiter(jobID: record.request.jobID, response: .unavailable(
                "The durable export job expired.", reason: "job_expired", jobID: record.request.jobID
            ))
            records.removeValue(forKey: record.request.jobID)
            if let directory = jobDirectory(jobID: record.request.jobID) {
                try? fileManager.removeItem(at: directory)
            }
        }
        cleanupExpiredJobsFromDisk()
        refreshActiveJobID()
    }

    private func cleanupExpiredJobsFromDisk() {
        guard let rootURL,
              let directories = try? fileManager.contentsOfDirectory(
            at: rootURL, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
        ) else { return }
        for directory in directories {
            let recordURL = directory.appendingPathComponent("record.json")
            guard let data = try? Data(contentsOf: recordURL),
                  let record = try? JSONDecoder().decode(JobRecord.self, from: data),
                  hasValidExpiry(record),
                  record.expiresAt > now() else {
                try? fileManager.removeItem(at: directory)
                continue
            }
        }
    }

    private func hasValidExpiry(_ record: JobRecord) -> Bool {
        guard record.createdAt.timeIntervalSinceReferenceDate.isFinite else { return false }
        let baseExpiry = record.createdAt.addingTimeInterval(Self.jobLifetime)
        let expectedExpiry: Date
        if let sessionCreatedAt = record.corpusSessionCreatedAt {
            guard sessionCreatedAt.timeIntervalSinceReferenceDate.isFinite,
                  sessionCreatedAt <= now().addingTimeInterval(5 * 60),
                  record.corpusSessionID != nil else {
                return false
            }
            expectedExpiry = max(
                baseExpiry,
                sessionCreatedAt.addingTimeInterval(Self.jobLifetime)
            )
        } else {
            expectedExpiry = baseExpiry
        }
        return record.expiresAt == expectedExpiry
    }

    private func refreshActiveJobID() {
        activeJobID = records.values
            .filter { !$0.state.isTerminal && $0.expiresAt > now() }
            .sorted { $0.createdAt < $1.createdAt }
            .first?.request.jobID
    }

    private func jobDirectory(jobID: UUID) -> URL? {
        rootURL?.appendingPathComponent(jobID.uuidString, isDirectory: true)
    }

    private static func composeControlResponse(
        _ response: ExportResponse,
        rawResultFile: ConnectedTransferPreparedFile,
        progress: () throws -> Void
    ) async throws -> ConnectedTransferPreparedFile {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let small = try encoder.encode(response)
        guard var object = try JSONSerialization.jsonObject(with: small) as? [String: Any] else {
            throw CocoaError(.coderInvalidValue)
        }
        object.removeValue(forKey: "raw_result")
        let outputURL = try ConnectedTransferFile.makeRestrictedTemporaryFile(prefix: "raw-control-response")
        do {
            let output = try FileHandle(forWritingTo: outputURL)
            defer { try? output.close() }
            try output.write(contentsOf: Data("{".utf8))
            for (index, key) in object.keys.sorted().enumerated() {
                if index > 0 { try output.write(contentsOf: Data(",".utf8)) }
                try output.write(contentsOf: JSONSerialization.data(withJSONObject: key, options: [.fragmentsAllowed]))
                try output.write(contentsOf: Data(":".utf8))
                try output.write(contentsOf: JSONSerialization.data(
                    withJSONObject: object[key] as Any,
                    options: [.fragmentsAllowed, .sortedKeys, .withoutEscapingSlashes]
                ))
            }
            if !object.isEmpty { try output.write(contentsOf: Data(",".utf8)) }
            try output.write(contentsOf: Data("\"raw_result\":".utf8))
            let inputDescriptor = Darwin.open(
                rawResultFile.url.path,
                O_RDONLY | O_NOFOLLOW | O_CLOEXEC
            )
            guard inputDescriptor >= 0 else { throw CocoaError(.fileReadNoSuchFile) }
            let input = FileHandle(fileDescriptor: inputDescriptor, closeOnDealloc: true)
            defer { try? input.close() }
            var metadata = stat()
            guard Darwin.fstat(inputDescriptor, &metadata) == 0,
                  metadata.st_mode & S_IFMT == S_IFREG,
                  metadata.st_nlink == 1,
                  metadata.st_mode & 0o077 == 0,
                  metadata.st_size == rawResultFile.totalBytes else {
                throw CocoaError(.fileReadCorruptFile)
            }
            var hasher = SHA256()
            var totalBytes: Int64 = 0
            while let data = try input.read(upToCount: 1_048_576), !data.isEmpty {
                try progress()
                try Task.checkCancellation()
                let sum = totalBytes.addingReportingOverflow(Int64(data.count))
                guard !sum.overflow, sum.partialValue <= rawResultFile.totalBytes else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                totalBytes = sum.partialValue
                hasher.update(data: data)
                try output.write(contentsOf: data)
                await Task.yield()
            }
            var finalMetadata = stat()
            let inputSHA256 = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            guard totalBytes == rawResultFile.totalBytes,
                  inputSHA256 == rawResultFile.sha256,
                  Darwin.fstat(inputDescriptor, &finalMetadata) == 0,
                  finalMetadata.st_dev == metadata.st_dev,
                  finalMetadata.st_ino == metadata.st_ino,
                  finalMetadata.st_nlink == 1,
                  finalMetadata.st_mode == metadata.st_mode,
                  finalMetadata.st_size == metadata.st_size else {
                throw CocoaError(.fileReadCorruptFile)
            }
            try output.write(contentsOf: Data("}".utf8))
            try output.synchronize()
            try output.close()
            return try ConnectedTransferFile.inspect(outputURL)
        } catch {
            try? FileManager.default.removeItem(at: outputURL)
            throw error
        }
    }

    private func expectedDateIdentifiers(for record: JobRecord) -> [String] {
        if record.request.dateSelection == .allAvailable {
            return record.resolvedDateIdentifiers ?? []
        }
        if let identifiers = record.request.requestedDateIdentifiers {
            return identifiers
        }
        // Durable legacy requests without frozen owner-date identifiers are not
        // reinterpreted in the receiver's process timezone.
        return []
    }

    private func completionMessage(for payload: MacExportResultPayload) -> String {
        let suffix = payload.externalRecordFileCount > 0
            ? " including \(payload.externalRecordFileCount) provider sidecar(s)" : ""
        let generatedFiles = payload.generatedFileCountDescription
            ?? "generated-file count unavailable"
        switch payload.status {
        case .success:
            if payload.dailyNoteUpdateCount > 0,
               payload.hasAuthoritativeFileCount,
               payload.totalFilesWritten == 0 {
                return "Updated \(payload.dailyNoteUpdateCount) daily note(s); wrote no additional export files."
            }
            return "Exported \(payload.successCount) day(s); \(generatedFiles)\(suffix)."
        case .partialSuccess:
            if payload.dailyNoteSkipCount > 0,
               payload.hasAuthoritativeFileCount,
               payload.totalFilesWritten == 0 {
                return "Updated \(payload.dailyNoteUpdateCount) and skipped \(payload.dailyNoteSkipCount) daily note(s); wrote no additional export files."
            }
            if payload.dailyNoteUpdateCount > 0,
               payload.hasAuthoritativeFileCount,
               payload.totalFilesWritten == 0 {
                return "Updated \(payload.dailyNoteUpdateCount)/\(payload.totalCount) daily note(s); wrote no additional export files."
            }
            return "Exported \(payload.successCount)/\(payload.totalCount) day(s); \(generatedFiles)\(suffix)."
        case .failure:
            return payload.failedDateDetails.first?.detailedMessage ?? "Export failed."
        case .cancelled:
            return "Export cancelled."
        }
    }

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .current
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()
}
#endif
