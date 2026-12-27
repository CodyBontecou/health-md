import Foundation
import Combine

/// Privacy-safe request and transfer metadata for an export history entry.
/// Health values and generated file contents are deliberately never persisted here.
struct ExportHistoryOperationDetails: Codable, Equatable {
    enum Kind: String, Codable {
        case generatedFiles = "generated_files"
        case rawExport = "raw_export"
        case canonicalExtraction = "canonical_extraction"
        /// Agent Data gateway upload run: bounded, health-free per-run
        /// accounting over uploaded artifacts (no filenames, no contents).
        case agentDataGatewayUpload = "agent_data_gateway_upload"
    }

    let kind: Kind
    let requestID: UUID
    let dateSelection: String
    let settingsPolicy: String
    let profile: String?
    let detailLevel: String?
    let metricIDs: [String]
    let categoryIDs: [String]
    let sourceIDs: [String]
    let objectPaths: [String]
    let fieldPointers: [String]
    let partitionCount: Int
    let transferredBytes: Int64
    let sampleCount: Int?
    let recordCount: Int?
    let warningDayCount: Int
    let failedDayCount: Int
    let integrityWarningCount: Int
    let partialFailureCount: Int

    init(
        kind: Kind,
        requestID: UUID,
        dateSelection: String,
        settingsPolicy: String,
        profile: String? = nil,
        detailLevel: String? = nil,
        metricIDs: [String] = [],
        categoryIDs: [String] = [],
        sourceIDs: [String] = [],
        objectPaths: [String] = [],
        fieldPointers: [String] = [],
        partitionCount: Int = 0,
        transferredBytes: Int64 = 0,
        sampleCount: Int? = nil,
        recordCount: Int? = nil,
        warningDayCount: Int = 0,
        failedDayCount: Int = 0,
        integrityWarningCount: Int = 0,
        partialFailureCount: Int = 0
    ) {
        self.kind = kind
        self.requestID = requestID
        self.dateSelection = dateSelection
        self.settingsPolicy = settingsPolicy
        self.profile = profile
        self.detailLevel = detailLevel
        self.metricIDs = Self.boundedValues(metricIDs, maximumCount: 512, maximumUTF8Bytes: 128)
        self.categoryIDs = Self.boundedValues(categoryIDs, maximumCount: 64, maximumUTF8Bytes: 128)
        self.sourceIDs = Self.boundedValues(sourceIDs, maximumCount: 32, maximumUTF8Bytes: 128)
        self.objectPaths = Self.boundedValues(objectPaths, maximumCount: 128, maximumUTF8Bytes: 1_024)
        self.fieldPointers = Self.boundedValues(fieldPointers, maximumCount: 256, maximumUTF8Bytes: 1_024)
        self.partitionCount = max(partitionCount, 0)
        self.transferredBytes = max(transferredBytes, 0)
        self.sampleCount = sampleCount.map { max($0, 0) }
        self.recordCount = recordCount.map { max($0, 0) }
        self.warningDayCount = max(warningDayCount, 0)
        self.failedDayCount = max(failedDayCount, 0)
        self.integrityWarningCount = max(integrityWarningCount, 0)
        self.partialFailureCount = max(partialFailureCount, 0)
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            kind: try container.decode(Kind.self, forKey: .kind),
            requestID: try container.decode(UUID.self, forKey: .requestID),
            dateSelection: try container.decode(String.self, forKey: .dateSelection),
            settingsPolicy: try container.decode(String.self, forKey: .settingsPolicy),
            profile: try container.decodeIfPresent(String.self, forKey: .profile),
            detailLevel: try container.decodeIfPresent(String.self, forKey: .detailLevel),
            metricIDs: try container.decodeIfPresent([String].self, forKey: .metricIDs) ?? [],
            categoryIDs: try container.decodeIfPresent([String].self, forKey: .categoryIDs) ?? [],
            sourceIDs: try container.decodeIfPresent([String].self, forKey: .sourceIDs) ?? [],
            objectPaths: try container.decodeIfPresent([String].self, forKey: .objectPaths) ?? [],
            fieldPointers: try container.decodeIfPresent([String].self, forKey: .fieldPointers) ?? [],
            partitionCount: try container.decodeIfPresent(Int.self, forKey: .partitionCount) ?? 0,
            transferredBytes: try container.decodeIfPresent(Int64.self, forKey: .transferredBytes) ?? 0,
            sampleCount: try container.decodeIfPresent(Int.self, forKey: .sampleCount),
            recordCount: try container.decodeIfPresent(Int.self, forKey: .recordCount),
            warningDayCount: try container.decodeIfPresent(Int.self, forKey: .warningDayCount) ?? 0,
            failedDayCount: try container.decodeIfPresent(Int.self, forKey: .failedDayCount) ?? 0,
            integrityWarningCount: try container.decodeIfPresent(Int.self, forKey: .integrityWarningCount) ?? 0,
            partialFailureCount: try container.decodeIfPresent(Int.self, forKey: .partialFailureCount) ?? 0
        )
    }

    var hasWarnings: Bool {
        warningDayCount > 0 || failedDayCount > 0 ||
            integrityWarningCount > 0 || partialFailureCount > 0
    }

    private static func boundedValues(
        _ values: [String],
        maximumCount: Int,
        maximumUTF8Bytes: Int
    ) -> [String] {
        var seen: Set<String> = []
        var result: [String] = []
        for value in values where !value.isEmpty && value.utf8.count <= maximumUTF8Bytes {
            guard seen.insert(value).inserted else { continue }
            result.append(value)
            if result.count == maximumCount { break }
        }
        return result.sorted()
    }
}

/// Bounded, health-free accounting for one export attempt. Counts describe data days and
/// destination side effects only; filenames and exported health values are never persisted.
nonisolated struct ExportHistoryOutputBreakdown: Codable, Equatable, Sendable {
    nonisolated static let maximumPersistedCount = 10_000_000

    let requestedDataDayCount: Int
    let successfulDataDayCount: Int
    let looseAggregateFileCount: Int
    let individualEntryFileCount: Int
    let dataDictionaryFileCount: Int
    let zipArchiveFileCount: Int
    let rollupFileCount: Int
    let providerSidecarFileCount: Int
    let dailyNoteUpdateCount: Int
    let dailyNoteSkipCount: Int
    /// Confirmed files whose category was unavailable from the producer.
    let unclassifiedFileCount: Int
    /// True only when every physical generated-file category was measured.
    /// Deliberately independent from `wasTruncated`: an exhausted budget never
    /// silently flips category-completeness.
    let isFileCategoryBreakdownComplete: Bool
    /// True when the shared file-category budget reduced any persisted count, so
    /// readers can distinguish exact totals from budget-limited ones. Entries
    /// persisted before this flag existed derive truncation during migration.
    let wasTruncated: Bool

    private enum CodingKeys: String, CodingKey {
        case requestedDataDayCount
        case successfulDataDayCount
        case looseAggregateFileCount
        case individualEntryFileCount
        case dataDictionaryFileCount
        case zipArchiveFileCount
        case rollupFileCount
        case providerSidecarFileCount
        case dailyNoteUpdateCount
        case dailyNoteSkipCount
        case unclassifiedFileCount
        /// Legacy readers know only this key, so encoding makes it conservative
        /// whenever persisted counts were truncated.
        case isFileCategoryBreakdownComplete
        /// Preserves category completeness independently for current readers.
        case isFileCategoryBreakdownCompleteV2
        case wasTruncated
    }

    init(
        requestedDataDayCount: Int,
        successfulDataDayCount: Int,
        looseAggregateFileCount: Int = 0,
        individualEntryFileCount: Int = 0,
        dataDictionaryFileCount: Int = 0,
        zipArchiveFileCount: Int = 0,
        rollupFileCount: Int = 0,
        providerSidecarFileCount: Int = 0,
        dailyNoteUpdateCount: Int = 0,
        dailyNoteSkipCount: Int = 0,
        unclassifiedFileCount: Int = 0,
        isFileCategoryBreakdownComplete: Bool = true,
        /// Truncation flag for a value that was already persisted with this shape.
        /// Leave nil to derive the flag from the shared-budget allocation below;
        /// decoding passes the stored flag so a budget-limited history entry keeps
        /// advertising that its counts were reduced.
        persistedWasTruncated: Bool? = nil
    ) {
        self.requestedDataDayCount = Self.boundedCount(requestedDataDayCount)
        self.successfulDataDayCount = min(
            Self.boundedCount(successfulDataDayCount),
            self.requestedDataDayCount
        )
        self.dailyNoteUpdateCount = Self.boundedCount(dailyNoteUpdateCount)
        self.dailyNoteSkipCount = Self.boundedCount(dailyNoteSkipCount)

        // One shared budget funds every generated-file category so the persisted
        // *sum* stays bounded; categories are funded in declaration order until
        // the budget runs out. Data-day and daily-note counts keep their per-field
        // bounds and are not part of this budget. Any reduction — per-field
        // clamping or an exhausted budget — marks the breakdown truncated.
        let hadUnclassifiedFiles = unclassifiedFileCount > 0
        var remainingFileCategoryBudget = Self.maximumPersistedCount
        var reducedAnyAllocation = false
        func allocate(_ rawCount: Int) -> Int {
            let allocated = min(Self.boundedCount(rawCount), remainingFileCategoryBudget)
            remainingFileCategoryBudget -= allocated
            if allocated != rawCount { reducedAnyAllocation = true }
            return allocated
        }
        self.looseAggregateFileCount = allocate(looseAggregateFileCount)
        self.individualEntryFileCount = allocate(individualEntryFileCount)
        self.dataDictionaryFileCount = allocate(dataDictionaryFileCount)
        self.zipArchiveFileCount = allocate(zipArchiveFileCount)
        self.rollupFileCount = allocate(rollupFileCount)
        self.providerSidecarFileCount = allocate(providerSidecarFileCount)
        self.unclassifiedFileCount = allocate(unclassifiedFileCount)
        self.wasTruncated = (persistedWasTruncated ?? false) || reducedAnyAllocation
        // Completeness describes whether every category was measured, independently
        // of whether the persistence budget retained every count. Consult the raw
        // unclassified fact because that last-priority allocation may receive zero.
        self.isFileCategoryBreakdownComplete = isFileCategoryBreakdownComplete
            && !hadUnclassifiedFiles
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(requestedDataDayCount, forKey: .requestedDataDayCount)
        try container.encode(successfulDataDayCount, forKey: .successfulDataDayCount)
        try container.encode(looseAggregateFileCount, forKey: .looseAggregateFileCount)
        try container.encode(individualEntryFileCount, forKey: .individualEntryFileCount)
        try container.encode(dataDictionaryFileCount, forKey: .dataDictionaryFileCount)
        try container.encode(zipArchiveFileCount, forKey: .zipArchiveFileCount)
        try container.encode(rollupFileCount, forKey: .rollupFileCount)
        try container.encode(providerSidecarFileCount, forKey: .providerSidecarFileCount)
        try container.encode(dailyNoteUpdateCount, forKey: .dailyNoteUpdateCount)
        try container.encode(dailyNoteSkipCount, forKey: .dailyNoteSkipCount)
        try container.encode(unclassifiedFileCount, forKey: .unclassifiedFileCount)
        // Older readers infer exact-count authority from the original completeness
        // key and do not understand wasTruncated, so never advertise a truncated
        // breakdown as complete to them.
        try container.encode(
            isFileCategoryBreakdownComplete && !wasTruncated,
            forKey: .isFileCategoryBreakdownComplete
        )
        try container.encode(
            isFileCategoryBreakdownComplete,
            forKey: .isFileCategoryBreakdownCompleteV2
        )
        try container.encode(wasTruncated, forKey: .wasTruncated)
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let requested = try container.decode(Int.self, forKey: .requestedDataDayCount)
        let successful = try container.decode(Int.self, forKey: .successfulDataDayCount)
        let loose = try container.decode(Int.self, forKey: .looseAggregateFileCount)
        let individual = try container.decode(Int.self, forKey: .individualEntryFileCount)
        let dictionary = try container.decode(Int.self, forKey: .dataDictionaryFileCount)
        let archive = try container.decode(Int.self, forKey: .zipArchiveFileCount)
        let rollup = try container.decode(Int.self, forKey: .rollupFileCount)
        let sidecar = try container.decode(Int.self, forKey: .providerSidecarFileCount)
        let noteUpdates = try container.decode(Int.self, forKey: .dailyNoteUpdateCount)
        let noteSkips = try container.decode(Int.self, forKey: .dailyNoteSkipCount)
        let unclassified = try container.decode(Int.self, forKey: .unclassifiedFileCount)
        let counts = [
            requested, successful, loose, individual, dictionary, archive, rollup,
            sidecar, noteUpdates, noteSkips, unclassified
        ]
        guard counts.allSatisfy({ (0...Self.maximumPersistedCount).contains($0) }),
              successful <= requested else {
            throw DecodingError.dataCorrupted(
                .init(
                    codingPath: decoder.codingPath,
                    debugDescription: "Export output counts are outside the supported bounds."
                )
            )
        }
        self.init(
            requestedDataDayCount: requested,
            successfulDataDayCount: successful,
            looseAggregateFileCount: loose,
            individualEntryFileCount: individual,
            dataDictionaryFileCount: dictionary,
            zipArchiveFileCount: archive,
            rollupFileCount: rollup,
            providerSidecarFileCount: sidecar,
            dailyNoteUpdateCount: noteUpdates,
            dailyNoteSkipCount: noteSkips,
            unclassifiedFileCount: unclassified,
            isFileCategoryBreakdownComplete: try container.decodeIfPresent(
                Bool.self,
                forKey: .isFileCategoryBreakdownCompleteV2
            ) ?? container.decode(
                Bool.self,
                forKey: .isFileCategoryBreakdownComplete
            ),
            // Legacy per-field-valid entries may predate the aggregate budget. The
            // initializer migrates them through the allocator and records any loss,
            // even if an explicitly persisted false flag is present.
            persistedWasTruncated: try container.decodeIfPresent(
                Bool.self,
                forKey: .wasTruncated
            )
        )
    }

    var categorizedFileCount: Int {
        [
            looseAggregateFileCount,
            individualEntryFileCount,
            dataDictionaryFileCount,
            zipArchiveFileCount,
            rollupFileCount,
            providerSidecarFileCount
        ].reduce(0, Self.saturatingAdd)
    }

    var generatedFileCount: Int {
        Self.saturatingAdd(categorizedFileCount, unclassifiedFileCount)
    }

    nonisolated static func boundedCount(_ value: Int) -> Int {
        min(max(value, 0), maximumPersistedCount)
    }

    nonisolated private static func saturatingAdd(_ lhs: Int, _ rhs: Int) -> Int {
        let result = lhs.addingReportingOverflow(rhs)
        return result.overflow ? maximumPersistedCount : min(result.partialValue, maximumPersistedCount)
    }
}

/// Represents a single export attempt (successful or failed)
struct ExportHistoryEntry: Codable, Identifiable {
    let id: UUID
    let timestamp: Date
    let source: ExportSource
    let success: Bool
    let dateRangeStart: Date
    let dateRangeEnd: Date
    let successCount: Int
    let totalCount: Int
    let failureReason: ExportFailureReason?
    let failedDateDetails: [FailedDateDetail]
    let targetLabel: String?
    /// Export profile display name captured when the run executed under a
    /// profile (phase 3). Nil for profile-free historical runs.
    let profileName: String?
    let exportTarget: ExportTargetSelection?
    /// Exact generated-file total when authoritative. Nil means no exact total was available.
    let fileCount: Int?
    let outputBreakdown: ExportHistoryOutputBreakdown?
    let dailyNoteUpdateCount: Int
    let dailyNoteSkipCount: Int
    let partialFailures: [ExportPartialFailure]
    /// Health-free renderer provenance for diagnostics and rollback analysis.
    let appleExportEnginePin: AppleExportEnginePin?
    /// Bounded CLI request/transfer facts. Never contains exported health values.
    let operationDetails: ExportHistoryOperationDetails?

    enum CodingKeys: String, CodingKey {
        case id, timestamp, source, success, dateRangeStart, dateRangeEnd
        case successCount, totalCount, failureReason, failedDateDetails
        case targetLabel, exportTarget, fileCount, outputBreakdown, profileName
        case dailyNoteUpdateCount, dailyNoteSkipCount, partialFailures
        case appleExportEnginePin, operationDetails
    }

    init(
        id: UUID = UUID(),
        timestamp: Date = Date(),
        source: ExportSource,
        success: Bool,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        successCount: Int,
        totalCount: Int,
        failureReason: ExportFailureReason? = nil,
        failedDateDetails: [FailedDateDetail] = [],
        targetLabel: String? = nil,
        exportTarget: ExportTargetSelection? = nil,
        fileCount: Int? = nil,
        outputBreakdown: ExportHistoryOutputBreakdown? = nil,
        dailyNoteUpdateCount: Int = 0,
        dailyNoteSkipCount: Int = 0,
        partialFailures: [ExportPartialFailure] = [],
        appleExportEnginePin: AppleExportEnginePin? = nil,
        operationDetails: ExportHistoryOperationDetails? = nil,
        profileName: String? = nil
    ) {
        self.id = id
        self.timestamp = timestamp
        self.source = source
        self.success = success
        self.dateRangeStart = dateRangeStart
        self.dateRangeEnd = dateRangeEnd
        self.successCount = successCount
        self.totalCount = totalCount
        self.failureReason = failureReason
        self.failedDateDetails = failedDateDetails
        self.targetLabel = targetLabel
        self.profileName = profileName
        self.exportTarget = exportTarget
        self.fileCount = outputBreakdown?.wasTruncated == true
            ? nil
            : fileCount.map(ExportHistoryOutputBreakdown.boundedCount)
        self.outputBreakdown = outputBreakdown
        self.dailyNoteUpdateCount = dailyNoteUpdateCount
        self.dailyNoteSkipCount = dailyNoteSkipCount
        self.partialFailures = partialFailures
        self.appleExportEnginePin = appleExportEnginePin
        self.operationDetails = operationDetails
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        timestamp = try container.decode(Date.self, forKey: .timestamp)
        source = try container.decode(ExportSource.self, forKey: .source)
        success = try container.decode(Bool.self, forKey: .success)
        dateRangeStart = try container.decode(Date.self, forKey: .dateRangeStart)
        dateRangeEnd = try container.decode(Date.self, forKey: .dateRangeEnd)
        successCount = try container.decode(Int.self, forKey: .successCount)
        totalCount = try container.decode(Int.self, forKey: .totalCount)
        failureReason = try container.decodeIfPresent(ExportFailureReason.self, forKey: .failureReason)
        failedDateDetails = try container.decodeIfPresent([FailedDateDetail].self, forKey: .failedDateDetails) ?? []
        targetLabel = try container.decodeIfPresent(String.self, forKey: .targetLabel)
        profileName = try container.decodeIfPresent(String.self, forKey: .profileName)
        exportTarget = try container.decodeIfPresent(ExportTargetSelection.self, forKey: .exportTarget)
        let decodedFileCount = try container.decodeIfPresent(Int.self, forKey: .fileCount)
        let decodedOutputBreakdown = try container.decodeIfPresent(
            ExportHistoryOutputBreakdown.self,
            forKey: .outputBreakdown
        )
        fileCount = decodedOutputBreakdown?.wasTruncated == true
            ? nil
            : decodedFileCount.map(ExportHistoryOutputBreakdown.boundedCount)
        outputBreakdown = decodedOutputBreakdown
        dailyNoteUpdateCount = try container.decodeIfPresent(Int.self, forKey: .dailyNoteUpdateCount) ?? 0
        dailyNoteSkipCount = try container.decodeIfPresent(Int.self, forKey: .dailyNoteSkipCount) ?? 0
        partialFailures = try container.decodeIfPresent([ExportPartialFailure].self, forKey: .partialFailures) ?? []
        appleExportEnginePin = try container.decodeIfPresent(
            AppleExportEnginePin.self,
            forKey: .appleExportEnginePin
        )
        operationDetails = try container.decodeIfPresent(
            ExportHistoryOperationDetails.self,
            forKey: .operationDetails
        )
    }

    enum PresentationStatus: Equatable {
        case success
        case partialSuccess
        case failed
    }

    /// Returns true if all requested data days completed without retained warnings.
    var isFullSuccess: Bool {
        success && successCount == totalCount && totalCount > 0
            && failureReason == nil && failedDateDetails.isEmpty
            && !partialFailures.contains(where: \.degradesSuccess)
            && operationDetails?.hasWarnings != true
    }

    /// Confirmed output remains a partial success even when the operation's terminal flag is
    /// failure. This matters when a later write fails or cancellation arrives after a prior file,
    /// daily note, or data day was already committed.
    var isPartialSuccess: Bool {
        guard !isFullSuccess else { return false }
        let hasConfirmedOutput = successCount > 0
            || dailyNoteUpdateCount > 0
            || (fileCount ?? 0) > 0
        let hasTerminalSkip = success && dailyNoteSkipCount > 0
        return hasConfirmedOutput || hasTerminalSkip
    }

    var presentationStatus: PresentationStatus {
        if isFullSuccess { return .success }
        if isPartialSuccess { return .partialSuccess }
        return .failed
    }

    var localizedStatusDescription: String {
        switch presentationStatus {
        case .success: return String(localized: "Success")
        case .partialSuccess: return String(localized: "Partial success")
        case .failed: return String(localized: "Failed")
        }
    }

    var localizedShortStatusDescription: String {
        switch presentationStatus {
        case .success: return String(localized: "Success")
        case .partialSuccess: return String(localized: "Partial")
        case .failed: return String(localized: "Failed")
        }
    }

    var statusSystemImage: String {
        switch presentationStatus {
        case .success: return "checkmark.circle.fill"
        case .partialSuccess: return "exclamationmark.circle.fill"
        case .failed: return "xmark.circle.fill"
        }
    }

    var partialFailureSummary: String? {
        guard let first = partialFailures.first else { return nil }
        if partialFailures.count == 1 {
            return "Warning: \(first.summary)"
        }
        return "Warning: \(partialFailures.count) metric fetches failed, including \(first.summary)"
    }

    var localizedPartialFailureSummary: String? {
        guard let first = partialFailures.first else { return nil }
        if partialFailures.count == 1 {
            return String(localized: "Warning: \(first.localizedSummary)")
        }
        return String(localized: "Warning: \(partialFailures.count) metric fetches failed, including \(first.localizedSummary)")
    }

    /// Resolves the most useful reason available, including older history entries
    /// that only persisted a reason on their per-date failure details.
    var failureReasonForDisplay: ExportFailureReason? {
        guard !isFullSuccess else { return nil }
        if let failureReason { return failureReason }
        if let failedDateReason = failedDateDetails.first?.reason { return failedDateReason }
        return success ? nil : .unknown
    }

    var failureRecoverySuggestion: String? {
        failureReasonForDisplay?.recoverySuggestion
    }

    /// Keeps the history list useful at a glance. Generic and write failures use
    /// the captured error when one exists; known failures lead with the fix.
    var failureListMessage: String? {
        guard let reason = failureReasonForDisplay else { return nil }
        if reason == .unknown || reason == .fileWriteError,
           let diagnostic = failureDiagnosticDetails.first {
            return diagnostic
        }
        return reason.recoverySuggestion
    }

    /// Unique underlying messages retained by the export pipeline. These are kept
    /// separate from the plain-language reason so the UI can show them without
    /// making the primary explanation feel like a generic system error.
    var failureDiagnosticDetails: [String] {
        guard !isFullSuccess else { return [] }

        var seen: Set<String> = []
        return failedDateDetails.compactMap { detail in
            guard let rawDetails = detail.errorDetails else { return nil }
            let details = rawDetails.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !details.isEmpty, seen.insert(details).inserted else { return nil }
            return details
        }
    }

    private var isDailyNoteOnlyResult: Bool {
        (dailyNoteUpdateCount > 0 || dailyNoteSkipCount > 0) && fileCount == 0
    }

    /// Raw CLI responses transfer daily data rather than generated files. The
    /// target-label fallback repairs entries written by older app versions.
    var isCLIRawDelivery: Bool {
        if let kind = operationDetails?.kind {
            return kind == .rawExport || kind == .canonicalExtraction
        }
        guard source == .macAgent, fileCount == 0, let targetLabel else { return false }
        return targetLabel == "CLI raw response" || targetLabel == "Direct CLI raw response"
    }

    var sourceLabelForDisplay: String {
        operationDetails != nil || isCLIRawDelivery
            ? String(localized: "Health.md CLI")
            : source.rawValue
    }

    var sourceIconForDisplay: String {
        operationDetails != nil || isCLIRawDelivery ? "terminal.fill" : source.icon
    }

    /// Drive entries written before `exportTarget` was persisted used this exact privacy-safe
    /// target label. Recovery surfaces use both signals so generic Retry can never route Drive
    /// history into the local vault.
    var isGoogleDriveDelivery: Bool {
        exportTarget == .googleDrive || (exportTarget == nil && targetLabel == "Google Drive")
    }

    /// API Endpoint exports POST daily records directly and intentionally do not
    /// create local files. The hostname fallback recognizes entries persisted by
    /// older app versions before `exportTarget` was stored in history.
    var isAPIEndpointDelivery: Bool {
        if exportTarget == .apiEndpoint { return true }
        guard exportTarget == nil,
              successCount > 0,
              fileCount == 0,
              !isDailyNoteOnlyResult,
              let targetLabel else { return false }
        return targetLabel == "localhost" || targetLabel.contains(".")
    }

    var resultCountLabel: String {
        if isDailyNoteOnlyResult {
            return String(localized: "Daily Notes Updated")
        }
        if isCLIRawDelivery {
            return String(localized: "Days Sent")
        }
        if isAPIEndpointDelivery {
            return String(localized: "Days Uploaded")
        }
        return fileCount == nil
            ? String(localized: "Data Days Exported")
            : String(localized: "Generated Files")
    }

    var dataDayCountDescription: String {
        String(localized: "\(successCount) of \(totalCount) data day(s)")
    }

    var generatedFileCountCompactDescription: String {
        guard let fileCount else { return dataDayCountDescription }
        return String(localized: "\(fileCount) generated file(s)")
    }

    var resultCountDescription: String {
        if isDailyNoteOnlyResult {
            return String(localized: "\(dailyNoteUpdateCount) daily note(s) (\(successCount)/\(totalCount) days)")
        }
        if isCLIRawDelivery || isAPIEndpointDelivery {
            return String(localized: "\(successCount) of \(totalCount)")
        }
        guard let fileCount else { return dataDayCountDescription }
        return String(localized: "\(fileCount) generated file(s) · \(successCount) of \(totalCount) data day(s)")
    }

    var resultCountAccessibilityDescription: String {
        if isDailyNoteOnlyResult {
            return String(localized: "\(dailyNoteUpdateCount) daily note(s) updated across \(successCount) of \(totalCount) days")
        }
        if isCLIRawDelivery {
            return String(localized: "\(successCount) of \(totalCount) days sent to the CLI")
        }
        if isAPIEndpointDelivery {
            return String(localized: "\(successCount) of \(totalCount) days uploaded")
        }
        guard let fileCount else { return dataDayCountDescription }
        return String(localized: "\(fileCount) generated file(s), \(successCount) of \(totalCount) data day(s)")
    }

    /// Summary description for display. Generated files and source data days are deliberately
    /// named separately; one data day can produce several configured output artifacts.
    var summaryDescription: String {
        if isDailyNoteOnlyResult {
            if dailyNoteSkipCount == 0 {
                return String(localized: "Updated \(dailyNoteUpdateCount) daily note(s)", comment: "Daily note only export success summary")
            }
            if dailyNoteUpdateCount == 0 {
                return String(localized: "Skipped \(dailyNoteSkipCount) missing daily note(s)", comment: "Daily note only terminal skip summary")
            }
            return String(localized: "Updated \(dailyNoteUpdateCount) and skipped \(dailyNoteSkipCount) daily note(s)", comment: "Daily note only mixed outcome summary")
        } else if isCLIRawDelivery && isFullSuccess {
            return String(localized: "Sent \(successCount) day(s) to CLI", comment: "CLI raw export success summary")
        } else if isCLIRawDelivery && isPartialSuccess {
            return String(localized: "Partial: sent \(successCount)/\(totalCount) days to CLI", comment: "Partial CLI raw export summary")
        } else if isAPIEndpointDelivery && isFullSuccess {
            return String(localized: "Uploaded \(successCount) day(s) to API", comment: "API export success summary")
        } else if isAPIEndpointDelivery && isPartialSuccess {
            if !partialFailures.isEmpty {
                return String(localized: "Partial: uploaded \(successCount)/\(totalCount) days with \(partialFailures.count) metric warning(s)", comment: "Partial API export metric warning summary")
            }
            return String(localized: "Partial: uploaded \(successCount)/\(totalCount) days", comment: "Partial API export summary")
        } else if isFullSuccess {
            guard let fileCount else {
                return String(localized: "Exported \(successCount) of \(totalCount) data day(s)", comment: "Legacy export success summary when generated file count is unavailable")
            }
            return String(localized: "Exported \(fileCount) generated file(s) from \(successCount) data day(s)", comment: "Export success summary distinguishing physical files from source data days")
        } else if isPartialSuccess {
            if let fileCount {
                if !partialFailures.isEmpty {
                    return String(localized: "Partial: \(fileCount) generated file(s) from \(successCount) of \(totalCount) data day(s), with \(partialFailures.count) metric warning(s)", comment: "Partial export summary distinguishing files, source days, and metric warnings")
                }
                return String(localized: "Partial: \(fileCount) generated file(s) from \(successCount) of \(totalCount) data day(s)", comment: "Partial export summary distinguishing physical files from source data days")
            }
            if !partialFailures.isEmpty {
                return String(localized: "Partial: exported \(successCount) of \(totalCount) data day(s), with \(partialFailures.count) metric warning(s)", comment: "Legacy partial export summary with metric warnings")
            }
            return String(localized: "Partial: exported \(successCount) of \(totalCount) data day(s)", comment: "Legacy partial export summary when generated file count is unavailable")
        } else {
            let reason = failureReasonForDisplay ?? .unknown
            return String(localized: "Export failed: \(reason.shortDescription)", comment: "Export failure summary with explicit reason")
        }
    }
}

/// The source of the export (manual, scheduled, Shortcut, or Mac-agent)
enum ExportSource: String, Codable {
    case manual = "Manual"
    case scheduled = "Scheduled"
    case shortcut = "Shortcut"
    case macAgent = "iPhone → Mac"

    var localizedDisplayName: String {
        switch self {
        case .manual: return String(localized: "Manual")
        case .scheduled: return String(localized: "Scheduled")
        case .shortcut: return String(localized: "Shortcut")
        case .macAgent: return String(localized: "iPhone → Mac")
        }
    }

    var icon: String {
        switch self {
        case .manual: return "hand.tap.fill"
        case .scheduled: return "clock.fill"
        case .shortcut: return "wand.and.stars"
        case .macAgent: return "iphone"
        }
    }
}

/// Reasons why an export attempt failed
enum ExportFailureReason: String, Codable {
    case noVaultSelected = "no_vault"
    case accessDenied = "access_denied"
    case noHealthData = "no_health_data"
    case healthKitError = "healthkit_error"
    case deviceLocked = "device_locked"
    case fileWriteError = "file_write_error"
    case backgroundTaskExpired = "task_expired"
    case apiEndpointNotConfigured = "api_endpoint_not_configured"
    case apiUploadFailed = "api_upload_failed"
    /// myself.md answered 401: the upload credential is gone (signed out,
    /// disconnected on myself.md, or 30 days unused).
    case myselfMdSignedOut = "myselfmd_signed_out"
    /// myself.md answered 403: storage is full or the myself.md plan ended.
    case myselfMdStorageFull = "myselfmd_storage_full"
    /// myself.md answered 403 `consent_required`: a child's parent or guardian
    /// hasn't approved myself.md yet.
    case myselfMdConsentRequired = "myselfmd_consent_required"
    /// myself.md answered 403 `history_limit`: the day is older than the
    /// history the myself.md plan keeps. Not retried.
    case myselfMdHistoryLimit = "myselfmd_history_limit"
    case unknown = "unknown"

    /// History may have been written by a newer app version whose failure
    /// reasons this build does not know. Map unrecognized raw values to
    /// `.unknown` instead of failing to decode the entire history.
    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ExportFailureReason(rawValue: raw) ?? .unknown
    }

    var shortDescription: String {
        switch self {
        case .noVaultSelected:
            return String(localized: "No vault selected", comment: "Short error: no vault folder selected")
        case .accessDenied:
            return String(localized: "Vault access denied", comment: "Short error: vault folder access denied")
        case .noHealthData:
            return String(localized: "No health data", comment: "Short error: no health data available")
        case .healthKitError:
            return String(localized: "HealthKit error", comment: "Short error: HealthKit error")
        case .deviceLocked:
            return String(localized: "Device locked", comment: "Short error: device is locked")
        case .fileWriteError:
            return String(localized: "File write failed", comment: "Short error: file write failed")
        case .backgroundTaskExpired:
            return String(localized: "Task timed out", comment: "Short error: background task timed out")
        case .apiEndpointNotConfigured:
            return String(localized: "API endpoint not configured", comment: "Short error: API endpoint destination has no valid endpoint")
        case .apiUploadFailed:
            return String(localized: "API upload failed", comment: "Short error: API upload failed")
        case .myselfMdSignedOut:
            return String(localized: "Signed out of Health.md Cloud", comment: "Short error: Health.md Cloud upload credential no longer valid")
        case .myselfMdStorageFull:
            return String(localized: "Health.md Cloud storage full", comment: "Short error: Health.md Cloud storage is full")
        case .myselfMdConsentRequired:
            return String(localized: "Waiting for a parent or guardian", comment: "Short error: Health.md Cloud needs a parent's or guardian's approval")
        case .myselfMdHistoryLimit:
            return String(localized: "Older than your history limit", comment: "Short error: the day is older than the history your Health.md Cloud plan keeps")
        case .unknown:
            return String(localized: "Unknown error", comment: "Short error: unknown")
        }
    }

    /// False when sending the day again gives the same answer: myself.md keeps
    /// no history older than the plan's limit, so the app offers no retry.
    var allowsRetry: Bool { self != .myselfMdHistoryLimit }

    var alertTitle: String {
        switch self {
        case .noHealthData:
            return String(localized: "No Health Data Found", comment: "Alert title for an empty Apple Health export selection")
        default:
            return String(localized: "Export Couldn’t Finish", comment: "Alert title for an export failure")
        }
    }

    var detailedDescription: String {
        switch self {
        case .noVaultSelected:
            return String(localized: "No export folder was selected for this destination, so Health.md had nowhere to save the files.", comment: "Detailed error: no vault selected")
        case .accessDenied:
            return String(localized: "Health.md could not open the selected export folder. The Files, iCloud Drive, or network location may be offline, or the saved folder permission may have expired.", comment: "Detailed error: vault access denied")
        case .noHealthData:
            return String(localized: "Apple Health returned no records for the selected date range and data types. This is expected on a new or empty device, and can also happen when Health.md does not have read access to the selected data.", comment: "Detailed empty state: no health data")
        case .healthKitError:
            return String(localized: "Health.md could not read one or more requested data types from Apple Health.", comment: "Detailed error: HealthKit error")
        case .deviceLocked:
            return String(localized: "iOS protected your health data because the iPhone was locked when Health.md tried to read it.", comment: "Detailed error: device locked")
        case .fileWriteError:
            return String(localized: "Health.md reached the export destination but could not create or update one or more files.", comment: "Detailed error: file write failed")
        case .backgroundTaskExpired:
            return String(localized: "iOS ended the background export before Health.md could finish writing all requested dates.", comment: "Detailed error: task expired")
        case .apiEndpointNotConfigured:
            return String(localized: "This export target sends data to an HTTP(S) API endpoint, but no valid endpoint URL is configured, so Health.md had nowhere to send the data.", comment: "Detailed error: API endpoint not configured")
        case .apiUploadFailed:
            return String(localized: "Health.md could not deliver the export to the API endpoint. The server may have rejected the request or the connection may have failed.", comment: "Detailed error: API upload failed")
        case .myselfMdSignedOut:
            return String(localized: "Health.md Cloud no longer accepts this automation's sign-in. It may have been signed out, disconnected on Health.md Cloud, or unused for 30 days.", comment: "Detailed error: Health.md Cloud signed out")
        case .myselfMdStorageFull:
            return String(localized: "Your Health.md Cloud storage is full, so these days weren't sent. Nothing was lost.", comment: "Detailed error: Health.md Cloud storage full")
        case .myselfMdConsentRequired:
            return String(localized: "Not sent: a parent or guardian needs to approve Health.md Cloud. Nothing is stored until they do, and nothing was lost.", comment: "Detailed error: Health.md Cloud needs a parent's or guardian's approval")
        case .myselfMdHistoryLimit:
            return String(localized: "Not sent: older than the history your Health.md Cloud plan keeps. Nothing was lost; the days stay in Apple Health.", comment: "Detailed error: the day is older than the history your Health.md Cloud plan keeps")
        case .unknown:
            return String(localized: "Health.md encountered an unexpected error during export. Any system message captured at the time appears in the Technical details section.", comment: "Detailed error: unknown")
        }
    }

    /// Message for the immediate export-failure dialog on both mobile layouts.
    /// Keep persisted failure descriptions separate from presentation guidance.
    func alertMessage(detail: FailedDateDetail? = nil) -> String {
        let description = detail?.detailedMessage ?? detailedDescription
        return self == .noHealthData
            ? "\(description)\n\n\(recoverySuggestion)"
            : description
    }

    var recoverySuggestion: String {
        switch self {
        case .noVaultSelected:
            return String(localized: "Choose an export folder in Health.md, then retry the export.", comment: "Recovery: no vault selected")
        case .accessDenied:
            return String(localized: "Open the folder in Files to confirm it is available. Then re-select the folder in Health.md and retry.", comment: "Recovery: vault access denied")
        case .noHealthData:
            return String(localized: "Try All Time or another date range. You can also open Apple Health and review Health.md under Profile → Apps and Services. If the device has no matching records, there is nothing to export yet.", comment: "Recovery: no health data")
        case .healthKitError:
            return String(localized: "Open the Health app and review Health.md under Profile → Apps and Services. Allow the needed data types, then retry.", comment: "Recovery: HealthKit error")
        case .deviceLocked:
            return String(localized: "Unlock your iPhone, open Health.md, and retry. Scheduled HealthKit reads cannot finish while the iPhone is locked.", comment: "Recovery: device locked")
        case .fileWriteError:
            return String(localized: "Check that the destination is online and has free space. Re-select the export folder to refresh access, then retry.", comment: "Recovery: file write failed")
        case .backgroundTaskExpired:
            return String(localized: "Open Health.md and retry while the app is visible. If it happens again, export a smaller date range.", comment: "Recovery: task expired")
        case .apiEndpointNotConfigured:
            return String(localized: "Set a valid HTTP(S) endpoint URL under Export → API Endpoint, or turn off the schedule for the profile that targets it.", comment: "Recovery: API endpoint not configured")
        case .apiUploadFailed:
            return String(localized: "Check the endpoint URL, credentials, network connection, and server status, then retry the export.", comment: "Recovery: API upload failed")
        case .myselfMdSignedOut:
            return String(localized: "Open the automation and tap Sign in. The days that weren't sent go out on the next run.", comment: "Recovery: Health.md Cloud signed out")
        case .myselfMdStorageFull:
            return String(localized: "Free up space or add storage on Health.md Cloud under Apps and storage. The days that weren't sent go out on the next run.", comment: "Recovery: Health.md Cloud storage full")
        case .myselfMdConsentRequired:
            return String(localized: "Ask a parent or guardian to approve Health.md Cloud on its Family page. The days that weren't sent go out on the next run after they do.", comment: "Recovery: Health.md Cloud needs a parent's or guardian's approval")
        case .myselfMdHistoryLimit:
            return String(localized: "See Apps and storage on Health.md Cloud. Health.md doesn't send these days again on its own.", comment: "Recovery: the day is older than the history your Health.md Cloud plan keeps")
        case .unknown:
            return String(localized: "Review the Technical details section below, then retry. If it fails again, include that exact message in your bug report.", comment: "Recovery: unknown export error")
        }
    }
}

/// Details about why a specific date failed to export
struct FailedDateDetail: Codable {
    let date: Date
    let reason: ExportFailureReason
    let errorDetails: String?

    init(date: Date, reason: ExportFailureReason, errorDetails: String? = nil) {
        self.date = date
        self.reason = reason
        self.errorDetails = errorDetails
    }

    var dateString: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    /// Returns the detailed error message, including raw error details if available
    var detailedMessage: String {
        if let details = errorDetails, !details.isEmpty {
            // Descriptions end in a period; the localized join adds its own.
            var summary = reason.detailedDescription
            if summary.hasSuffix(".") { summary.removeLast() }
            return String(localized: "\(summary). Details: \(details)")
        }
        return reason.detailedDescription
    }
}

// MARK: - Export History Manager

/// Manages persistent storage of export history
class ExportHistoryManager: ObservableObject {
    static let shared = ExportHistoryManager()

    private static let historyKey = "exportHistory"
    private static let maxHistoryEntries = 50

    @Published private(set) var history: [ExportHistoryEntry] = []

    private init() {
        loadHistory()
    }

    // MARK: - Public Methods

    /// Records a successful export attempt
    func recordSuccess(
        id: UUID = UUID(),
        source: ExportSource,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        successCount: Int,
        totalCount: Int,
        failedDateDetails: [FailedDateDetail] = [],
        targetLabel: String? = nil,
        exportTarget: ExportTargetSelection? = nil,
        fileCount: Int? = nil,
        outputBreakdown: ExportHistoryOutputBreakdown? = nil,
        dailyNoteUpdateCount: Int = 0,
        dailyNoteSkipCount: Int = 0,
        partialFailures: [ExportPartialFailure] = [],
        appleExportEnginePin: AppleExportEnginePin? = nil,
        operationDetails: ExportHistoryOperationDetails? = nil,
        profileName: String? = nil,
        profileID: UUID? = nil,
        completedDates: [Date]? = nil
    ) {
        let entry = ExportHistoryEntry(
            id: id,
            source: source,
            success: true,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            successCount: successCount,
            totalCount: totalCount,
            failedDateDetails: failedDateDetails,
            targetLabel: targetLabel,
            exportTarget: exportTarget,
            fileCount: fileCount,
            outputBreakdown: outputBreakdown,
            dailyNoteUpdateCount: dailyNoteUpdateCount,
            dailyNoteSkipCount: dailyNoteSkipCount,
            partialFailures: partialFailures,
            appleExportEnginePin: appleExportEnginePin,
            operationDetails: operationDetails,
            profileName: profileName
        )
        addEntry(entry, profileID: profileID, completedDates: completedDates)
        #if os(iOS)
        // Once per install; recorded only while anonymous setup counts are on.
        AppMilestoneRecorder.shared.record(.firstExport)
        #endif
    }

    /// Records a failed export attempt
    func recordFailure(
        id: UUID = UUID(),
        source: ExportSource,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        reason: ExportFailureReason,
        successCount: Int = 0,
        totalCount: Int = 0,
        failedDateDetails: [FailedDateDetail] = [],
        targetLabel: String? = nil,
        exportTarget: ExportTargetSelection? = nil,
        fileCount: Int? = nil,
        outputBreakdown: ExportHistoryOutputBreakdown? = nil,
        dailyNoteUpdateCount: Int = 0,
        dailyNoteSkipCount: Int = 0,
        partialFailures: [ExportPartialFailure] = [],
        appleExportEnginePin: AppleExportEnginePin? = nil,
        operationDetails: ExportHistoryOperationDetails? = nil,
        profileName: String? = nil,
        profileID: UUID? = nil,
        completedDates: [Date]? = nil
    ) {
        let entry = ExportHistoryEntry(
            id: id,
            source: source,
            success: false,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            successCount: successCount,
            totalCount: totalCount,
            failureReason: reason,
            failedDateDetails: failedDateDetails,
            targetLabel: targetLabel,
            exportTarget: exportTarget,
            fileCount: fileCount,
            outputBreakdown: outputBreakdown,
            dailyNoteUpdateCount: dailyNoteUpdateCount,
            dailyNoteSkipCount: dailyNoteSkipCount,
            partialFailures: partialFailures,
            appleExportEnginePin: appleExportEnginePin,
            operationDetails: operationDetails,
            profileName: profileName
        )
        addEntry(entry, profileID: profileID, completedDates: completedDates)
    }

    /// Clears all history
    func clearHistory() {
        history = []
        saveHistory()
        CoverageLedgerStore.shared.clear()
    }

    // MARK: - Private Methods

    private func addEntry(
        _ entry: ExportHistoryEntry,
        profileID: UUID?,
        completedDates: [Date]?
    ) {
        let priorHistory = history
        history.removeAll { $0.id == entry.id }
        history.insert(entry, at: 0)

        // Trim history to max entries
        if history.count > Self.maxHistoryEntries {
            history = Array(history.prefix(Self.maxHistoryEntries))
        }

        saveHistory()
        CoverageLedgerStore.shared.record(
            entry: entry,
            explicitProfileID: profileID,
            completedDates: completedDates,
            priorHistory: priorHistory
        )
    }

    private func loadHistory() {
        guard let data = UserDefaults.standard.data(forKey: Self.historyKey),
              let decoded = try? JSONDecoder().decode([ExportHistoryEntry].self, from: data) else {
            history = []
            return
        }
        history = decoded
    }

    private func saveHistory() {
        if let encoded = try? JSONEncoder().encode(history) {
            UserDefaults.standard.set(encoded, forKey: Self.historyKey)
        }
    }
}
