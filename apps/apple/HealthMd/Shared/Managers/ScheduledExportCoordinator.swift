import Foundation

enum ScheduledExportCompletion: String, Equatable {
    case clearedAfterSuccess
    case preservedPartialSuccess
    case preservedDeviceLocked
    case preservedFailure
    case preservedWithoutAttempt
    case discarded

    static func afterRetaining(
        deviceLocked: Bool,
        completedCount: Int,
        successCount: Int,
        total: Int
    ) -> Self {
        if deviceLocked { return .preservedDeviceLocked }
        if completedCount > 0 || successCount > 0 { return .preservedPartialSuccess }
        return total > 0 ? .preservedFailure : .preservedWithoutAttempt
    }

    var sendsImmediateRetryNotification: Bool {
        self == .preservedDeviceLocked || self == .preservedPartialSuccess
    }
}

enum ScheduledExportPreparationError: Error {
    case invalidated
}

@MainActor
final class ScheduledExportCoordinator {
    // Keep deallocation on the releasing thread. Avoid Swift 6.2+'s crashing
    // isolated-deinit executor hop (swiftlang/swift#85663), which aborted CI
    // test processes on older iOS runtimes when the last release happened off
    // the main actor. Matches the AdvancedExportSettings convention.
    nonisolated deinit {}
    private let pendingExportStore: PendingExportStoring
    private let exportNotificationScheduler: ExportNotificationScheduling
    private let calendar: Calendar
    private let now: () -> Date
    private let makeID: () -> UUID
    /// Runtime-owned authority. Recheck after suspensions before checkpointing or
    /// advertising recovery; a discarded request must never be resurrected.
    var shouldRetainRequest: @MainActor (PendingExportRequest) -> Bool = { _ in true }
    /// Resolve runtime source authority only when accepting a new profile occurrence.
    /// Existing pending work returns before this hook and keeps its original bytes.
    var makeProfileSettingsSnapshot: (@MainActor (ScheduledProfileRequestContext) async throws -> ExportSettingsSnapshot)?

    init(
        pendingExportStore: PendingExportStoring,
        exportNotificationScheduler: ExportNotificationScheduling,
        calendar: Calendar = .current,
        now: @escaping () -> Date = Date.init,
        makeID: @escaping () -> UUID = UUID.init
    ) {
        self.pendingExportStore = pendingExportStore
        self.exportNotificationScheduler = exportNotificationScheduler
        self.calendar = calendar
        self.now = now
        self.makeID = makeID
    }

    func preparePendingScheduledExport(
        schedule: ExportSchedule,
        fireDate: Date,
        kind: ScheduledExportKind = .completedDay,
        profile: ScheduledProfileRequestContext? = nil,
        apiDestinationIdentity: ScheduledAPIEndpointIdentity? = nil,
        makeSettingsSnapshot: () async -> ExportSettingsSnapshot? = { nil }
    ) async throws -> PendingExportRequest {
        let request = try await makePendingScheduledExportRequest(
            schedule: schedule,
            fireDate: fireDate,
            kind: kind,
            profile: profile,
            apiDestinationIdentity: apiDestinationIdentity,
            makeSettingsSnapshot: makeSettingsSnapshot
        )
        guard shouldRetainRequest(request) else { throw ScheduledExportPreparationError.invalidated }
        try pendingExportStore.upsert(request)
        DiagnosticRecorder.shared.record(.requestQueued, fields: [.operationId: .text(request.id.uuidString.lowercased()), .dayCount: .integer(Int64(request.dates.count))])
        try await exportNotificationScheduler.schedulePendingExportNotification(for: request)
        guard try isRetained(request) else {
            try discard(request)
            throw ScheduledExportPreparationError.invalidated
        }
        return request
    }

    @discardableResult
    func completePendingScheduledExport(
        _ request: PendingExportRequest,
        result: ExportOrchestrator.ExportResult
    ) async throws -> ScheduledExportCompletion {
        guard try isRetained(request) else {
            try discard(request)
            return .discarded
        }
        let request = try pendingExportStore.loadAll().first { $0.id == request.id } ?? request
        let retryRequest: PendingExportRequest
        let requestCalendar = frozenCalendar(for: request.originalCalendarTimeZoneIdentifier)
        if let remainingDates = result.remainingDates(from: request.dates, calendar: requestCalendar) {
            guard !remainingDates.isEmpty else {
                #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
                SyntheticComposerDraftObserver.observePendingSettlement(request, result: result, calendar: requestCalendar, retained: nil)
                #endif
                try pendingExportStore.clearCompletedRequests(ids: [request.id])
                exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
                return .clearedAfterSuccess
            }
            retryRequest = request.replacingResidualDates(
                remainingDates,
                attemptedAt: now()
            )
        } else if result.didCompleteAllRequestedDates {
            #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
            SyntheticComposerDraftObserver.observePendingSettlement(request, result: result, calendar: requestCalendar, retained: nil)
            #endif
            try pendingExportStore.clearCompletedRequests(ids: [request.id])
            exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
            return .clearedAfterSuccess
        } else {
            // Legacy aggregate-only partial results cannot identify which days
            // remain, so conservatively retain the original request — marked
            // attempted so bulk fallback cancellation cannot destroy it.
            retryRequest = request.markingAttempted(at: now())
        }

        #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observePendingSettlement(request, result: result, calendar: requestCalendar, retained: retryRequest)
        #endif
        try pendingExportStore.upsert(retryRequest)

        let disposition = ScheduledExportCompletion.afterRetaining(
            deviceLocked: result.primaryFailureReason == .deviceLocked,
            completedCount: result.completedDateCount, successCount: result.successCount, total: result.totalCount
        )
        #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observeRetainedDisposition(result, disposition: disposition)
        #endif
        if disposition.sendsImmediateRetryNotification {
            // The stable-ID notification carries the reduced request so a tap
            // retries only unresolved dates instead of duplicating completed
            // local/Connected Mac files.
            try await exportNotificationScheduler.sendImmediatePendingExportNotification(for: retryRequest)
            guard try isRetained(retryRequest) else {
                try discard(retryRequest)
                return .discarded
            }
        }

        return disposition
    }

    /// Profile-scoped context for a scheduled request: the frozen snapshot and
    /// target come from the profile, and dedup is per profile so two profiles'
    /// requests at the same fire date never collapse into one.
    struct ScheduledProfileRequestContext {
        let profileID: UUID
        let profileName: String
        let target: ExportTargetSelection
        let settings: ExportSettingsSnapshot
        let googleDriveDestinationSnapshot: GoogleDriveDestinationSnapshot?

        var recoveryGeneration: Int = 0
        var enabledAt: Date? = nil
        var apiDestinationIdentity: ScheduledAPIEndpointIdentity? = nil

        init(
            profileID: UUID,
            profileName: String,
            target: ExportTargetSelection,
            settings: ExportSettingsSnapshot,
            googleDriveDestinationSnapshot: GoogleDriveDestinationSnapshot? = nil,
            recoveryGeneration: Int = 0,
            enabledAt: Date? = nil,
            apiDestinationIdentity: ScheduledAPIEndpointIdentity? = nil
        ) {
            self.profileID = profileID
            self.profileName = profileName
            self.target = target
            self.settings = settings
            self.googleDriveDestinationSnapshot = googleDriveDestinationSnapshot
            self.recoveryGeneration = recoveryGeneration
            self.enabledAt = enabledAt
            self.apiDestinationIdentity = apiDestinationIdentity
        }
    }

    private func isRetained(_ request: PendingExportRequest) throws -> Bool {
        guard shouldRetainRequest(request) else { return false }
        return try pendingExportStore.loadAll().contains { $0.id == request.id }
    }

    private func discard(_ request: PendingExportRequest) throws {
        exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
        try pendingExportStore.remove(id: request.id)
    }

    private func makePendingScheduledExportRequest(
        schedule: ExportSchedule,
        fireDate: Date,
        kind: ScheduledExportKind = .completedDay,
        profile: ScheduledProfileRequestContext? = nil,
        apiDestinationIdentity: ScheduledAPIEndpointIdentity?,
        makeSettingsSnapshot: () async -> ExportSettingsSnapshot? = { nil }
    ) async throws -> PendingExportRequest {
        let pendingRequests = try pendingExportStore.loadAll()
        let profileID = profile?.profileID
        let recoveryGeneration = profile?.recoveryGeneration ?? 0
        let existingIndex = pendingRequests.firstIndex { request in
            request.source == .scheduled
                && request.scheduledFireDate == fireDate
                && request.scheduledKind == kind
                && request.profileID == profileID
                && request.recoveryGeneration == recoveryGeneration
        }
        #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observeExistingOccurrence(
            pendingRequests, fireDate: fireDate, kind: kind, profileID: profileID,
            recoveryGeneration: recoveryGeneration, existingIndex: existingIndex
        )
        #endif
        if let existingIndex {
            let existingRequest = pendingRequests[existingIndex]
            if shouldRetainRequest(existingRequest) { return existingRequest }
            try discard(existingRequest)
        }

        let captureContext = AppleSleepCaptureContext.resolve(
            timeZone: profile?.settings.calendarTimeZoneIdentifier.flatMap(TimeZone.init(identifier:)) ?? calendar.timeZone,
            attribution: HealthKitManager.shared.sleepDayAttribution)
        let frozenSettings: ExportSettingsSnapshot?
        if let profile, let makeProfileSettingsSnapshot {
            frozenSettings = try await AppleSleepCaptureContext.pinned.withValue(captureContext) {
                try await makeProfileSettingsSnapshot(profile)
            }
        } else if let profile {
            frozenSettings = profile.settings
        } else {
            frozenSettings = await AppleSleepCaptureContext.pinned.withValue(captureContext) {
                await makeSettingsSnapshot()
            }
        }

        let requestCalendar = frozenCalendar(
            for: frozenSettings?.calendarTimeZoneIdentifier
        )
        let target = profile?.target ?? schedule.target
        // Opt-in only: an unreadable or corrupt setting means the full-lookback default,
        // never a schedule that stops admitting occurrences.
        let coverage = target == .apiEndpoint ? (try? ReceiverCoverageSettings.shared.configuration(
            ReceiverCoverageSettings.scope(profile?.profileID))) ?? nil : nil
        let requestID = makeID()
        let dates = ScheduleDateMath.exportDates(
            for: kind, schedule: schedule, fireDate: fireDate, calendar: requestCalendar
        )
        #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observeExportWindow(
            kind: kind, schedule: schedule, fireDate: fireDate, calendar: requestCalendar, observed: dates
        )
        #endif
        let request = PendingExportRequest(
            id: requestID,
            dates: dates,
            source: .scheduled,
            scheduledFireDate: fireDate,
            scheduledKind: kind,
            createdAt: now(),
            notificationMetadata: ["notification": ExportNotificationType.pendingExport.rawValue],
            exportTarget: profile?.target ?? schedule.target,
            settingsSnapshot: frozenSettings,
            sleepCaptureContext: frozenSettings?.sleepCaptureContext ?? captureContext,
            profileID: profile?.profileID,
            profileName: profile?.profileName,
            googleDriveDestinationSnapshot: profile?.googleDriveDestinationSnapshot,
            recoveryGeneration: profile?.recoveryGeneration ?? 0,
            scheduleEnabledAt: profile?.enabledAt ?? schedule.enabledAt,
            apiDestinationIdentity: profile?.apiDestinationIdentity ?? apiDestinationIdentity,
            receiverCoverage: coverage,
            calendar: requestCalendar
        )
        #if os(iOS) && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observePendingNormalization(request, rawDates: dates, calendar: requestCalendar)
        #endif
        return request
    }

    private func frozenCalendar(for timeZoneIdentifier: String?) -> Calendar {
        guard let timeZoneIdentifier,
              let timeZone = TimeZone(identifier: timeZoneIdentifier) else {
            return calendar
        }
        var frozen = Calendar(identifier: .gregorian)
        frozen.timeZone = timeZone
        return frozen
    }
}
