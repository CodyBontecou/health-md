import Foundation
import BackgroundTasks
import Combine
import UIKit
import UserNotifications
import WidgetKit
import os.log

/// Result of a notification-triggered export to display in the UI
struct NotificationExportResult: Equatable {
    enum Status: Equatable {
        case success(daysExported: Int)
        case partialSuccess(exported: Int, total: Int)
        case dailyNotesCompleted(updated: Int, skipped: Int)
        case failure(reason: String)
        case cancelled
        case noExportNeeded
    }

    let status: Status
    let timestamp: Date
    let operationID: UUID?

    init(status: Status, timestamp: Date, operationID: UUID? = nil) {
        self.status = status
        self.timestamp = timestamp
        self.operationID = operationID
    }

    var title: String {
        switch status {
        case .success:
            return String(localized: "Export Completed", comment: "Notification title for successful export")
        case .partialSuccess:
            return String(localized: "Partial Export", comment: "Notification title for partial export")
        case .dailyNotesCompleted:
            return String(localized: "Daily Notes Completed", comment: "Notification title for completed daily note updates with skips")
        case .failure:
            return String(localized: "Export Failed", comment: "Notification title for failed export")
        case .cancelled:
            return String(localized: "Export Cancelled", comment: "Notification title for a user-cancelled export")
        case .noExportNeeded:
            return String(localized: "Up to Date", comment: "Notification title when no export needed")
        }
    }

    var message: String {
        switch status {
        case .success(let days):
            return String(localized: "Successfully exported \(days) days of health data", comment: "Export success message for the number of exported days, including Today Refresh and recovery")
        case .partialSuccess(let exported, let total):
            return String(localized: "Exported \(exported) of \(total) days", comment: "Partial export message")
        case .dailyNotesCompleted(let updated, let skipped):
            if updated == 0 {
                return String(localized: "Skipped \(skipped) missing daily note(s); no export files were created", comment: "Daily note only terminal skip message")
            }
            return String(localized: "Updated \(updated) and skipped \(skipped) daily note(s); no export files were created", comment: "Daily note only completed with skips message")
        case .failure(let reason):
            return reason
        case .cancelled:
            return String(localized: "The export was cancelled", comment: "Message shown after a user cancels an export")
        case .noExportNeeded:
            return String(localized: "Your health data is already up to date", comment: "No export needed message")
        }
    }

    var isSuccess: Bool {
        switch status {
        case .success, .dailyNotesCompleted, .noExportNeeded:
            return true
        case .partialSuccess, .failure, .cancelled:
            return false
        }
    }
}

/// Manages background task scheduling for automated health data exports
class SchedulingManager: ObservableObject {
    // Keep deallocation on the releasing thread. Avoid Swift 6.2+'s crashing
    // isolated-deinit executor hop (swiftlang/swift#85663), which aborted CI
    // test processes on older iOS runtimes when the last release happened off
    // the main actor during app-host teardown. Matches AdvancedExportSettings.
    nonisolated deinit {}
    enum PendingExportDrainTrigger {
        case notificationTap
        case appActive
        /// UIKit reported protected data available again after an unlock.
        case protectedDataAvailable
    }

    typealias PendingShortcutExportRunner = @MainActor (
        [Date],
        Calendar
    ) async -> ExportIntentRunner.Outcome
    typealias ScheduledPendingExportRunner = @MainActor ([Date]) async -> ExportOrchestrator.ExportResult
    typealias ScheduledTargetExportRunner = @MainActor ([Date], ExportTargetSelection) async -> ExportOrchestrator.ExportResult
    typealias ScheduledLocalDestinationPreflight = @MainActor ([Date]) -> ExportOrchestrator.ExportResult?
    typealias ScheduledExportQuotaAccess = @MainActor (UUID?) async -> ScheduledExportAccessDecision
    /// Explains the latest admission decision for logs (see
    /// `PurchaseManager.entitlementResolutionDiagnostic`).
    typealias ScheduledExportAccessDiagnostic = @MainActor () -> String
    typealias ScheduledExportQuotaRecorder = @MainActor (UUID?) throws -> Void

    private struct ScheduledMacExportContext {
        let dateRangeStart: Date
        let dateRangeEnd: Date
        let requestedDates: [Date]
        let settings: AdvancedExportSettings
        let notificationOperationID: UUID?
        let continuation: CheckedContinuation<ExportOrchestrator.ExportResult, Never>
    }

    private struct NotificationExportCancellationRegistration {
        let token: UUID
        let cancel: @MainActor () -> Void
    }

    @MainActor static let shared = SchedulingManager()

    private let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "SchedulingManager")
    private static let exportLimitReachedMessage = String(
        localized: "Free export limit reached. Scheduled exports use the same \(PurchaseManager.freeExportLimit)-export allowance as manual exports. Unlock Full Access to continue.",
        comment: "Message shown when a scheduled export cannot run because free quota is exhausted"
    )
    private static let entitlementUnresolvedMessage = String(
        localized: "Health.md couldn't confirm your access in the background. Open Health.md to finish this export.",
        comment: "Message shown when a scheduled export is deferred because purchase status could not be confirmed in the background"
    )

    /// Background task identifier - must match Info.plist entry
    static let backgroundTaskIdentifier = "com.codybontecou.healthmd.dataexport"

    /// Key for tracking last successful export date in UserDefaults
    private let lastExportDateKey = "lastSuccessfulExportDate"

    private let pendingExportStore: PendingExportStoring
    private let exportNotificationScheduler: ExportNotificationScheduling
    private let shortcutExportRunner: PendingShortcutExportRunner
    private let scheduledPendingExportRunner: ScheduledPendingExportRunner?
    private let scheduledTargetExportRunner: ScheduledTargetExportRunner?
    private let scheduledLocalDestinationPreflight: ScheduledLocalDestinationPreflight?
    private let scheduledExportQuotaAccess: ScheduledExportQuotaAccess
    private let scheduledExportAccessDiagnostic: ScheduledExportAccessDiagnostic
    private let scheduledExportQuotaRecorder: ScheduledExportQuotaRecorder
    private let now: @MainActor () -> Date
    private let scheduledExportCoordinator: ScheduledExportCoordinator
    private let persistScheduleChanges: Bool
    private let systemSideEffectsEnabled: Bool
    private let scheduledMacExportTimeout: TimeInterval

    @MainActor private weak var scheduledSyncService: SyncService?
    @MainActor private weak var scheduledExternalIntegrations: ExternalIntegrationDailyRecordProviding?
    @MainActor private var scheduledMacExportContexts: [UUID: ScheduledMacExportContext] = [:]
    @MainActor private var scheduledMacExportTimeoutTasks: [UUID: Task<Void, Never>] = [:]
    @MainActor private var scheduledMacExportTransferTasks: [UUID: Task<Void, Never>] = [:]
    @MainActor private var notificationExportCancellationRegistrations: [
        UUID: NotificationExportCancellationRegistration
    ] = [:]
    @MainActor private var inFlightPendingExportIDs: Set<PendingExportRequest.ID> = []
    @MainActor private var inFlightScheduledOccurrenceKeys: Set<Date> = []
    /// Phase-3 per-profile occurrence keys: "profileID|kind|fireMinute". Two
    /// profiles firing at the same minute never deduplicate each other
    /// (decision 6), while a duplicate trigger for the same profile does.
    @MainActor private var inFlightProfileOccurrenceKeys: Set<String> = []
    /// Drive journals stay unacknowledged when durable quota accounting fails.
    @MainActor private var scheduledQuotaAccountingFailures: Set<UUID> = []
    @MainActor private var scheduledExportDependenciesConfigured = false
    @MainActor private var scheduledExportDependencyWaiters: [CheckedContinuation<Void, Never>] = []

    // MARK: - Phase 3 profile scheduling

    /// Scheduled entries, profile store, and destination store. Separate
    /// instances read the same UserDefaults keys the UI layer writes, so the
    /// runtime observes UI mutations on next read.
    private let scheduledEntryStore: ScheduledExportEntryStore
    private let scheduledProfileStore: ExportProfileStore
    private let scheduledDestinationStore: ProfileDestinationStore
    private let scheduledGoogleDriveDestinationStore: GoogleDriveDestinationStore
    /// Serializes local-folder profile runs: adopting a profile's vault writes
    /// shared persisted destination state that `VaultManager()` resolves, so
    /// folder-target runs must not overlap. Non-folder targets run
    /// concurrently (decision 6).
    private let profileFolderRunGate = AsyncSemaphore()
    /// Orders occurrences of one profile by its "If runs overlap" choice.
    @MainActor private let profileOverlapGate = ProfileRunOverlapGate()
    private let profileOverlapPolicies = ProfileRunOverlapPolicyStore()
    /// Overridable destination adoption for tests; production adopts through
    /// persisted vault keys + APIExportSettings exactly like the UI
    /// coordinator.
    private let scheduledProfileDestinationAdopter: @MainActor (ExportProfile?) -> Void
    private let isSharedSetupV2ProfileBlocked: @MainActor (UUID) -> Bool
    private let scheduledAPIDestinationResolver: @MainActor (ExportProfile?) -> APIExportDestinationSnapshot?
    /// "Only update days that changed" (issue #457): anchors, plans and run status.
    let incrementalScheduledExport: IncrementalScheduledExportRuntime
    /// Changes when a profile's incremental run status changes, so the schedule page refreshes.
    @MainActor @Published private(set) var incrementalStatusRevision = 0
    @MainActor private var activeProfileRequests: [UUID: PendingExportRequest] = [:]
    @MainActor @Published private(set) var pendingRecoveryProfileIDs: Set<UUID> = []
    private static let clinicSendRefusedMessage = String(localized: "Clinic sharing is off, so nothing was sent.")
    /// S1 seam: is a scheduled send for this profile and endpoint clinic-bound?
    private let clinicBoundSend: @MainActor (UUID?, String?) -> Bool
    private let clinicGrantLapsed: @MainActor () -> Bool
    /// Asks iOS to keep the app running and returns the closure that gives the time back.
    typealias BackgroundTime = @MainActor () -> (@MainActor () -> Void)
    private let beginBackgroundTime: BackgroundTime
    private static let apiRecoveryDestinationChangedMessage = String(
        localized: "The original API recovery destination cannot be verified. Discard Pending Recovery, or disable and re-enable the legacy schedule, before exporting to the current endpoint.",
        comment: "Fail-closed scheduled API recovery after a destination or credential change"
    )

    /// Result from notification-triggered export, observed by UI to show alert
    /// when no in-app activity banner owns the operation.
    @MainActor @Published var notificationExportResult: NotificationExportResult? {
        didSet {
            guard let notificationExportResult else { return }
            NotificationExportActivityTracker.shared.finish(with: notificationExportResult)
        }
    }

    /// True when the legacy schedule or any scheduled entry is enabled. The
    /// UI master toggle and status pills read this instead of the legacy
    /// schedule alone (phase 3: entries own scheduling after migration).
    @MainActor @Published private(set) var isSchedulingActive: Bool = false

    /// Re-arms background automation and worker sync for the current state:
    /// the legacy schedule and every scheduled entry. Called from the legacy
    /// `schedule` didSet and by the UI after entry mutations.
    @MainActor func refreshScheduledAutomation() {
        refreshScheduledAutomation(cancelPendingFallbacks: true)
    }

    @MainActor private func refreshScheduledAutomation(cancelPendingFallbacks: Bool) {
        isSchedulingActive = schedule.isEnabled || hasEnabledProfileEntries
        refreshPendingRecoveryProfiles()
        for request in activeProfileRequests.values where !canStartProfileRequest(request) {
            cancelNotificationExport(operationID: request.id)
        }
        if systemSideEffectsEnabled {
            IPhoneCorpusExportRecoveryManager.shared.revalidateScheduledRecovery()
        }
        guard systemSideEffectsEnabled else { return }
        guard !TestMode.isUITesting else { return }
        #if DEBUG
        guard !MarketingCapture.isActive else { return }
        #endif
        Task { @MainActor in
            if self.schedule.isEnabled || self.hasEnabledProfileEntries {
                self.scheduleBackgroundTask(cancelPendingFallbacks: cancelPendingFallbacks)
                await self.setupHealthKitBackgroundDelivery()
                await PushRegistrationManager.shared.registerForRemoteNotificationsIfNeeded()
            } else {
                self.cancelBackgroundTask(cancelPendingFallbacks: cancelPendingFallbacks)
                await self.disableHealthKitBackgroundDelivery()
            }
        }
        // Mirror the coalesced state to the worker so server-side cron can
        // deliver silent push at the earliest preferred minute. Disabling
        // everything sends isEnabled:false so the worker drops the row.
        // Fresh read: the UI mutates entries through the coordinator's store
        // instance, so the manager must re-read before syncing.
        PushRegistrationManager.shared.syncSchedules(
            scheduledEntryStore.allEntries(),
            legacy: schedule
        )
    }

    @MainActor @Published var schedule: ExportSchedule {
        didSet {
            if persistScheduleChanges {
                schedule.save()
            }
            refreshScheduledAutomation()
        }
    }

    init(
        pendingExportStore: PendingExportStoring = PendingExportStore(),
        exportNotificationScheduler: ExportNotificationScheduling = UserNotificationExportScheduler(),
        initialSchedule: ExportSchedule = .load(),
        persistScheduleChanges: Bool = true,
        systemSideEffectsEnabled: Bool = true,
        shortcutExportRunner: @escaping PendingShortcutExportRunner = { dates, calendar in
            var dependencies = ExportIntentRunner.Dependencies.live()
            dependencies.calendar = calendar
            return await ExportIntentRunner.run(
                dates: dates,
                source: .shortcut,
                dependencies: dependencies
            )
        },
        scheduledPendingExportRunner: ScheduledPendingExportRunner? = nil,
        scheduledTargetExportRunner: ScheduledTargetExportRunner? = nil,
        scheduledLocalDestinationPreflight: ScheduledLocalDestinationPreflight? = nil,
        scheduledExportQuotaAccess: @escaping ScheduledExportQuotaAccess = { jobID in
            await PurchaseManager.shared.scheduledExportAccess(jobID: jobID)
        },
        scheduledExportAccessDiagnostic: @escaping ScheduledExportAccessDiagnostic = {
            PurchaseManager.shared.entitlementResolutionDiagnostic
        },
        scheduledExportQuotaRecorder: @escaping ScheduledExportQuotaRecorder = { jobID in
            if let jobID {
                try PurchaseManager.shared.recordExportUse(jobID: jobID)
            } else {
                PurchaseManager.shared.recordExportUse()
            }
        },
        scheduledMacExportTimeout: TimeInterval = 120,
        now: @MainActor @escaping () -> Date = Date.init,
        scheduledEntryStore: ScheduledExportEntryStore = ScheduledExportEntryStore(),
        scheduledProfileStore: ExportProfileStore = ExportProfileStore(),
        scheduledDestinationStore: ProfileDestinationStore = ProfileDestinationStore(),
        scheduledGoogleDriveDestinationStore: GoogleDriveDestinationStore? = nil,
        scheduledProfileDestinationAdopter: (@MainActor (ExportProfile?) -> Void)? = nil,
        isSharedSetupV2ProfileBlocked: (@MainActor (UUID) -> Bool)? = nil,
        scheduledAPIDestinationResolver: (@MainActor (ExportProfile?) -> APIExportDestinationSnapshot?)? = nil,
        incrementalScheduledExport: IncrementalScheduledExportRuntime? = nil,
        clinicBoundSend: (@MainActor (UUID?, String?) -> Bool)? = nil,
        clinicGrantLapsed: (@MainActor () -> Bool)? = nil,
        beginBackgroundTime: BackgroundTime? = nil
    ) {
        self.beginBackgroundTime = beginBackgroundTime ?? Self.systemBackgroundTime
        self.clinicGrantLapsed = clinicGrantLapsed ?? { ClinicSponsorshipManager.shared.status.grantLapsed }
        self.clinicBoundSend = clinicBoundSend ?? { ClinicManagedProfile.isClinicBound(profileID: $0, endpoint: $1) }
        self.incrementalScheduledExport = incrementalScheduledExport ?? (TestMode.isUnitTesting
            ? .unavailableForTests()
            : IncrementalScheduledExportRuntime())
        self.pendingExportStore = pendingExportStore
        self.exportNotificationScheduler = exportNotificationScheduler
        self.shortcutExportRunner = shortcutExportRunner
        self.scheduledPendingExportRunner = scheduledPendingExportRunner
        self.scheduledTargetExportRunner = scheduledTargetExportRunner
        self.scheduledLocalDestinationPreflight = scheduledLocalDestinationPreflight
        self.scheduledExportQuotaAccess = scheduledExportQuotaAccess
        self.scheduledExportAccessDiagnostic = scheduledExportAccessDiagnostic
        self.scheduledExportQuotaRecorder = scheduledExportQuotaRecorder
        self.scheduledMacExportTimeout = scheduledMacExportTimeout
        self.persistScheduleChanges = persistScheduleChanges
        self.systemSideEffectsEnabled = systemSideEffectsEnabled
        self.now = now
        self.scheduledEntryStore = scheduledEntryStore
        self.scheduledProfileStore = scheduledProfileStore
        self.scheduledDestinationStore = scheduledDestinationStore
        self.scheduledGoogleDriveDestinationStore = scheduledGoogleDriveDestinationStore ?? GoogleDriveDestinationStore()
        self.scheduledProfileDestinationAdopter = scheduledProfileDestinationAdopter
            ?? { profile in Self.defaultAdoptProfileDestinations(profile) }
        self.isSharedSetupV2ProfileBlocked = isSharedSetupV2ProfileBlocked
            ?? { profileID in
                SharedSetupV2ExecutionGate().isExecutionBlocked(profileID: profileID)
            }
        self.scheduledAPIDestinationResolver = scheduledAPIDestinationResolver ?? { profile in
            guard let profile else { return APIExportSettings().destinationSnapshot }
            guard profile.target == .apiEndpoint else { return nil }
            guard let bindingID = profile.apiEndpointID else { return APIExportSettings().destinationSnapshot }
            scheduledDestinationStore.reloadPersistedDestinations()
            // A missing bound endpoint is not an invitation to use the active profile's URL.
            guard let endpoint = scheduledDestinationStore.apiEndpoint(id: bindingID) else { return nil }
            // Resolve without persisting a URL or copying credentials into global settings.
            guard let url = APIExportSettings.supportedEndpointURL(from: endpoint.endpointURLString) else {
                return nil
            }
            let token = (scheduledDestinationStore.token(for: bindingID) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let header = token.isEmpty ? nil
                : (token.localizedCaseInsensitiveContains("Bearer ") || token.localizedCaseInsensitiveContains("Basic ")
                   ? token : "Bearer \(token)")
            return APIExportDestinationSnapshot(
                endpointURL: url,
                authorizationHeaderValue: header,
                displayName: url.host ?? "API Endpoint",
                redactedEndpointDescription: APIExportSettings.redactedEndpointDescription(for: endpoint.endpointURLString)
            )
        }
        self.scheduledExportCoordinator = ScheduledExportCoordinator(
            pendingExportStore: pendingExportStore,
            exportNotificationScheduler: exportNotificationScheduler
        )
        self.schedule = initialSchedule
        isSchedulingActive = self.schedule.isEnabled || self.hasEnabledProfileEntries
        self.scheduledExportCoordinator.shouldRetainRequest = { [weak self] request in
            self?.shouldRetainScheduledRequest(request) == true
        }
        self.scheduledExportCoordinator.makeProfileSettingsSnapshot = { [weak self] profile in
            guard let self else { throw ScheduledExportPreparationError.invalidated }
            return await self.makeSettingsSnapshotForNewScheduledProfileOperation(profile)
        }
        refreshPendingRecoveryProfiles()
    }

    /// Turns schedules back on that 4.1.2 switched off (see `SwitchedOffScheduleRepair`).
    /// Call at launch, before the first automation refresh.
    @MainActor func restoreSchedulesSwitchedOffWhileProfilesWereHidden(
        ledgerStore: CoverageLedgerStore = .shared,
        userDefaults: UserDefaults = .standard
    ) {
        let restored = SwitchedOffScheduleRepair.run(
            entryStore: scheduledEntryStore,
            profileStore: scheduledProfileStore,
            ledgerStore: ledgerStore,
            userDefaults: userDefaults,
            now: now()
        )
        guard !restored.isEmpty else { return }
        logger.notice("Turned \(restored.count, privacy: .public) schedules back on after the 4.1.2 profile bug")
        isSchedulingActive = schedule.isEnabled || hasEnabledProfileEntries
    }

    @MainActor private func refreshPendingRecoveryProfiles() {
        guard let requests = try? pendingExportStore.loadAll() else { return }
        pendingRecoveryProfileIDs = Set(requests.filter(isPendingRecovery).compactMap(\.profileID))
    }

    @MainActor private func isPendingRecovery(_ request: PendingExportRequest) -> Bool {
        guard request.source == .scheduled else { return false }
        if request.attemptedAt != nil { return true }
        // Pre-marker retries are recoverable after their fallback window. A merely
        // armed future occurrence is not an error/recovery action in the UI.
        return request.scheduledFireDate.map {
            $0.addingTimeInterval(exportNotificationScheduler.fallbackDelay) <= now()
        } ?? false
    }

    /// Data days still unresolved by a profile's pending recovery, oldest first, for display.
    /// Empty when nothing is pending or the journal cannot be read.
    @MainActor func pendingRecoveryDates(profileID: UUID) -> [Date] {
        guard let requests = try? pendingExportStore.loadAll() else { return [] }
        return requests
            .filter { $0.profileID == profileID && isPendingRecovery($0) }
            .flatMap(\.dates)
            .sorted()
    }

    /// No credentials, profiles, files, history or success markers are removed. Invalidate
    /// before cancellation/removal, because a cancelled producer can finish later.
    @MainActor func discardPendingRecovery(profileID: UUID) throws {
        let requests = try pendingExportStore.loadAll().filter {
            $0.source == .scheduled && $0.profileID == profileID
        }
        guard scheduledEntryStore.discardPendingRecovery(profileID: profileID) else {
            throw ScheduledExportPreparationError.invalidated
        }
        defer { refreshScheduledAutomation(cancelPendingFallbacks: false) }
        for request in requests {
            cancelNotificationExport(operationID: request.id)
            exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
            if scheduledTarget(for: request) == .connectedMac {
                try IPhoneCorpusExportRecoveryManager.shared.discardScheduledRecovery(jobID: request.id)
            }
        }
        try pendingExportStore.clearCompletedRequests(ids: Set(requests.map(\.id)))
    }

    /// Retention permits future fallbacks and a disabled schedule's partial checkpoint,
    /// but never an abandoned generation, previous enabled period or historical refresh.
    @MainActor private func shouldRetainScheduledRequest(_ request: PendingExportRequest) -> Bool {
        guard request.source == .scheduled else { return true }
        let projection: ExportSchedule
        if let profileID = request.profileID {
            guard let entry = scheduledEntryStore.entry(profileID: profileID),
                  entry.recoveryGeneration == request.recoveryGeneration else { return false }
            projection = entry.dateMathProjection
            if entry.isEnabled, let captured = request.scheduleEnabledAt, captured != entry.enabledAt {
                return false
            }
        } else {
            projection = schedule
            if schedule.isEnabled, let captured = request.scheduleEnabledAt, captured != schedule.enabledAt {
                return false
            }
        }
        if let fireDate = request.scheduledFireDate,
           let enabledAt = projection.enabledAt, fireDate <= enabledAt { return false }
        if request.scheduledKind == .todayRefresh {
            let calendar = pendingExportCalendar(for: request)
            guard projection.todayRefreshEnabled,
                  let fireDate = request.scheduledFireDate,
                  calendar.startOfDay(for: fireDate) >= calendar.startOfDay(for: now()) else { return false }
        }
        return true
    }

    @MainActor private func canRecordScheduledProgress(_ request: PendingExportRequest) -> Bool {
        guard shouldRetainScheduledRequest(request) else { return false }
        if let profileID = request.profileID {
            guard scheduledEntryStore.entry(profileID: profileID)?.isEnabled == true else { return false }
        } else if !schedule.isEnabled { return false }
        if request.scheduledKind == .todayRefresh {
            guard let fireDate = request.scheduledFireDate,
                  pendingExportCalendar(for: request).isDate(fireDate, inSameDayAs: now()) else { return false }
        }
        return true
    }

    @MainActor private func canStartProfileRequest(_ request: PendingExportRequest) -> Bool {
        guard let profileID = request.profileID,
              !isSharedSetupV2ProfileBlocked(profileID),
              canRecordScheduledProgress(request),
              isPendingExportRequestStillStored(request) else { return false }
        return request.scheduledFireDate.map { $0 <= now() } ?? true
    }

    @MainActor func isScheduledRecoveryAuthorized(jobID: UUID) -> Bool {
        guard let request = loadPendingScheduledExportRequest(id: jobID),
              request.source == .scheduled, scheduledTarget(for: request) == .connectedMac,
              canRecordScheduledProgress(request),
              request.scheduledFireDate.map({ $0 <= now() }) ?? true else { return false }
        return request.profileID.map { !isSharedSetupV2ProfileBlocked($0) } ?? true
    }

    @MainActor func receiverCoverageUploadURL(for profile: ExportProfile?) -> String? {
        scheduledAPIDestinationResolver(profile)?.endpointURL.absoluteString
    }

    @MainActor private func apiIdentity(for profile: ExportProfile?) -> ScheduledAPIEndpointIdentity? {
        scheduledAPIDestinationResolver(profile).map {
            ScheduledAPIEndpointIdentity(destination: $0, bindingID: profile?.apiEndpointID)
        }
    }

    @MainActor private func verifiedAPIDestination(for request: PendingExportRequest) -> APIExportDestinationSnapshot? {
        let profile: ExportProfile?
        if let profileID = request.profileID {
            guard let current = scheduledProfileStore.profile(id: profileID), current.target == .apiEndpoint else {
                return nil
            }
            profile = current
        } else { profile = nil }
        guard let identity = request.apiDestinationIdentity,
              let destination = scheduledAPIDestinationResolver(profile),
              identity.matches(destination, bindingID: profile?.apiEndpointID) else { return nil }
        return destination
    }

    @MainActor func configureScheduledExportDependencies(
        syncService: SyncService,
        externalIntegrations: ExternalIntegrationDailyRecordProviding?
    ) {
        self.scheduledSyncService = syncService
        self.scheduledExternalIntegrations = externalIntegrations
        scheduledExportDependenciesConfigured = true

        let waiters = scheduledExportDependencyWaiters
        scheduledExportDependencyWaiters.removeAll()
        waiters.forEach { $0.resume() }
    }

    /// Lifecycle notification callbacks can arrive before the SwiftUI root task
    /// has installed sync handlers and scheduled-export dependencies. Waiting
    /// here prevents a cold notification launch from being recorded as a false
    /// Connected Mac configuration failure.
    @MainActor func waitForScheduledExportDependencies() async {
        guard !scheduledExportDependenciesConfigured else { return }
        await withCheckedContinuation { continuation in
            scheduledExportDependencyWaiters.append(continuation)
        }
    }

    // MARK: - HealthKit Background Delivery Integration

    /// Sets up HealthKit background delivery when scheduling is enabled
    @MainActor private func setupHealthKitBackgroundDelivery() async {
        let healthKitManager = HealthKitManager.shared

        // Set up callback to handle background delivery
        healthKitManager.onBackgroundDelivery = { [weak self] in
            // HealthKitManager calls this on the main actor, before it tells iOS the delivery is done.
            MainActor.assumeIsolated { self?.startHealthKitBackgroundDelivery() }
        }

        await healthKitManager.enableBackgroundDelivery()
        healthKitManager.setupObserverQueries()
        logger.info("HealthKit background delivery configured")
    }

    /// Disables HealthKit background delivery
    @MainActor private func disableHealthKitBackgroundDelivery() async {
        let healthKitManager = HealthKitManager.shared
        healthKitManager.onBackgroundDelivery = nil
        healthKitManager.stopObserverQueries()
        await healthKitManager.disableBackgroundDelivery()
        logger.info("HealthKit background delivery disabled")
    }

    @MainActor private func startHealthKitBackgroundDelivery() {
        let endBackgroundTime = beginBackgroundTime()
        Task { @MainActor in
            await handleHealthKitBackgroundDelivery()
            endBackgroundTime()
        }
    }

    /// Every scheduled run holds this, whichever wake-up started it, so iOS can't suspend the app
    /// between two network requests. Running out of time doesn't cancel the run: a longer background
    /// task may still cover it, and otherwise it resumes at the next wake-up with its reminder armed.
    @MainActor private static func systemBackgroundTime() -> (@MainActor () -> Void) {
        var identifier = UIBackgroundTaskIdentifier.invalid
        let end: @MainActor () -> Void = {
            guard identifier != .invalid else { return }
            UIApplication.shared.endBackgroundTask(identifier)
            identifier = .invalid
        }
        identifier = UIApplication.shared.beginBackgroundTask(withName: "HealthMd-ScheduledExport") {
            MainActor.assumeIsolated {
                DiagnosticRecorder.shared.record(.backgroundExpired, fields: [.trigger: .text("background_task")])
                end()
            }
        }
        return end
    }

    /// Runs due profile occurrences for a wake-up that iOS is timing. When another wake-up is
    /// already running one, waits for it instead of reporting "done", then retries it if it failed.
    @MainActor private func runDueProfileOccurrencesToCompletion() async {
        let wasInFlight = !inFlightProfileOccurrenceKeys.isEmpty
        await runDueProfileOccurrences()
        guard wasInFlight else { return }
        while !inFlightProfileOccurrenceKeys.isEmpty, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(200))
        }
        await runDueProfileOccurrences()
    }

    /// Handles background delivery notifications from HealthKit
    @MainActor private func handleHealthKitBackgroundDelivery() async {
        logger.info("HealthKit background delivery received")
        WidgetCenter.shared.reloadAllTimelines()

        // Phase 3 dual-mode: entries first when enabled, then the legacy
        // schedule's due occurrence, so both run when both are enabled.
        if hasEnabledProfileEntries {
            await runDueProfileOccurrences()
        }
        _ = await runDueLegacyOccurrence()
    }

    // MARK: - Background Task Registration

    /// Requests notification permissions
    @MainActor func requestNotificationPermissions() async -> Bool {
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(
                options: [.alert, .sound, .badge]
            )
            logger.info("Notification permission granted: \(granted)")
            return granted
        } catch {
            logger.error("Failed to request notification permissions: \(error.localizedDescription)")
            return false
        }
    }

    /// Registers the background task handler - call this at app launch
    @MainActor func registerBackgroundTask() {
        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: Self.backgroundTaskIdentifier,
            using: nil
        ) { [weak self] task in
            guard let self = self else { return }
            Task {
                // Handle as processing task for longer execution time
                await self.handleBackgroundTask(task as! BGProcessingTask)
            }
        }

        logger.info("Background task handler registered")
    }

    /// Schedules the next background task based on current schedule settings
    /// Uses BGProcessingTask for more reliable execution and longer runtime
    @MainActor func scheduleBackgroundTask(cancelPendingFallbacks: Bool = true) {
        // Cancel any existing tasks
        cancelBackgroundTask(cancelPendingFallbacks: cancelPendingFallbacks)

        guard schedule.isEnabled || hasEnabledProfileEntries else {
            logger.info("Schedule disabled, not scheduling background task")
            return
        }

        // Use BGProcessingTask for longer runtime and better reliability
        let request = BGProcessingTaskRequest(identifier: Self.backgroundTaskIdentifier)

        // Calculate next execution time
        let nextRunPlan = calculateNextRunPlan()
        let nextRunDate = nextRunPlan?.occurrence.fireDate ?? now().addingTimeInterval(3600)
        request.earliestBeginDate = nextRunDate

        // Prefer running when connected to power for better reliability.
        // API Endpoint and Connected Mac scheduled targets need networking.
        request.requiresExternalPower = false  // Don't require, but prefer
        request.requiresNetworkConnectivity = schedule.target.requiresNetworkForScheduledExport
            || scheduledEntryStore.enabledEntries()
                .contains { $0.dateMathProjection.target.requiresNetworkForScheduledExport }

        if TestMode.isUnitTesting {
            // Submitting an unregistered identifier aborts the unit-test host
            // process (BGTaskScheduler assertion). The fallback arming below
            // is what unit tests verify; the OS task is meaningless there.
            logger.info("Skipping BGTaskScheduler submission in unit tests")
        } else {
            do {
                try BGTaskScheduler.shared.submit(request)
                logger.info("Background processing task scheduled for \(nextRunDate)")
            } catch {
                logger.error("Failed to schedule background task: \(error.localizedDescription)")
            }
        }

        schedulePendingExportFallbackNotification(
            for: nextRunDate,
            kind: nextRunPlan?.occurrence.kind ?? .completedDay,
            entry: nextRunPlan?.entry
        )
    }

    /// Cancels all pending background tasks
    @MainActor func cancelBackgroundTask(cancelPendingFallbacks: Bool = true) {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.backgroundTaskIdentifier)
        if cancelPendingFallbacks {
            cancelScheduledPendingExportFallbackNotifications()
        }
        logger.info("Background task cancelled")
    }

    // MARK: - Catch-Up Logic

    /// Runs the exact persisted pending export request referenced by a recovery notification.
    @MainActor func performPendingExport(
        requestId: PendingExportRequest.ID,
        source expectedSource: PendingExportSource? = nil
    ) async {
        guard let request = loadPendingExportRequest(id: requestId, source: expectedSource) else {
            return
        }

        await runPendingExport(request, trigger: .notificationTap)
    }

    /// Drains persisted pending requests when the app becomes active.
    @MainActor func drainPendingExportsIfNeeded(trigger: PendingExportDrainTrigger = .appActive) async {
        defer { refreshPendingRecoveryProfiles() }
        let requests: [PendingExportRequest]
        do {
            requests = try pendingExportStore.loadAll().sorted(by: pendingExportSort)
        } catch {
            logger.error("Failed to load pending export requests: \(error.localizedDescription)")
            return
        }

        guard !requests.isEmpty else {
            logger.info("Pending export drain skipped: no pending requests")
            return
        }

        for request in requests {
            await runPendingExport(request, trigger: trigger)
        }
    }

    /// Runs an export when the user taps a "tap to retry" notification.
    /// Pending notifications carry exact requested dates and must not fall
    /// through to a recalculated scheduled-export lookback window.
    @MainActor func performNotificationTriggeredExport(payload: PendingExportNotificationPayload? = nil) async {
        guard let payload else {
            await performScheduledNotificationTriggeredExport()
            return
        }

        await performPendingExport(requestId: payload.requestID, source: payload.source)
    }

    /// Retries only scheduled requests whose every remaining day is pending
    /// solely because the device was locked. Other failures, Shortcuts and
    /// requests that mix in non-lock failures are left for their own triggers.
    /// Each request is re-read just before running, so an overlapping
    /// activation or notification run that already resolved days is not repeated.
    @MainActor func drainDeviceLockedPendingExports() async {
        defer { refreshPendingRecoveryProfiles() }
        let requests: [PendingExportRequest]
        do {
            requests = try pendingExportStore.loadAll().sorted(by: pendingExportSort)
        } catch {
            logger.error("Failed to load pending export requests: \(error.localizedDescription)")
            return
        }
        for request in requests where request.isPendingSolelyForDeviceLock {
            await runPendingExport(request, trigger: .protectedDataAvailable)
        }
    }

    @MainActor private func runPendingExport(
        _ staleRequest: PendingExportRequest,
        trigger: PendingExportDrainTrigger
    ) async {
        // Another trigger may have reduced or completed this request since it was loaded.
        guard let request = loadPendingExportRequest(id: staleRequest.id, source: staleRequest.source),
              trigger != .protectedDataAvailable || request.isPendingSolelyForDeviceLock else { return }
        switch request.source {
        case .scheduled:
            await runPendingScheduledExport(request, trigger: trigger)
        case .shortcut:
            await runPendingShortcutExport(request)
        }
    }

    @MainActor private func runPendingShortcutExport(_ request: PendingExportRequest) async {
        guard beginPendingExport(request) else { return }
        defer { finishPendingExport(request) }

        guard isPendingExportRequestStillStored(request) else { return }

        beginNotificationExportActivity(
            operationID: request.id,
            source: .shortcut,
            dates: request.dates,
            target: .localIPhoneFolder
        )

        let requestCalendar = pendingExportCalendar(for: request)
        let outcome = await runCancellableNotificationExport(operationID: request.id) {
            do {
                let context = try request.recoveredSleepCaptureContext()
                return await AppleSleepCaptureContext.pinned.withValue(context) {
                    await self.shortcutExportRunner(request.dates, requestCalendar)
                }
            } catch {
                return .failure(reason: error.localizedDescription)
            }
        }

        switch outcome {
        case .success(let daysExported, _, _):
            completePendingShortcutExportRequest(request)
            notificationExportResult = NotificationExportResult(
                status: .success(daysExported: daysExported),
                timestamp: now(),
                operationID: request.id
            )
        case .partial(let exported, let total, _, let dailyNotesUpdated, let dailyNotesSkipped, _):
            completePendingShortcutExportRequest(request)
            let status: NotificationExportResult.Status = if dailyNotesSkipped > 0,
                                                             exported + dailyNotesSkipped == total {
                .dailyNotesCompleted(updated: dailyNotesUpdated, skipped: dailyNotesSkipped)
            } else {
                .partialSuccess(exported: exported, total: total)
            }
            notificationExportResult = NotificationExportResult(
                status: status,
                timestamp: now(),
                operationID: request.id
            )
        case .cancelled(let remainingDates):
            preservePendingShortcutExportRequestAfterCancellation(
                request,
                remainingDates: remainingDates
            )
            notificationExportResult = NotificationExportResult(
                status: .cancelled,
                timestamp: now(),
                operationID: request.id
            )
        case .pending:
            exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
            notificationExportResult = NotificationExportResult(
                status: .failure(reason: ExportIntentRunner.dialog(for: outcome)),
                timestamp: now(),
                operationID: request.id
            )
        case .noVault, .destinationChanged, .foregroundRequired, .paywall, .failure, .profileNotFound,
             .profileRequiresRebind:
            notificationExportResult = NotificationExportResult(
                status: .failure(reason: ExportIntentRunner.dialog(for: outcome)),
                timestamp: now(),
                operationID: request.id
            )
        }
    }

    private func pendingExportCalendar(for request: PendingExportRequest) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = request.originalCalendarTimeZoneIdentifier
            .flatMap(TimeZone.init(identifier:))
            ?? .current
        return calendar
    }

    @MainActor private func runPendingScheduledExport(
        _ request: PendingExportRequest,
        trigger: PendingExportDrainTrigger
    ) async {
        guard await shouldAttemptPendingScheduledExport(request, trigger: trigger) else { return }
        guard shouldAttemptPendingScheduledExportTarget(request, trigger: trigger) else { return }
        // Opening the app also resumes a run iOS suspended, and its connection is often gone. Wait
        // for it to report, then start over with what is still pending: the reminder promised a retry.
        if await waitForInFlightOccurrence(of: request) {
            await runPendingExport(request, trigger: trigger)
            return
        }
        // Dedupe gate: profile requests use the per-profile occurrence key so
        // a retry never collides with another profile's run at the same fire
        // minute; legacy requests keep the shared fire-minute key.
        guard beginOccurrenceExport(for: request) else { return }
        defer { finishOccurrenceExport(for: request) }
        guard beginPendingExport(request) else { return }
        defer { finishPendingExport(request) }

        guard isPendingExportRequestStillStored(request) else { return }
        let endBackgroundTime = beginBackgroundTime()
        defer { endBackgroundTime() }

        // Mark the request attempted before the run: if the process dies
        // mid-run, bulk fallback cancellation must still classify the stored
        // request as a preserved retry rather than an armed fallback.
        markPendingExportRequestAttempted(request)

        // The armed +60s fallback for this request is superseded the moment
        // the run starts: defuse it so it cannot fire mid-run. Delivered
        // copies stay visible — a run that ends without progress or a
        // re-armed retry (see completePendingScheduledExport) must not leave
        // the user without a recovery notification.
        exportNotificationScheduler.cancelArmedPendingExportNotification(id: request.id)

        DiagnosticRecorder.shared.record(.triggerReceived, fields: [.operationId: .text(request.id.uuidString.lowercased()), .trigger: .text(trigger == .notificationTap ? "notification" : trigger == .protectedDataAvailable ? "protected_data" : "app_open")])
        logger.info("Draining pending scheduled export request \(request.id.uuidString)")
        let target = scheduledTarget(for: request)
        // Phase 3: profile requests run against their profile's destinations;
        // the active profile's destinations are restored afterward.
        let profileForRun: ExportProfile?
        if let profileID = request.profileID {
            profileForRun = scheduledProfileStore.profile(id: profileID)
        } else {
            profileForRun = nil
        }
        // Every executed pending run owns the notification activity banner,
        // including plain app-active drains: a cold-launch drain can outrun
        // the notification tap handler, and without banner ownership its
        // result would surface as an unexpected bare alert instead of the
        // in-app activity banner the tap path presents.
        let notificationOperationID = request.id
        beginNotificationExportActivity(
            operationID: request.id,
            source: .scheduled,
            dates: request.dates,
            target: target
        )
        if request.profileID != nil { activeProfileRequests[request.id] = request }
        defer {
            activeProfileRequests.removeValue(forKey: request.id)
            refreshPendingRecoveryProfiles()
        }
        let result = await runCancellableNotificationExport(
            operationID: notificationOperationID
        ) {
            if request.profileID != nil, profileForRun == nil {
                return self.scheduledFailureResult(
                    dates: request.dates,
                    reason: .unknown,
                    message: "The scheduled export profile is unavailable."
                )
            }
            if let profileForRun {
                return await self.runProfileScopedExport(
                    profile: profileForRun,
                    dates: request.dates,
                    target: target,
                    settings: request.settingsSnapshot
                        ?? ExportSettingsSnapshot.from(AdvancedExportSettings()),
                    originalRequestedDates: request.originalRequestedDates,
                    originalCalendarTimeZoneIdentifier: request.originalCalendarTimeZoneIdentifier,
                    quotaJobID: request.id,
                    notificationOperationID: notificationOperationID,
                    googleDriveDestinationSnapshot: request.googleDriveDestinationSnapshot,
                    request: request
                )
            }
            return await self.runScheduledExport(
                dates: request.dates,
                target: target,
                settingsSnapshot: request.settingsSnapshot,
                originalRequestedDates: request.originalRequestedDates,
                originalCalendarTimeZoneIdentifier: request.originalCalendarTimeZoneIdentifier,
                quotaJobID: request.id,
                notificationOperationID: notificationOperationID,
                expectedRequest: request
            )
        }

        let completion = await completePendingScheduledExport(request, result: result)
        processPendingScheduledExportResult(
            result,
            request: request,
            target: target,
            profile: profileForRun,
            completion: completion
        )
    }

    @MainActor private func shouldAttemptPendingScheduledExport(
        _ request: PendingExportRequest,
        trigger: PendingExportDrainTrigger
    ) async -> Bool {
        // Phase 3: profile requests gate on their entry's enabled state, not
        // the legacy schedule.
        if let profileID = request.profileID {
            guard !isSharedSetupV2ProfileBlocked(profileID) else {
                logger.info("Blocked imported profile skipped for pending scheduled export")
                if trigger == .notificationTap {
                    notificationExportResult = NotificationExportResult(
                        status: .failure(
                            reason: SharedSetupV2ExecutionGate.blockedExecutionMessage
                        ),
                        timestamp: now()
                    )
                }
                return false
            }
            let entry = scheduledEntryStore.entry(profileID: profileID)
            guard entry?.isEnabled == true else {
                logger.info("Profile schedule disabled, skipping pending request \(request.id.uuidString)")
                if trigger == .notificationTap {
                    // Mirror the legacy-disabled tap surface: a tap on a
                    // recovery notification whose schedule was turned off
                    // must tell the user, not return silently.
                    notificationExportResult = NotificationExportResult(
                        status: .failure(reason: String(
                            localized: "Scheduling is disabled for \(request.profileName ?? "this profile")",
                            comment: "Error message when a tapped recovery notification's profile schedule is disabled"
                        )),
                        timestamp: now()
                    )
                }
                return false
            }
            guard shouldRetainScheduledRequest(request) else {
                discardPendingScheduledExportRequest(request)
                return false
            }
            if let fireDate = request.scheduledFireDate, fireDate > now() {
                logger.info("Skipping future profile pending request \(request.id.uuidString)")
                return false
            }
            // Mirror the legacy enabled-period discard: a retry preserved
            // before the entry was disabled predates the current opt-in, so
            // re-enabling days later must not drain a stale window (and burn
            // quota on dates the user no longer expects).
            if let enabledAt = entry?.enabledAt,
               let fireDate = request.scheduledFireDate,
               fireDate <= enabledAt {
                logger.info("Discarding profile pending request from before the entry's current enabled period: \(request.id.uuidString)")
                discardPendingScheduledExportRequest(request)
                return false
            }
            return true
        }

        guard schedule.isEnabled || hasEnabledProfileEntries else {
            logger.info("Schedule disabled, skipping pending scheduled export request \(request.id.uuidString)")
            if trigger == .notificationTap {
                notificationExportResult = NotificationExportResult(
                    status: .failure(reason: String(localized: "Scheduling is disabled", comment: "Error message when scheduling is disabled")),
                    timestamp: now()
                )
            }
            return false
        }

        guard schedule.isEnabled else {
            // Profile entries own scheduling; a legacy-shaped pending request
            // (pre-profile build or legacy fallback) is obsolete. Discard it
            // and honor a notification tap by running due profile work — the
            // notification promised a retry, so it must not dead-end with
            // "Scheduling is disabled" while entries are actively scheduled.
            logger.info("Discarding legacy pending request superseded by profile scheduling: \(request.id.uuidString)")
            discardPendingScheduledExportRequest(request)
            if trigger == .notificationTap {
                await runDueProfileOccurrences()
            }
            return false
        }

        guard shouldRetainScheduledRequest(request) else {
            discardPendingScheduledExportRequest(request)
            return false
        }
        guard let fireDate = request.scheduledFireDate else {
            return true
        }

        let currentDate = now()
        if fireDate > currentDate {
            logger.info("Skipping future pending scheduled export request \(request.id.uuidString)")
            return false
        }

        if let enabledAt = schedule.enabledAt, fireDate <= enabledAt {
            logger.info("Discarding pending scheduled export request from before scheduling was enabled: \(request.id.uuidString)")
            discardPendingScheduledExportRequest(request)
            return false
        }

        return true
    }

    /// A cold launch starts the iPhone-to-Mac transport asynchronously. Keep the
    /// exact pending request untouched until the peer handshake and destination
    /// status exist instead of recording a misleading "open iPhone" failure.
    @MainActor private func shouldAttemptPendingScheduledExportTarget(
        _ request: PendingExportRequest,
        trigger: PendingExportDrainTrigger
    ) -> Bool {
        if scheduledTarget(for: request) == .apiEndpoint,
           verifiedAPIDestination(for: request) == nil {
            if trigger == .notificationTap {
                notificationExportResult = NotificationExportResult(
                    status: .failure(reason: Self.apiRecoveryDestinationChangedMessage),
                    timestamp: now(), operationID: request.id
                )
            }
            return false
        }
        guard scheduledTarget(for: request) == .connectedMac else { return true }
        guard scheduledSyncService != nil else {
            logger.info("Deferring pending Connected Mac export until app services are configured")
            return false
        }
        guard scheduledConnectedMacHandshakeComplete else {
            logger.info("Deferring pending Connected Mac export until the Mac handshake completes")
            return false
        }
        return true
    }

    /// Retries deferred Connected Mac work once the app observes a fully ready
    /// Mac destination. This is the second half of cold-launch recovery: the
    /// notification opens the app, transport reconnects, then the exact stored
    /// dates run without requiring another tap.
    @MainActor func resumePendingConnectedMacExportsIfReady() async {
        guard let syncService = scheduledSyncService,
              syncService.canExportToConnectedMac else { return }

        let requests: [PendingExportRequest]
        do {
            requests = try pendingExportStore.loadAll().sorted(by: pendingExportSort)
        } catch {
            logger.error("Failed to load pending Connected Mac exports: \(error.localizedDescription)")
            return
        }

        for request in requests where request.source == .scheduled
            && scheduledTarget(for: request) == .connectedMac {
            await runPendingScheduledExport(request, trigger: .appActive)
        }

        if schedule.target == .connectedMac {
            await performCatchUpExportIfNeeded()
        }
    }

    @MainActor private var scheduledConnectedMacHandshakeComplete: Bool {
        guard let syncService = scheduledSyncService else { return false }
        return syncService.connectionState == .connected
            && syncService.remoteCapabilities != nil
            && syncService.macDestinationStatus != nil
    }

    @MainActor private func discardPendingScheduledExportRequest(_ request: PendingExportRequest) {
        defer { refreshPendingRecoveryProfiles() }
        exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
        do {
            try pendingExportStore.remove(id: request.id)
        } catch {
            logger.error("Failed to remove stale pending scheduled export request: \(error.localizedDescription)")
        }
    }

    private func pendingExportSort(_ lhs: PendingExportRequest, _ rhs: PendingExportRequest) -> Bool {
        if lhs.createdAt == rhs.createdAt {
            return lhs.id.uuidString < rhs.id.uuidString
        }
        return lhs.createdAt < rhs.createdAt
    }

    @MainActor private func loadPendingExportRequest(
        id: PendingExportRequest.ID,
        source expectedSource: PendingExportSource?
    ) -> PendingExportRequest? {
        do {
            guard let request = try pendingExportStore.loadAll().first(where: { $0.id == id }) else {
                logger.info("Pending export request not found: \(id.uuidString)")
                return nil
            }

            if let expectedSource, request.source != expectedSource {
                logger.warning(
                    "Pending export request source mismatch for \(id.uuidString): expected \(expectedSource.rawValue), found \(request.source.rawValue)"
                )
                return nil
            }

            return request
        } catch {
            logger.error("Failed to load pending export request: \(error.localizedDescription)")
            return nil
        }
    }

    @MainActor private func isPendingExportRequestStillStored(_ request: PendingExportRequest) -> Bool {
        loadPendingExportRequest(id: request.id, source: request.source) != nil
    }

    @MainActor private func beginOccurrenceExport(for request: PendingExportRequest) -> Bool {
        guard let fireDate = request.scheduledFireDate else { return true }
        guard let profileID = request.profileID else {
            return beginScheduledOccurrenceExport(fireDate: fireDate)
        }
        return beginProfileOccurrenceExport(
            profileID: profileID,
            kind: request.scheduledKind,
            fireDate: fireDate
        )
    }

    /// Returns whether another run of this profile request was in progress, after it has finished.
    @MainActor private func waitForInFlightOccurrence(of request: PendingExportRequest) async -> Bool {
        guard let fireDate = request.scheduledFireDate, let profileID = request.profileID else { return false }
        let key = profileOccurrenceKey(profileID: profileID, kind: request.scheduledKind, fireDate: fireDate)
        guard inFlightProfileOccurrenceKeys.contains(key) else { return false }
        while inFlightProfileOccurrenceKeys.contains(key) {
            guard !Task.isCancelled else { return false }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return true
    }

    @MainActor private func finishOccurrenceExport(for request: PendingExportRequest) {
        guard let fireDate = request.scheduledFireDate else { return }
        guard let profileID = request.profileID else {
            finishScheduledOccurrenceExport(fireDate: fireDate)
            return
        }
        finishProfileOccurrenceExport(
            profileID: profileID,
            kind: request.scheduledKind,
            fireDate: fireDate
        )
    }

    @MainActor private func beginProfileOccurrenceExport(
        profileID: UUID,
        kind: ScheduledExportKind,
        fireDate: Date
    ) -> Bool {
        let key = profileOccurrenceKey(profileID: profileID, kind: kind, fireDate: fireDate)
        guard !inFlightProfileOccurrenceKeys.contains(key) else {
            logger.info("Profile occurrence already in flight, skipping duplicate: \(key)")
            return false
        }
        inFlightProfileOccurrenceKeys.insert(key)
        return true
    }

    @MainActor private func finishProfileOccurrenceExport(
        profileID: UUID,
        kind: ScheduledExportKind,
        fireDate: Date
    ) {
        inFlightProfileOccurrenceKeys.remove(
            profileOccurrenceKey(profileID: profileID, kind: kind, fireDate: fireDate)
        )
    }

    @MainActor private func beginPendingExport(_ request: PendingExportRequest) -> Bool {
        guard !inFlightPendingExportIDs.contains(request.id) else {
            logger.info("Pending export request already in flight, skipping duplicate run: \(request.id.uuidString)")
            return false
        }

        inFlightPendingExportIDs.insert(request.id)
        return true
    }

    @MainActor private func finishPendingExport(_ request: PendingExportRequest) {
        inFlightPendingExportIDs.remove(request.id)
    }

    @MainActor private func beginScheduledOccurrenceExport(fireDate: Date?) -> Bool {
        guard let fireDate else { return true }
        let key = scheduledOccurrenceKey(for: fireDate)
        guard !inFlightScheduledOccurrenceKeys.contains(key) else {
            logger.info("Scheduled export occurrence already in flight, skipping duplicate run: \(key)")
            return false
        }
        inFlightScheduledOccurrenceKeys.insert(key)
        return true
    }

    @MainActor private func finishScheduledOccurrenceExport(fireDate: Date?) {
        guard let fireDate else { return }
        inFlightScheduledOccurrenceKeys.remove(scheduledOccurrenceKey(for: fireDate))
    }

    @MainActor private func scheduledOccurrenceKey(for fireDate: Date) -> Date {
        let calendar = Calendar.current
        let components = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: fireDate)
        return calendar.date(from: components) ?? fireDate
    }

    @MainActor private func completePendingShortcutExportRequest(_ request: PendingExportRequest) {
        exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
        do {
            try pendingExportStore.remove(id: request.id)
        } catch {
            logger.error("Failed to remove completed pending export request: \(error.localizedDescription)")
        }
    }

    @MainActor private func preservePendingShortcutExportRequestAfterCancellation(
        _ request: PendingExportRequest,
        remainingDates: [Date]?
    ) {
        guard let remainingDates else {
            markPendingExportRequestAttempted(request)
            return
        }
        guard !remainingDates.isEmpty else {
            completePendingShortcutExportRequest(request)
            return
        }

        do {
            try pendingExportStore.upsert(
                request.replacingResidualDates(remainingDates, attemptedAt: now())
            )
        } catch {
            logger.error("Failed to preserve cancelled Shortcut export: \(error.localizedDescription)")
        }
    }

    @MainActor private func processPendingScheduledExportResult(
        _ result: ExportOrchestrator.ExportResult,
        request: PendingExportRequest,
        target: ExportTargetSelection,
        profile: ExportProfile? = nil,
        completion: ScheduledExportCompletion?
    ) {
        let range = scheduledExportHistoryRange(for: request)
        let targetLabel = scheduledTargetLabel(for: target, profile: profile)
        let didCompleteRequest = (completion == .clearedAfterSuccess
            || (completion == nil && result.didCompleteAllRequestedDates))
            && canRecordScheduledProgress(request)

        if didCompleteRequest {
            if let profileID = request.profileID {
                // A retried request promotes the incremental state staged by the
                // run that left days pending; a no-op when nothing is staged.
                if request.scheduledKind == .completedDay,
                   incrementalScheduledExport.commit(requestID: request.id, profileID: profileID) != nil {
                    incrementalStatusRevision &+= 1
                }
                // Phase 3: profile requests advance their entry's progress
                // state; the legacy schedule stays untouched.
                scheduledEntryStore.recordSuccess(
                    profileID: profileID,
                    kind: request.scheduledKind,
                    occurrenceDate: request.scheduledFireDate ?? now(),
                    expectedRecoveryGeneration: request.recoveryGeneration
                )
            } else {
                var updatedSchedule = schedule
                switch request.scheduledKind {
                case .completedDay:
                    updatedSchedule.updateLastExport(at: request.scheduledFireDate ?? now())
                case .todayRefresh:
                    updatedSchedule.lastTodayRefreshDate = request.scheduledFireDate ?? now()
                    updatedSchedule.save()
                }
                schedule = updatedSchedule
            }
        }

        let shouldRecordResult = result.successCount > 0
            || result.dailyNoteSkipCount > 0
            || (!result.wasCancelled && result.totalCount > 0)
        if !isExportLimitResult(result), shouldRecordResult {
            ExportOrchestrator.recordResult(
                result,
                source: .scheduled,
                dateRangeStart: range.start,
                dateRangeEnd: range.end,
                targetLabel: targetLabel,
                exportTarget: target,
                idempotencyKey: target == .googleDrive ? request.id : nil,
                appleExportEnginePin: request.settingsSnapshot?.appleExportEnginePin,
                profileName: request.profileName,
                profileID: request.profileID
            )
        }

        if target == .googleDrive, didCompleteRequest,
           !scheduledQuotaAccountingFailures.contains(request.id) {
            Task {
                await GoogleDriveExportService.shared?.acknowledgeCompletedOperation(request.id)
            }
        }
        notificationExportResult = completion == .discarded
            ? NotificationExportResult(status: .cancelled, timestamp: now(), operationID: request.id)
            : makeNotificationExportResult(from: result, operationID: request.id)
    }

    private func isExportLimitResult(_ result: ExportOrchestrator.ExportResult) -> Bool {
        result.failedDateDetails.first?.errorDetails == Self.exportLimitReachedMessage
    }

    @MainActor private func makeNotificationExportResult(
        from result: ExportOrchestrator.ExportResult,
        operationID: UUID? = nil
    ) -> NotificationExportResult {
        if result.wasCancelled {
            return NotificationExportResult(
                status: .cancelled,
                timestamp: now(),
                operationID: operationID
            )
        }

        if result.dailyNoteSkipCount > 0 && result.didCompleteAllRequestedDates {
            return NotificationExportResult(
                status: .dailyNotesCompleted(
                    updated: result.dailyNoteUpdateCount,
                    skipped: result.dailyNoteSkipCount
                ),
                timestamp: now(),
                operationID: operationID
            )
        }

        if result.successCount > 0 {
            return NotificationExportResult(
                status: result.isFullSuccess
                    ? .success(daysExported: result.successCount)
                    : .partialSuccess(exported: result.successCount, total: result.totalCount),
                timestamp: now(),
                operationID: operationID
            )
        }

        if result.totalCount > 0 {
            let firstErrorDetails = result.failedDateDetails.first?.errorDetails
            let reason: String
            if let firstErrorDetails,
               firstErrorDetails == VaultManager.destinationChangedMessage
                || firstErrorDetails == Self.exportLimitReachedMessage
                || firstErrorDetails == SharedSetupV2ExecutionGate.blockedExecutionMessage
                || firstErrorDetails == Self.apiRecoveryDestinationChangedMessage {
                reason = firstErrorDetails
            } else {
                reason = result.primaryFailureReason?.shortDescription ?? "Unknown error"
            }
            return NotificationExportResult(
                status: .failure(reason: reason),
                timestamp: now(),
                operationID: operationID
            )
        }

        return NotificationExportResult(
            status: .noExportNeeded,
            timestamp: now(),
            operationID: operationID
        )
    }

    @MainActor
    private func scheduledTarget(for request: PendingExportRequest?) -> ExportTargetSelection {
        request?.exportTarget ?? schedule.target
    }

    /// The saved folder's display name for failure notifications; nil for other targets.
    @MainActor
    private func scheduledFolderName(for target: ExportTargetSelection) -> String? {
        guard case .localIPhoneFolder = target else { return nil }
        let vaultManager = VaultManager()
        return vaultManager.hasSavedVaultFolder ? vaultManager.vaultName : nil
    }

    @MainActor
    private func scheduledTargetLabel(
        for target: ExportTargetSelection,
        profile: ExportProfile? = nil
    ) -> String? {
        // A profile destination can be refreshed during adoption by another
        // store instance. Resolve the persisted row after the run so history
        // records the folder/endpoint actually used, not whichever destination
        // happens to be active after profile state is restored.
        scheduledDestinationStore.reloadPersistedDestinations()

        switch target {
        case .localIPhoneFolder:
            if let destination = scheduledDestinationStore.vault(id: profile?.folderVaultID) {
                return String(localized: "iPhone: \(destination.name)")
            }
            let vaultManager = VaultManager()
            return vaultManager.hasSavedVaultFolder
                ? String(localized: "iPhone: \(vaultManager.vaultName)")
                : ExportTargetSelection.localIPhoneFolder.title
        case .apiEndpoint:
            if let endpoint = scheduledDestinationStore.apiEndpoint(id: profile?.apiEndpointID) {
                return APIExportSettings.redactedEndpointDescription(
                    for: endpoint.endpointURLString,
                    fallback: ExportTargetSelection.apiEndpoint.title
                )
            }
            return APIExportSettings().displayName
        case .agentDataGateway:
            if let gateway = scheduledDestinationStore.agentDataGateway(
                id: scheduledDestinationStore.agentDataGatewayBinding(profileID: profile?.id)
            ) {
                return AgentDataGatewayEndpoint.redactedDescription(
                    gateway.endpointURLString,
                    fallback: ExportTargetSelection.agentDataGateway.title
                )
            }
            return AgentDataGatewayEndpoint.displayName("")
        case .connectedMac:
            return scheduledSyncService?.macDestinationStatus?.destinationDisplayName
                ?? scheduledSyncService?.connectedPeerName
                ?? ExportTargetSelection.connectedMac.title
        case .googleDrive:
            return ExportTargetSelection.googleDrive.title
        }
    }

    @MainActor
    private func runCancellableNotificationExport<Value>(
        operationID: UUID,
        operation: @escaping @MainActor () async -> Value
    ) async -> Value {
        let task = Task { @MainActor in
            await operation()
        }
        let token = UUID()
        notificationExportCancellationRegistrations[operationID] =
            NotificationExportCancellationRegistration(
                token: token,
                cancel: { task.cancel() }
            )
        defer {
            if notificationExportCancellationRegistrations[operationID]?.token == token {
                notificationExportCancellationRegistrations.removeValue(forKey: operationID)
            }
        }
        return await task.value
    }

    /// Stops the active attempt without disabling its schedule. Scheduled
    /// requests still flow through `ScheduledExportCoordinator`, which keeps
    /// unresolved owner dates available for a later retry.
    @discardableResult
    @MainActor func cancelNotificationExport(operationID: UUID) -> Bool {
        guard let registration = notificationExportCancellationRegistrations.removeValue(
            forKey: operationID
        ) else { return false }

        _ = NotificationExportActivityTracker.shared.requestCancellation(
            operationID: operationID
        )
        registration.cancel()
        requestScheduledMacExportCancellation(operationID: operationID)
        return true
    }

    @MainActor
    private func beginNotificationExportActivity(
        operationID: UUID,
        source: NotificationExportActivityTracker.Source,
        dates: [Date],
        target: ExportTargetSelection
    ) {
        notificationExportResult = nil
        let targetLabel = scheduledTargetLabel(for: target) ?? target.title
        let dayDescription = dates.count == 1 ? "1 day" : "\(dates.count) days"
        NotificationExportActivityTracker.shared.begin(
            operationID: operationID,
            source: source,
            targetLabel: targetLabel,
            totalDays: dates.count,
            message: "Starting \(dayDescription) to \(targetLabel)…"
        )
    }

    @MainActor
    private func updateNotificationExportActivity(
        operationID: UUID?,
        phase: NotificationExportActivityTracker.Phase,
        processedDays: Int,
        totalDays: Int,
        message: String
    ) {
        guard let operationID else { return }
        NotificationExportActivityTracker.shared.update(
            operationID: operationID,
            phase: phase,
            processedDays: processedDays,
            totalDays: totalDays,
            message: message
        )
    }

    @MainActor
    func makeSettingsSnapshotForNewScheduledOperation(
        target: ExportTargetSelection,
        settings: AdvancedExportSettings? = nil,
        calendarTimeZone: TimeZone? = nil
    ) async -> ExportSettingsSnapshot {
        let settings = settings ?? AdvancedExportSettings()
        let calendarTimeZone = calendarTimeZone ?? TimeZone.current
        switch target {
        case .localIPhoneFolder:
            let providers = settings.writesExternalProviderSidecars && ConnectedAppsFeature.isEnabled
                ? scheduledExternalIntegrations?.forCaptureOperation() : nil
            let hasProviders = (providers?.connectedProviderCount ?? 0) > 0
            let authority = providers?.captureAuthority
                ?? (hasProviders ? nil : ExternalProviderCaptureAuthority(connections: [:]))
            let context = settings.executionSleepCaptureContext ?? AppleSleepCaptureContext.resolve(
                timeZone: calendarTimeZone, attribution: HealthKitManager.shared.sleepDayAttribution)
            let stagesWakeDateProviders = hasProviders && authority != nil
                && context.sleepDayAttribution == .morningEnds
            var snapshot = await AppleSleepCaptureContext.pinned.withValue(context) {
                await ExportSettingsSnapshot.forNewAppleOperation(
                    settings,
                    healthSubfolder: VaultManager().healthSubfolder,
                    calendarTimeZone: calendarTimeZone,
                    surface: stagesWakeDateProviders ? .localVaultRangeWithProviderSidecars : .localVaultRangeWithoutSideEffects,
                    hasNativeOnlyCompanionAction: hasProviders && !stagesWakeDateProviders
                )
            }
            snapshot.externalProviderCaptureAuthority = authority
            return snapshot
        case .apiEndpoint:
            let providers = !settings.executionExternalProviderCaptureAuthorityIsFrozen && ConnectedAppsFeature.isEnabled
                ? scheduledExternalIntegrations?.forCaptureOperation() : nil
            let hasProviders = (providers?.connectedProviderCount ?? 0) > 0
            let authority = settings.executionExternalProviderCaptureAuthority
                ?? (settings.executionExternalProviderCaptureAuthorityIsFrozen ? nil :
                    providers?.captureAuthority ?? (hasProviders ? nil : ExternalProviderCaptureAuthority(connections: [:])))
            var snapshot = await ExportSettingsSnapshot.forNewAppleOperation(
                settings, calendarTimeZone: calendarTimeZone, surface: .apiEndpoint)
            snapshot.externalProviderCaptureAuthority = authority
            return snapshot
        case .googleDrive:
            return await ExportSettingsSnapshot.forNewAppleOperation(
                settings,
                healthSubfolder: VaultManager().healthSubfolder,
                calendarTimeZone: calendarTimeZone,
                surface: .localVaultRangeWithoutSideEffects
            )
        case .agentDataGateway:
            // The gateway materializes artifacts exactly as a folder
            // destination does over its staging root before uploading, so its
            // snapshot surface matches the local-folder range surface.
            guard !(settings.executionSleepCaptureContextIsFrozen && settings.executionSleepCaptureContext == nil) else {
                return ExportSettingsSnapshot.from(settings, appleExportEngineAuthorityIsFrozen: true)
            }
            let context = settings.executionSleepCaptureContext ?? AppleSleepCaptureContext.resolve(
                timeZone: calendarTimeZone, attribution: HealthKitManager.shared.sleepDayAttribution)
            do {
                let capture = try AcceptedExternalProviderFileCapture(settings: settings,
                    context: context, healthSubfolder: "Health", providers: scheduledExternalIntegrations)
                let hasProviders = (capture.providers?.connectedProviderCount ?? 0) > 0
                let stagesWakeDateProviders = hasProviders && context.sleepDayAttribution == .morningEnds
                return await ExportSettingsSnapshot.forNewAppleOperation(
                    capture.snapshot.makeAdvancedExportSettings(), healthSubfolder: capture.snapshot.healthSubfolder,
                    calendarTimeZone: context.timeZone,
                    surface: stagesWakeDateProviders ? .localVaultRangeWithProviderSidecars : .localVaultRangeWithoutSideEffects,
                    hasNativeOnlyCompanionAction: hasProviders && !stagesWakeDateProviders)
            } catch {
                // Keep failed recovery unqualified; execution reports the unavailable source.
                var snapshot = ExportSettingsSnapshot.from(settings, appleExportEngineAuthorityIsFrozen: true,
                    calendarTimeZoneIdentifier: context.calendarTimeZoneIdentifier)
                snapshot.sleepCaptureContext = context
                return snapshot
            }
        case .connectedMac:
            if settings.executionSleepCaptureContextIsFrozen && settings.executionSleepCaptureContext == nil {
                return ExportSettingsSnapshot.from(settings, appleExportEngineAuthorityIsFrozen: true)
            }
            var snapshot = ExportSettingsSnapshot.from(settings,
                appleExportEngineAuthorityIsFrozen: false, calendarTimeZoneIdentifier: calendarTimeZone.identifier)
            let context = settings.executionSleepCaptureContext ?? AppleSleepCaptureContext.resolve(
                timeZone: calendarTimeZone, attribution: HealthKitManager.shared.sleepDayAttribution)
            snapshot.sleepCaptureContext = context
            let frozen = snapshot.makeAdvancedExportSettings()
            let providers = !settings.executionExternalProviderCaptureAuthorityIsFrozen
                && settings.writesExternalProviderSidecars && ConnectedAppsFeature.isEnabled
                ? scheduledExternalIntegrations?.forCaptureOperation() : nil
            let count = providers?.connectedProviderCount ?? 0
            let authority = settings.executionExternalProviderCaptureAuthority
                ?? (settings.executionExternalProviderCaptureAuthorityIsFrozen ? nil : providers?.captureAuthority
                    ?? (count == 0 ? ExternalProviderCaptureAuthority(connections: [:]) : nil))
            frozen.executionExternalProviderCaptureAuthority = authority
            frozen.executionExternalProviderCaptureAuthorityIsFrozen = true
            let accepted = await MacExportJobBuilder.settingsSnapshotForNewConnectedMacOperation(frozen,
                healthSubfolder: VaultManager().healthSubfolder, calendarTimeZone: context.timeZone,
                hasNativeOnlyCompanionAction: count > 0 || authority?.connections.isEmpty == false,
                operationSurface: .connectedReceivedRangeWithoutSideEffects)
            return accepted
        }
    }

    @MainActor
    func makeSettingsSnapshotForNewScheduledProfileOperation(
        _ profile: ScheduledExportCoordinator.ScheduledProfileRequestContext
    ) async -> ExportSettingsSnapshot {
        guard profile.target == .localIPhoneFolder || profile.target == .apiEndpoint
                || profile.target == .connectedMac || profile.target == .agentDataGateway else { return profile.settings }
        let zone = profile.settings.calendarTimeZoneIdentifier.flatMap(TimeZone.init(identifier:)) ?? .current
        let context = AppleSleepCaptureContext.resolve(timeZone: zone,
            attribution: HealthKitManager.shared.sleepDayAttribution)
        let settings = profile.settings.makeAdvancedExportSettings(forNewConfiguration: true)
        if context.sleepDayAttribution == .nightBegins && profile.settings.appleExportEnginePin?.isWakeDate != true {
            // Preserve historical renderer and calendar-rollup authority for Night profiles.
            var snapshot = profile.settings
            snapshot.sleepCaptureContext = context
            // Freeze this occurrence's calendar with its capture context; stored profiles carry none.
            if snapshot.calendarTimeZoneIdentifier == nil {
                snapshot.calendarTimeZoneIdentifier = zone.identifier
            }
            let providers = (profile.target == .apiEndpoint || settings.writesExternalProviderSidecars) && ConnectedAppsFeature.isEnabled
                ? scheduledExternalIntegrations?.forCaptureOperation() : nil
            let hasProviders = (providers?.connectedProviderCount ?? 0) > 0
            snapshot.externalProviderCaptureAuthority = providers?.captureAuthority
                ?? (hasProviders ? nil : ExternalProviderCaptureAuthority(connections: [:]))
            return snapshot
        }
        guard profile.target == .apiEndpoint || profile.settings.operationRollupPeriods.allSatisfy({ $0 == .range }) else {
            // A historical calendar profile cannot silently become a range summary.
            var snapshot = profile.settings
            snapshot.sleepCaptureContext = context
            if snapshot.calendarTimeZoneIdentifier == nil {
                snapshot.calendarTimeZoneIdentifier = zone.identifier
            }
            return snapshot
        }
        // This is a new occurrence, not recovery of a pending profile job. Its
        // Morning renderer must be qualified against the profile's saved output settings.
        settings.executionAppleExportEnginePin = nil
        settings.executionAppleExportEngineAuthorityIsFrozen = false
        settings.executionSleepCaptureContext = context
        var snapshot = await makeSettingsSnapshotForNewScheduledOperation(target: profile.target,
            settings: settings, calendarTimeZone: context.timeZone)
        snapshot.healthSubfolder = profile.settings.healthSubfolder
        return snapshot
    }

    @MainActor
    private func runScheduledExport(
        dates: [Date],
        target: ExportTargetSelection,
        settingsSnapshot: ExportSettingsSnapshot? = nil,
        originalRequestedDates: [Date]? = nil,
        originalCalendarTimeZoneIdentifier: String? = nil,
        quotaJobID: UUID?,
        notificationOperationID: UUID? = nil,
        googleDriveDestinationSnapshot: GoogleDriveDestinationSnapshot? = nil,
        expectedRequest: PendingExportRequest? = nil
    ) async -> ExportOrchestrator.ExportResult {
        let pending: PendingExportRequest?
        do {
            pending = try expectedRequest ?? pendingExportStore.loadAll().first { $0.id == quotaJobID }
        } catch {
            return scheduledFailureResult(dates: dates, reason: .unknown, message: error.localizedDescription)
        }
        if Task.isCancelled || pending.map({ !isPendingExportRequestStillStored($0) }) == true {
            return scheduledFailureResult(dates: dates, reason: .unknown,
                message: "Scheduled recovery was invalidated.", wasCancelled: true)
        }
        if let pending, !canRecordScheduledProgress(pending)
            || pending.scheduledFireDate.map({ $0 > now() }) == true {
            if !shouldRetainScheduledRequest(pending) { discardPendingScheduledExportRequest(pending) }
            return scheduledFailureResult(dates: dates, reason: .unknown,
                message: "Scheduled recovery was invalidated.", wasCancelled: true)
        }
        let resolvedAPIDestination: APIExportDestinationSnapshot?
        if target == .apiEndpoint {
            if let pending { resolvedAPIDestination = verifiedAPIDestination(for: pending) }
            else { resolvedAPIDestination = scheduledAPIDestinationResolver(nil) }
        } else { resolvedAPIDestination = nil }
        if target == .apiEndpoint, pending != nil, resolvedAPIDestination == nil {
            return scheduledFailureResult(dates: dates, reason: .unknown,
                message: Self.apiRecoveryDestinationChangedMessage)
        }
        var dates = dates
        var coverageCheckpoint: (String, String, String)?
        if let pending, let config = pending.receiverCoverage {
            do {
                guard target == .apiEndpoint, let destination = resolvedAPIDestination,
                      let snapshot = pending.settingsSnapshot,
                      let zoneID = pending.originalCalendarTimeZoneIdentifier, let zone = TimeZone(identifier: zoneID) else {
                    throw ReceiverCoveragePreflight.BoundaryError.invalidConfiguration
                }
                let headers = try await APIExportClient.receiverCoverageHeaders(destination)
                guard !Task.isCancelled, shouldRetainScheduledRequest(pending), isPendingExportRequestStillStored(pending) else { throw CancellationError() }
                let frozenOutput = try ReceiverCoverageSettings.snapshotBytes(snapshot)
                let preflight = try ReceiverCoveragePreflight.prepare(policy: .missingDays,
                    uploadURL: destination.endpointURL.absoluteString, preflightURL: config.preflightURL,
                    uploadHeaders: headers, scopeID: config.scopeID, calendarTimeZone: zoneID,
                    frozenOutputSettings: frozenOutput,
                    refreshRecentDays: config.refreshRecentDays, installationKey: ReceiverCoverageSettings.shared.key())!
                let authority = "\(pending.profileID?.uuidString ?? "legacy"):\(pending.recoveryGeneration):\(pending.scheduleEnabledAt?.timeIntervalSince1970 ?? 0):\(pending.scheduledFireDate?.timeIntervalSince1970 ?? 0):\(pending.scheduledKind.rawValue)"
                // Stable across a crash between queue completion and the schedule marker write.
                // Recreating a native pending UUID must never cause another receiver query.
                let id = ReceiverCoverageSettings.planID(authority: authority)
                // A scope bound to another output profile (engine, account, zone or settings
                // changed) cannot select this new occurrence: run the full lookback instead of
                // failing every run. A saved plan keeps its frozen recovery path.
                let scopeMatches = try ReceiverCoverageSettings.shared.bindScope(config.scopeID, settings: frozenOutput)
                if !scopeMatches, try ReceiverCoverageSettings.journal.exists(id) {
                    throw ReceiverCoveragePreflight.BoundaryError.destinationChanged
                }
                var calendar = Calendar(identifier: .gregorian); calendar.timeZone = zone
                let boundary = calendar.startOfDay(for: pending.scheduledFireDate ?? pending.createdAt)
                let completed = pending.originalRequestedDates.filter { $0 < boundary }.map { ReceiverCoveragePlan.label($0, zone: zone) }
                // Refresh-only slots have no completed-day query and retain their existing path.
                if scopeMatches, !completed.isEmpty {
                    let refresh = pending.originalRequestedDates.contains { calendar.isDate($0, inSameDayAs: boundary) }
                    let plan = try await ReceiverCoverageSettings.journal.resolve(id: id, authority: authority,
                        preflight: preflight, candidates: completed, now: now(), todayRefresh: refresh,
                        authorized: { @MainActor [weak self] in
                            self?.shouldRetainScheduledRequest(pending) == true && self?.isPendingExportRequestStillStored(pending) == true
                        })
                    guard !Task.isCancelled, shouldRetainScheduledRequest(pending), isPendingExportRequestStillStored(pending) else { throw CancellationError() }
                    dates = try plan.residual.map { text in
                        let civil = try ReceiverCoveragePlan.civil(text)
                        var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(secondsFromGMT: 0)!
                        return calendar.date(from: utc.dateComponents([.year, .month, .day], from: civil))!
                    }
                    // Atomically persist chosen/residual dates in the native queue before capture.
                    try pendingExportStore.upsert(pending.replacingResidualDates(dates, attemptedAt: now()))
                    coverageCheckpoint = (id, authority, preflight.destinationBinding)
                    if dates.isEmpty {
                        return ExportOrchestrator.ExportResult(successCount: 0, totalCount: 0, failedDateDetails: [], completedDates: [])
                    }
                }
            } catch {
                return scheduledFailureResult(dates: dates, reason: .unknown,
                    message: "Receiver-aware scheduling requires its original saved plan and destination.",
                    wasCancelled: error is CancellationError || Task.isCancelled)
            }
        }
        let context: AppleSleepCaptureContext
        do {
            if let pending {
                context = try pending.recoveredSleepCaptureContext()
            } else if let settingsSnapshot {
                context = try settingsSnapshot.recoveredSleepCaptureContext()
            } else {
                context = AppleSleepCaptureContext.resolve(attribution: HealthKitManager.shared.sleepDayAttribution)
                try context.requireShippedProfile()
            }
        } catch {
            return scheduledFailureResult(dates: dates, reason: .unknown, message: error.localizedDescription)
        }
        // A profile snapshot can remain portable configuration; only this local
        // execution copy receives the separately persisted capture authority.
        var operationSnapshot = settingsSnapshot
        operationSnapshot?.sleepCaptureContext = context
        let result = await AppleSleepCaptureContext.pinned.withValue(context) {
            await runScheduledExportWithCaptureContext(dates: dates, target: target,
                settingsSnapshot: operationSnapshot, originalRequestedDates: originalRequestedDates,
                originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                quotaJobID: quotaJobID, notificationOperationID: notificationOperationID,
                resolvedAPIDestination: resolvedAPIDestination,
                googleDriveDestinationSnapshot: googleDriveDestinationSnapshot,
                profileID: pending?.profileID)
        }
        if let (id, authority, binding) = coverageCheckpoint, let pending {
            do {
                guard shouldRetainScheduledRequest(pending), isPendingExportRequestStillStored(pending) else { return result }
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = TimeZone(identifier: pending.originalCalendarTimeZoneIdentifier!)!
                let remaining = result.remainingDates(from: dates, calendar: calendar)
                    ?? (result.didCompleteAllRequestedDates ? [] : dates)
                let acknowledged = dates.filter { !remaining.contains($0) }.map { ReceiverCoveragePlan.label($0, zone: calendar.timeZone) }
                try ReceiverCoverageSettings.journal.acknowledge(id: id, authority: authority, binding: binding, dates: acknowledged)
                try pendingExportStore.upsert(pending.replacingResidualDates(remaining, attemptedAt: now()))
            } catch {
                return scheduledFailureResult(dates: dates, reason: .unknown,
                    message: "Receiver-aware progress could not be saved. Original recovery was preserved.")
            }
        }
        return result
    }

    @MainActor
    private func runScheduledExportWithCaptureContext(
        dates: [Date], target: ExportTargetSelection,
        settingsSnapshot: ExportSettingsSnapshot?, originalRequestedDates: [Date]?,
        originalCalendarTimeZoneIdentifier: String?, quotaJobID: UUID?,
        notificationOperationID: UUID?,
        resolvedAPIDestination: APIExportDestinationSnapshot?,
        googleDriveDestinationSnapshot: GoogleDriveDestinationSnapshot?,
        profileID: UUID? = nil
    ) async -> ExportOrchestrator.ExportResult {
        var diagnosticFields: [DiagnosticField: DiagnosticValue] = [.dayCount: .integer(Int64(dates.count))]
        if let quotaJobID { diagnosticFields[.operationId] = .text(quotaJobID.uuidString.lowercased()) }
        DiagnosticRecorder.shared.record(.attemptStarted, fields: diagnosticFields)
        defer { DiagnosticRecorder.shared.record(.attemptFinished, fields: diagnosticFields) }
        if target == .localIPhoneFolder,
           let blockedResult = scheduledLocalDestinationPreflight?(dates) {
            return blockedResult
        }

        // S1: a clinic-bound send (the managed profile, or any clinic endpoint) needs the clinic's
        // grant, consent and sharing, whatever the person bought. Refused: no request at all, and
        // the profile's schedule pauses. It never runs as a personal export.
        let endpoint = resolvedAPIDestination?.endpointURL.absoluteString
        let clinicBound = target == .apiEndpoint
            && clinicBoundSend(profileID, endpoint)
        let clinicAllowed: Bool
        if clinicBound {
            clinicAllowed = if let endpoint { await ClinicSponsorshipManager.shared.authorizeExport(endpoint: endpoint) }
                else { false }
            guard clinicAllowed else {
                if clinicGrantLapsed() {
                    // Only the renewal failed (no network): keep the schedule and the request, so a
                    // later wake-up renews the grant and sends the missed days.
                    diagnosticFields[.reason] = .text("retry")
                    logger.notice("Scheduled clinic export deferred — clinic access could not be renewed yet")
                    return scheduledFailureResult(dates: dates, reason: .apiUploadFailed,
                        message: String(localized: "Your clinic could not be reached. Try again later."))
                }
                if let profileID { scheduledEntryStore.update(profileID: profileID) { $0.isEnabled = false } }
                diagnosticFields[.reason] = .text("failure")
                logger.notice("Scheduled clinic export refused — clinic access, consent or sharing missing")
                return scheduledFailureResult(dates: dates, reason: .unknown,
                    message: Self.clinicSendRefusedMessage, wasCancelled: true)
            }
        } else {
            clinicAllowed = false
        }
        let access: ScheduledExportAccessDecision = clinicAllowed
            ? .allowed : await scheduledExportQuotaAccess(quotaJobID)
        switch access {
        case .allowed:
            break
        case .limitReached:
            diagnosticFields[.reason] = .text("failure")
            logger.notice("Scheduled export skipped — free export limit reached (\(self.scheduledExportAccessDiagnostic(), privacy: .public))")
            return scheduledFailureResult(
                dates: dates,
                reason: .unknown,
                message: Self.exportLimitReachedMessage
            )
        case .entitlementUnresolved:
            // Never report the free limit for an unconfirmed entitlement: a paid
            // owner's StoreKit state can be unreadable in a locked background
            // launch. Preserve the request like a locked-device read so it
            // retries and the person gets the "tap to export" prompt instead.
            // No quota is recorded: only a successful run is counted.
            diagnosticFields[.reason] = .text("retry")
            logger.notice("Scheduled export deferred — entitlement could not be confirmed (\(self.scheduledExportAccessDiagnostic(), privacy: .public))")
            return scheduledFailureResult(
                dates: dates,
                reason: .deviceLocked,
                message: Self.entitlementUnresolvedMessage
            )
        }

        let result: ExportOrchestrator.ExportResult
        if let scheduledTargetExportRunner {
            result = await scheduledTargetExportRunner(dates, target)
        } else if let scheduledPendingExportRunner {
            // Preserve older unit-test seams that only cared about dates.
            result = await scheduledPendingExportRunner(dates)
        } else {
            switch target {
            case .localIPhoneFolder:
                result = await performBackgroundExport(
                    dates: dates,
                    settingsSnapshot: settingsSnapshot,
                    originalRequestedDates: originalRequestedDates,
                    originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                    notificationOperationID: notificationOperationID
                )
            case .apiEndpoint:
                result = await performBackgroundAPIEndpointExport(
                    dates: dates,
                    settingsSnapshot: settingsSnapshot,
                    notificationOperationID: notificationOperationID,
                    destination: resolvedAPIDestination
                )
            case .googleDrive:
                result = await performBackgroundGoogleDriveExport(
                    dates: dates,
                    settingsSnapshot: settingsSnapshot,
                    destinationSnapshot: googleDriveDestinationSnapshot,
                    operationID: quotaJobID ?? UUID(),
                    notificationOperationID: notificationOperationID
                )
            case .agentDataGateway:
                result = await performBackgroundAgentDataGatewayExport(
                    dates: dates,
                    settingsSnapshot: settingsSnapshot,
                    notificationOperationID: notificationOperationID
                )
            case .connectedMac:
                result = await performBackgroundConnectedMacExport(
                    dates: dates,
                    settingsSnapshot: settingsSnapshot,
                    originalRequestedDates: originalRequestedDates,
                    originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                    quotaJobID: quotaJobID,
                    notificationOperationID: notificationOperationID
                )
            }
        }

        diagnosticFields[.reason] = .text(result.didCompleteAllRequestedDates ? "success" : (result.successCount > 0 ? "partial" : "failure"))
        DiagnosticRecorder.shared.record(.exportResult, fields: diagnosticFields)
        if clinicAllowed, let endpoint = resolvedAPIDestination?.endpointURL.absoluteString {
            // Daily connection: "Last sent" and the fixed "Sent to" / "Couldn't reach" notices.
            await ClinicSponsorshipManager.shared.recordClinicDelivery(
                endpoint: endpoint, succeeded: result.successCount > 0,
                foundNoData: result.successCount == 0 && !result.failedDateDetails.isEmpty
                    && result.failedDateDetails.allSatisfy { $0.reason == .noHealthData },
                missedLabResults: result.missedLabResults,
                // Someone who sends only lab results often has none in 90 days: nothing failed.
                notify: result.successCount > 0 || !result.didCompleteAllRequestedDates)
        }
        recordScheduledExportQuotaUseIfNeeded(for: result, jobID: quotaJobID)
        return result
    }

    @MainActor
    private func recordScheduledExportQuotaUseIfNeeded(
        for result: ExportOrchestrator.ExportResult,
        jobID: UUID?
    ) {
        guard result.successCount > 0 else {
            if let jobID { scheduledQuotaAccountingFailures.remove(jobID) }
            return
        }
        do {
            try scheduledExportQuotaRecorder(jobID)
            if let jobID { scheduledQuotaAccountingFailures.remove(jobID) }
        } catch {
            if let jobID { scheduledQuotaAccountingFailures.insert(jobID) }
            logger.error("Could not record scheduled export quota use: \(error.localizedDescription)")
        }
    }

    @MainActor
    private func performBackgroundGoogleDriveExport(
        dates: [Date],
        settingsSnapshot: ExportSettingsSnapshot?,
        destinationSnapshot: GoogleDriveDestinationSnapshot?,
        operationID: UUID,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        guard let service = GoogleDriveExportService.shared else {
            return scheduledFailureResult(
                dates: dates,
                reason: .unknown,
                message: GoogleDriveErrorID.configurationMissing.rawValue
            )
        }
        guard let destinationSnapshot else {
            return scheduledFailureResult(
                dates: dates,
                reason: .unknown,
                message: GoogleDriveErrorID.folderUnavailable.rawValue
            )
        }
        let snapshot = settingsSnapshot ?? ExportSettingsSnapshot.from(AdvancedExportSettings())
        return await service.export(
            operationID: operationID,
            profileID: nil,
            destinationSnapshot: destinationSnapshot,
            dates: dates,
            healthKitManager: .shared,
            settingsSnapshot: snapshot,
            externalIntegrations: ConnectedAppsFeature.isEnabled ? scheduledExternalIntegrations : nil,
            onProgress: { [weak self] processed, total, _ in
                self?.updateNotificationExportActivity(
                    operationID: notificationOperationID,
                    phase: .capturing,
                    processedDays: processed,
                    totalDays: total,
                    message: "Preparing Apple Health data for Google Drive…"
                )
            }
        )
    }

    @MainActor
    private func performBackgroundAPIEndpointExport(
        dates: [Date],
        settingsSnapshot: ExportSettingsSnapshot?,
        notificationOperationID: UUID?,
        destination: APIExportDestinationSnapshot?
    ) async -> ExportOrchestrator.ExportResult {
        let settings = settingsSnapshot?.makeAdvancedExportSettings() ?? AdvancedExportSettings()
        guard let destination else {
            return scheduledFailureResult(
                dates: dates,
                reason: .apiEndpointNotConfigured,
                message: APIExportClientError.invalidEndpoint.localizedDescription
            )
        }
        // API capture itself distinguishes new feature selection from saved grant authority.
        let externalIntegrations = scheduledExternalIntegrations

        logger.info("Starting scheduled API Endpoint export")
        return await APIEndpointExportRunner.export(
            dates: dates,
            healthKitManager: HealthKitManager.shared,
            settings: settings,
            destination: destination,
            externalIntegrations: externalIntegrations,
            onProgress: { [weak self] processed, total in
                self?.updateNotificationExportActivity(
                    operationID: notificationOperationID,
                    phase: .capturing,
                    processedDays: processed,
                    totalDays: total,
                    message: "Preparing Apple Health data for the API endpoint…"
                )
            }
        )
    }

    @MainActor
    private func performBackgroundAgentDataGatewayExport(
        dates: [Date],
        settingsSnapshot: ExportSettingsSnapshot?,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        let settings = settingsSnapshot?.makeAdvancedExportSettings() ?? AdvancedExportSettings()
        let gatewaySettings = AgentDataGatewaySettings()
        guard let destination = gatewaySettings.destinationSnapshot else {
            return scheduledFailureResult(
                dates: dates,
                reason: .apiEndpointNotConfigured,
                message: "Configure a valid Agent Data gateway endpoint before exporting."
            )
        }
        let externalIntegrations: ExternalIntegrationDailyRecordProviding? = ConnectedAppsFeature.isEnabled
            ? scheduledExternalIntegrations
            : nil

        logger.info("Starting scheduled Agent Data gateway export")
        let outcome = await AgentDataGatewayExportRunner.export(
            dates: dates,
            healthKitManager: HealthKitManager.shared,
            settings: settings,
            destination: destination,
            externalIntegrations: externalIntegrations,
            onProgress: { [weak self] phase in
                switch phase {
                case .materializing(_, let processed, let total):
                    self?.updateNotificationExportActivity(
                        operationID: notificationOperationID,
                        phase: .capturing,
                        processedDays: processed,
                        totalDays: total,
                        message: "Preparing export artifacts for the Agent Data gateway…"
                    )
                case .uploading(let processed, let total):
                    self?.updateNotificationExportActivity(
                        operationID: notificationOperationID,
                        phase: .transferring,
                        processedDays: processed,
                        totalDays: total,
                        message: "Uploading artifacts to the Agent Data gateway…"
                    )
                }
            }
        )
        return outcome.export
    }

    @MainActor
    private func performBackgroundConnectedMacExport(
        dates: [Date],
        settingsSnapshot: ExportSettingsSnapshot?,
        originalRequestedDates: [Date]?,
        originalCalendarTimeZoneIdentifier: String?,
        quotaJobID: UUID?,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        let sourceTimeZone = settingsSnapshot?.calendarTimeZoneIdentifier
            .flatMap(TimeZone.init(identifier:)) ?? .current
        var sourceCalendar = Calendar(identifier: .gregorian)
        sourceCalendar.timeZone = sourceTimeZone
        let normalizedDates = dates.map { sourceCalendar.startOfDay(for: $0) }.sorted()
        guard let startDate = normalizedDates.first,
              let endDate = normalizedDates.last else {
            return ExportOrchestrator.ExportResult(successCount: 0, totalCount: 0, failedDateDetails: [])
        }

        guard let syncService = scheduledSyncService else {
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: .unknown,
                message: "Open Health.md on iPhone before using scheduled Connected Mac exports."
            )
        }

        let settings = settingsSnapshot?.makeAdvancedExportSettings() ?? AdvancedExportSettings()
        guard syncService.canExportToConnectedMac(requiring: settings) else {
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: .unknown,
                message: syncService.macExportReadinessMessage(requiring: settings)
            )
        }

        guard syncService.remoteCapabilities?.supportsScheduledConnectedMacExports == true else {
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: .unknown,
                message: "Scheduled Connected Mac exports require an updated Mac with size-bounded streaming support."
            )
        }

        syncService.isSyncing = true
        // Reuse the pending scheduled request ID so a durable Connected Mac
        // completion can be reconciled and quota-accounted after an app restart.
        let jobID = quotaJobID ?? UUID()
        let dateFormatter = DateFormatter()
        dateFormatter.dateFormat = "yyyy-MM-dd"
        let providerTimeZone = settingsSnapshot?.calendarTimeZoneIdentifier
            .flatMap(TimeZone.init(identifier:))
            ?? settings.exportTimeZoneOverride
            ?? .current
        var providerCalendar = Calendar(identifier: .gregorian)
        providerCalendar.timeZone = providerTimeZone
        let externalRecordFetcher: MacExportJobBuilder.ExternalDailyRecordFetcher?
        if ConnectedAppsFeature.isEnabled,
           let scheduledExternalIntegrations,
           scheduledExternalIntegrations.connectedProviderCount > 0 {
            externalRecordFetcher = { date in
                await scheduledExternalIntegrations.fetchDailyRecords(
                    for: date,
                    calendar: providerCalendar
                )
            }
        } else {
            externalRecordFetcher = nil
        }

        scheduledExternalIntegrations?.beginExportAction()
        defer { scheduledExternalIntegrations?.endExportAction() }
        do {
            let captureContext = try HealthKitManager.shared.resolveSleepCaptureContext(settings: settings, timeZone: providerTimeZone)
            if let remote = syncService.remoteCapabilities,
               let negotiation = SyncPeerCapabilities.current(platform: .iOS)
                    .negotiateConnectedCorpusTransfer(with: remote) {
                return await awaitScheduledCorpusExport(
                    jobID: jobID,
                    startDate: startDate,
                    endDate: endDate,
                    requestedDates: normalizedDates,
                    originalRequestedDates: originalRequestedDates,
                    originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                    settings: settings,
                    settingsSnapshot: settingsSnapshot,
                    negotiation: negotiation,
                    externalRecordFetcher: externalRecordFetcher,
                    syncService: syncService,
                    notificationOperationID: notificationOperationID
                )
            }

            let job = try await HealthKitQueryExecutionController.withController {
                try await MacExportJobBuilder.build(
                jobID: jobID,
                sourceDeviceName: UIDevice.current.name,
                startDate: startDate,
                endDate: endDate,
                requestedDates: normalizedDates,
                rollupRequestedDates: originalRequestedDates,
                settings: settings,
                healthSubfolder: VaultManager.savedHealthSubfolder(),
                destinationDisplayName: syncService.macDestinationStatus?.destinationDisplayName,
                frozenSettingsSnapshot: settingsSnapshot,
                fetchHealthData: { date, detailPolicy in
                    try await HealthKitManager.shared.fetchHealthData(
                        for: date,
                        detailPolicy: detailPolicy,
                        metricSelection: settings.metricSelection,
                        timeZone: providerTimeZone,
                        captureContext: captureContext
                    )
                },
                fetchExternalDailyRecords: externalRecordFetcher,
                onProgress: { processed, total, date in
                    self.updateNotificationExportActivity(
                        operationID: notificationOperationID,
                        phase: .capturing,
                        processedDays: processed,
                        totalDays: total,
                        message: "Prepared \(processed) of \(total) days on iPhone."
                    )
                    syncService.send(.iphoneExportPreparationProgress(IPhoneExportPreparationProgress(
                        jobID: jobID,
                        processedDays: processed,
                        totalDays: total,
                        currentDate: date,
                        message: "Prepared \(processed) of \(total) days on iPhone."
                    )))
                }
                )
            }

            // Capture may suspend past discard; do not admit the newly built transfer afterward.
            try Task.checkCancellation()
            guard isScheduledRecoveryAuthorized(jobID: jobID) else { throw CancellationError() }
            guard syncService.canExportToConnectedMac(requiring: settings) else {
                syncService.isSyncing = false
                return scheduledFailureResult(
                    dates: normalizedDates,
                    reason: .unknown,
                    message: syncService.macExportReadinessMessage(requiring: settings)
                )
            }

            return await awaitScheduledMacExport(
                job: job,
                settings: settings,
                syncService: syncService,
                notificationOperationID: notificationOperationID
            )
        } catch is CancellationError {
            syncService.isSyncing = false
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: .unknown,
                message: "Scheduled Mac export was cancelled.",
                wasCancelled: true
            )
        } catch let error as HealthKitManager.HealthKitError {
            syncService.isSyncing = false
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: scheduledFailureReason(for: error),
                message: scheduledMessage(for: error)
            )
        } catch {
            syncService.isSyncing = false
            return scheduledFailureResult(
                dates: normalizedDates,
                reason: .healthKitError,
                message: error.localizedDescription
            )
        }
    }

    @MainActor
    private func awaitScheduledCorpusExport(
        jobID: UUID,
        startDate: Date,
        endDate: Date,
        requestedDates: [Date],
        originalRequestedDates: [Date]?,
        originalCalendarTimeZoneIdentifier: String?,
        settings: AdvancedExportSettings,
        settingsSnapshot: ExportSettingsSnapshot?,
        negotiation: ConnectedCorpusTransferNegotiation,
        externalRecordFetcher: MacExportJobBuilder.ExternalDailyRecordFetcher?,
        syncService: SyncService,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        await withCheckedContinuation { continuation in
            scheduledMacExportContexts[jobID] = ScheduledMacExportContext(
                dateRangeStart: startDate,
                dateRangeEnd: endDate,
                requestedDates: requestedDates,
                settings: settings,
                notificationOperationID: notificationOperationID,
                continuation: continuation
            )
            resetScheduledMacExportTimeout(jobID: jobID)
            scheduledMacExportTransferTasks[jobID] = Task { @MainActor [weak self, weak syncService] in
                guard let self, let syncService else { return }
                do {
                    try Task.checkCancellation()
                    guard self.isScheduledRecoveryAuthorized(jobID: jobID) else {
                        _ = self.completeScheduledMacExport(with: MacExportFailure(
                            jobID: jobID, reason: .cancelled,
                            message: "Scheduled recovery was invalidated."
                        ))
                        return
                    }
                    _ = try await IPhoneConnectedCorpusProducer.sendFileExport(
                        jobID: jobID,
                        startDate: startDate,
                        endDate: endDate,
                        requestedDates: requestedDates,
                        originalRequestedDates: originalRequestedDates,
                        originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                        settings: settings,
                        healthSubfolder: VaultManager.savedHealthSubfolder(),
                        destinationDisplayName: syncService.macDestinationStatus?.destinationDisplayName,
                        frozenSettingsSnapshot: settingsSnapshot,
                        negotiation: negotiation,
                        healthKitManager: HealthKitManager.shared,
                        externalRecordFetcher: externalRecordFetcher,
                        externalIntegrations: scheduledExternalIntegrations,
                        syncService: syncService,
                        origin: .scheduledIPhone,
                        progress: { update in
                            self.resetScheduledMacExportTimeout(jobID: jobID)
                            let activityPhase: NotificationExportActivityTracker.Phase
                            switch update.phase {
                            case .preparing, .prepared:
                                activityPhase = .capturing
                            case .transferring, .finalizing:
                                activityPhase = .transferring
                            }
                            self.updateNotificationExportActivity(
                                operationID: notificationOperationID,
                                phase: activityPhase,
                                processedDays: update.preparedDays,
                                totalDays: update.totalDays,
                                message: update.message
                            )
                            syncService.send(.iphoneExportPreparationProgress(IPhoneExportPreparationProgress(
                                jobID: jobID,
                                processedDays: update.preparedDays,
                                totalDays: update.totalDays,
                                currentDate: update.activeDate,
                                message: update.message
                            )))
                        }
                    )
                } catch is CancellationError {
                    // The result/timeout path owns continuation completion.
                } catch let error as ConnectedCorpusDurableSender.DurableSenderError {
                    if case .paused = error {
                        // Durable v2 jobs remain journaled and resume after the
                        // same Mac reconnects or the iPhone app relaunches.
                        return
                    }
                    _ = self.completeScheduledMacExport(with: MacExportFailure(
                        jobID: jobID,
                        reason: .payloadDecodeFailure,
                        message: "Durable scheduled Mac export failed.",
                        underlyingError: error.localizedDescription
                    ))
                } catch {
                    _ = self.completeScheduledMacExport(with: MacExportFailure(
                        jobID: jobID,
                        reason: .payloadDecodeFailure,
                        message: "Partitioned scheduled Mac export failed.",
                        underlyingError: error.localizedDescription
                    ))
                }
            }
        }
    }

    @MainActor
    private func awaitScheduledMacExport(
        job: MacExportJob,
        settings: AdvancedExportSettings,
        syncService: SyncService,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        await withCheckedContinuation { continuation in
            scheduledMacExportContexts[job.jobID] = ScheduledMacExportContext(
                dateRangeStart: job.dateRangeStart,
                dateRangeEnd: job.dateRangeEnd,
                requestedDates: job.requestedDates
                    ?? {
                        var calendar = Calendar(identifier: .gregorian)
                        calendar.timeZone = job.settingsSnapshot.calendarTimeZoneIdentifier
                            .flatMap(TimeZone.init(identifier:)) ?? .gmt
                        return ExportOrchestrator.dateRange(
                            from: job.dateRangeStart,
                            to: job.dateRangeEnd,
                            calendar: calendar
                        )
                    }(),
                settings: settings,
                notificationOperationID: notificationOperationID,
                continuation: continuation
            )
            resetScheduledMacExportTimeout(jobID: job.jobID)

            scheduledMacExportTransferTasks[job.jobID] = Task { @MainActor [weak self, weak syncService] in
                guard let self, let syncService else { return }
                do {
                    try Task.checkCancellation()
                    guard self.isScheduledRecoveryAuthorized(jobID: job.jobID) else {
                        _ = self.completeScheduledMacExport(with: MacExportFailure(
                            jobID: job.jobID, reason: .cancelled,
                            message: "Scheduled recovery was invalidated."
                        ))
                        return
                    }
                    let preparedFile = try ConnectedTransferFile.encode(job)
                    defer { preparedFile.remove() }
                    guard self.scheduledMacExportContexts[job.jobID] != nil else { return }
                    let transferResult = await syncService.sendConnectedTransfer(
                        preparedFile,
                        manifest: ConnectedTransferManifest(
                            kind: .macExportJobV1,
                            jobID: job.jobID,
                            payloadSchemaVersion: 1
                        ),
                        onValidatedProgress: { [weak self] _, _ in
                            self?.resetScheduledMacExportTimeout(jobID: job.jobID)
                        }
                    )
                    if case .failure(let abort) = transferResult {
                        _ = self.handleScheduledConnectedTransferAbort(abort)
                    }
                } catch is CancellationError {
                    // The cancellation/result path owns continuation completion.
                } catch {
                    _ = self.completeScheduledMacExport(with: MacExportFailure(
                        jobID: job.jobID,
                        reason: .payloadDecodeFailure,
                        message: "Could not encode the scheduled Mac export for streaming.",
                        underlyingError: error.localizedDescription
                    ))
                }
            }
        }
    }

    @MainActor private func requestScheduledMacExportCancellation(operationID: UUID) {
        let jobIDs = scheduledMacExportContexts.compactMap { jobID, context in
            context.notificationOperationID == operationID ? jobID : nil
        }

        for jobID in jobIDs {
            scheduledMacExportTimeoutTasks.removeValue(forKey: jobID)?.cancel()
            scheduledMacExportTransferTasks[jobID]?.cancel()
            scheduledSyncService?.send(.macExportCancel(jobID: jobID))

            // Keep the continuation alive briefly so an exact Mac cancellation
            // result can preserve already-completed dates before the fallback
            // conservatively queues the full unresolved range.
            let cancellationGrace = min(20, max(scheduledMacExportTimeout, 0.05))
            scheduledMacExportTimeoutTasks[jobID] = Task { [weak self] in
                do {
                    try await Task.sleep(
                        nanoseconds: UInt64(cancellationGrace * 1_000_000_000)
                    )
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                self?.completeScheduledMacExportCancellationGraceExpired(jobID: jobID)
            }
        }
    }

    @MainActor private func completeScheduledMacExportCancellationGraceExpired(jobID: UUID) {
        _ = completeScheduledMacExport(with: MacExportFailure(
            jobID: jobID,
            reason: .cancelled,
            message: "Scheduled Mac export was cancelled."
        ))
    }

    @MainActor func handleScheduledMacExportProgress(_ progress: MacExportProgress) {
        guard let context = scheduledMacExportContexts[progress.jobID] else { return }
        resetScheduledMacExportTimeout(jobID: progress.jobID)
        updateNotificationExportActivity(
            operationID: context.notificationOperationID,
            phase: .transferring,
            processedDays: 0,
            totalDays: 0,
            message: progress.message
        )
    }

    @discardableResult
    @MainActor func handleScheduledConnectedTransferAbort(_ abort: ConnectedTransferAbort) -> Bool {
        guard let jobID = abort.jobID,
              scheduledMacExportContexts[jobID] != nil else { return false }
        return completeScheduledMacExport(with: MacExportFailure(
            jobID: jobID,
            reason: abort.reason == .cancelled ? .cancelled : .payloadDecodeFailure,
            message: abort.message
        ))
    }

    @discardableResult
    @MainActor func completeScheduledMacExport(with payload: MacExportResultPayload) -> Bool {
        guard payload.hasConsistentFileAccounting else { return false }
        guard let context = scheduledMacExportContexts.removeValue(forKey: payload.jobID) else {
            return false
        }
        scheduledMacExportTimeoutTasks.removeValue(forKey: payload.jobID)?.cancel()
        scheduledMacExportTransferTasks.removeValue(forKey: payload.jobID)?.cancel()
        scheduledSyncService?.isSyncing = false
        guard isValidScheduledMacExportResult(payload, requestedDates: context.requestedDates) else {
            context.continuation.resume(returning: scheduledFailureResult(
                dates: context.requestedDates,
                reason: .unknown,
                message: "The Mac returned inconsistent completion dates or counters."
            ))
            return true
        }
        context.continuation.resume(returning: scheduledMacExportResult(from: payload, settings: context.settings))
        return true
    }

    /// Reconciles a durable scheduled Mac result delivered after the in-memory
    /// continuation was lost to app termination. New scheduled transports use
    /// the pending request ID as their wire job ID, making this exact and safe
    /// to replay.
    @discardableResult
    @MainActor func completeRecoveredScheduledMacExport(
        with payload: MacExportResultPayload
    ) async -> Bool {
        guard payload.hasConsistentFileAccounting else { return false }
        let request: PendingExportRequest
        do {
            guard let storedRequest = try pendingExportStore.loadAll().first(where: {
                $0.id == payload.jobID
                    && $0.source == .scheduled
                    && scheduledTarget(for: $0) == .connectedMac
            }) else { return false }
            request = storedRequest
        } catch {
            logger.error("Could not load a recovered scheduled Mac export: \(error.localizedDescription)")
            return false
        }

        guard isValidScheduledMacExportResult(payload, requestedDates: request.dates) else {
            logger.error("Recovered scheduled Mac export returned inconsistent completion data")
            return false
        }

        let settings = request.settingsSnapshot?.makeAdvancedExportSettings()
            ?? AdvancedExportSettings()
        let result = scheduledMacExportResult(from: payload, settings: settings)
        recordScheduledExportQuotaUseIfNeeded(for: result, jobID: request.id)

        let range = scheduledExportHistoryRange(for: request)
        await processAutomaticScheduledExportResult(
            result,
            pendingRequest: request,
            target: .connectedMac,
            dateRangeStart: range.start,
            dateRangeEnd: range.end,
            fallbackDaysToExport: range.totalCount,
            scheduledFireDate: request.scheduledFireDate ?? now()
        )
        return true
    }

    @discardableResult
    @MainActor func completeRecoveredScheduledMacExport(
        with failure: MacExportFailure
    ) async -> Bool {
        guard let jobID = failure.jobID else { return false }
        let request: PendingExportRequest
        do {
            guard let storedRequest = try pendingExportStore.loadAll().first(where: {
                $0.id == jobID
                    && $0.source == .scheduled
                    && scheduledTarget(for: $0) == .connectedMac
            }) else { return false }
            request = storedRequest
        } catch {
            logger.error("Could not load a rejected recovered Mac export: \(error.localizedDescription)")
            return false
        }

        let settings = request.settingsSnapshot?.makeAdvancedExportSettings()
            ?? AdvancedExportSettings()
        let result = scheduledMacFailureResult(
            failure,
            dateRangeStart: request.dates.first ?? request.scheduledFireDate ?? now(),
            dateRangeEnd: request.dates.last ?? request.scheduledFireDate ?? now(),
            settings: settings
        )
        let range = scheduledExportHistoryRange(for: request)
        await processAutomaticScheduledExportResult(
            result,
            pendingRequest: request,
            target: .connectedMac,
            dateRangeStart: range.start,
            dateRangeEnd: range.end,
            fallbackDaysToExport: range.totalCount,
            scheduledFireDate: request.scheduledFireDate ?? now()
        )
        return true
    }

    @discardableResult
    @MainActor func completeScheduledMacExport(with failure: MacExportFailure) -> Bool {
        guard let jobID = failure.jobID,
              let context = scheduledMacExportContexts.removeValue(forKey: jobID) else {
            return false
        }
        scheduledMacExportTimeoutTasks.removeValue(forKey: jobID)?.cancel()
        scheduledMacExportTransferTasks.removeValue(forKey: jobID)?.cancel()
        scheduledSyncService?.isSyncing = false
        context.continuation.resume(returning: scheduledMacFailureResult(
            failure,
            dateRangeStart: context.dateRangeStart,
            dateRangeEnd: context.dateRangeEnd,
            settings: context.settings
        ))
        return true
    }

    @MainActor private func resetScheduledMacExportTimeout(jobID: UUID) {
        guard scheduledMacExportContexts[jobID] != nil else { return }
        scheduledMacExportTimeoutTasks.removeValue(forKey: jobID)?.cancel()
        guard scheduledMacExportTimeout > 0 else { return }
        let timeout = scheduledMacExportTimeout
        scheduledMacExportTimeoutTasks[jobID] = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            self?.completeScheduledMacExportTimedOut(jobID: jobID)
        }
    }

    @MainActor private func completeScheduledMacExportTimedOut(jobID: UUID) {
        guard scheduledMacExportContexts[jobID] != nil else { return }
        scheduledMacExportTimeoutTasks.removeValue(forKey: jobID)?.cancel()
        if let journal = IPhoneCorpusExportRecoveryManager.shared.journal(jobID: jobID),
           !journal.state.isTerminal,
           let context = scheduledMacExportContexts.removeValue(forKey: jobID) {
            // A scheduler deadline ends this invocation's wait, not the durable
            // export. Removing a Task handle does not cancel its producer.
            _ = scheduledMacExportTransferTasks.removeValue(forKey: jobID)
            scheduledSyncService?.isSyncing = false
            context.continuation.resume(returning: scheduledFailureResult(
                dates: context.requestedDates,
                reason: .unknown,
                message: "Scheduled export paused and will resume when the same Mac reconnects."
            ))
            return
        }
        // Cancelling the producer makes it send the stable corpus-session cancel.
        // Keep the context briefly so the Mac's exact durable-date cancellation
        // result can win over a conservative whole-range timeout result.
        scheduledMacExportTransferTasks.removeValue(forKey: jobID)?.cancel()
        scheduledSyncService?.isSyncing = false
        let cancellationGrace = min(20, max(scheduledMacExportTimeout, 0.05))
        scheduledMacExportTimeoutTasks[jobID] = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: UInt64(cancellationGrace * 1_000_000_000))
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            await MainActor.run {
                self?.completeScheduledMacExportTimeoutGraceExpired(jobID: jobID)
            }
        }
    }

    @MainActor private func completeScheduledMacExportTimeoutGraceExpired(jobID: UUID) {
        guard let context = scheduledMacExportContexts.removeValue(forKey: jobID) else { return }
        scheduledMacExportTimeoutTasks.removeValue(forKey: jobID)?.cancel()
        scheduledSyncService?.isSyncing = false
        context.continuation.resume(returning: scheduledFailureResult(
            dates: context.requestedDates,
            reason: .unknown,
            message: "Timed out waiting for the Mac to finish the scheduled export."
        ))
    }

    private func isValidScheduledMacExportResult(
        _ payload: MacExportResultPayload,
        requestedDates: [Date]
    ) -> Bool {
        let dailyNoteActions = payload.dailyNoteUpdateCount.addingReportingOverflow(
            payload.dailyNoteSkipCount
        )
        guard payload.hasConsistentFileAccounting,
              !dailyNoteActions.overflow,
              payload.totalCount == requestedDates.count,
              payload.successCount >= 0,
              payload.successCount <= payload.totalCount,
              payload.formatsPerDate >= 0,
              payload.totalFilesWritten >= 0,
              payload.externalRecordFileCount >= 0,
              payload.dailyNoteUpdateCount >= 0,
              payload.dailyNoteUpdateCount <= payload.totalCount,
              payload.dailyNoteSkipCount >= 0,
              payload.dailyNoteSkipCount <= payload.totalCount,
              dailyNoteActions.partialValue <= payload.totalCount,
              let completedDates = payload.completedDates,
              Set(completedDates).count == completedDates.count else {
            return false
        }
        let requested = Set(requestedDates)
        guard completedDates.allSatisfy(requested.contains),
              dailyNoteActions.partialValue <= completedDates.count else {
            return false
        }
        if payload.status == .success && completedDates.count != requested.count {
            return false
        }
        return true
    }

    private func scheduledMacExportResult(
        from payload: MacExportResultPayload,
        settings _: AdvancedExportSettings
    ) -> ExportOrchestrator.ExportResult {
        ExportOrchestrator.ExportResult(macExportPayload: payload)
    }

    private func scheduledMacFailureResult(
        _ failure: MacExportFailure,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        settings: AdvancedExportSettings
    ) -> ExportOrchestrator.ExportResult {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = settings.exportTimeZoneOverride ?? .gmt
        let dates = ExportOrchestrator.dateRange(
            from: dateRangeStart,
            to: dateRangeEnd,
            calendar: calendar
        )
        let fallbackDates = dates.isEmpty ? [dateRangeStart] : dates
        let reason = scheduledFailureReason(for: failure.reason)
        return ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: max(fallbackDates.count, 1),
            failedDateDetails: fallbackDates.map {
                FailedDateDetail(
                    date: $0,
                    reason: reason,
                    errorDetails: failure.underlyingError ?? failure.message
                )
            },
            formatsPerDate: settings.looseFormatsPerDate,
            wasCancelled: failure.reason == .cancelled
        )
    }

    private func scheduledFailureResult(
        dates: [Date],
        reason: ExportFailureReason,
        message: String,
        formatsPerDate: Int = 0,
        wasCancelled: Bool = false
    ) -> ExportOrchestrator.ExportResult {
        let failedDates = dates.isEmpty ? [Date()] : dates
        return ExportOrchestrator.ExportResult(
            successCount: 0,
            totalCount: dates.count,
            failedDateDetails: failedDates.map {
                FailedDateDetail(date: $0, reason: reason, errorDetails: message)
            },
            formatsPerDate: formatsPerDate,
            wasCancelled: wasCancelled
        )
    }

    private func scheduledFailureReason(for error: HealthKitManager.HealthKitError) -> ExportFailureReason {
        switch error {
        case .dataProtectedWhileLocked:
            return .deviceLocked
        case .notAuthorized, .dataNotAvailable, .medicationAuthorizationUnsupported,
             .visionAuthorizationUnsupported:
            return .healthKitError
        }
    }

    private func scheduledMessage(for error: HealthKitManager.HealthKitError) -> String {
        switch error {
        case .dataProtectedWhileLocked:
            return "Health data is protected while the iPhone is locked. Unlock iPhone and try again."
        case .notAuthorized:
            return "HealthKit access has not been granted on iPhone."
        case .dataNotAvailable:
            return "HealthKit data is not available on this device."
        case .medicationAuthorizationUnsupported:
            return "Medication authorization is not supported on this device."
        case .visionAuthorizationUnsupported:
            return "Vision prescription authorization is not supported on this device."
        }
    }

    private func scheduledFailureReason(for reason: MacExportFailureReason) -> ExportFailureReason {
        switch reason {
        case .noMacFolderSelected:
            return .noVaultSelected
        case .macFolderAccessDenied:
            return .accessDenied
        case .noHealthRecordsReceived:
            return .noHealthData
        case .noFormatsSelected, .payloadDecodeFailure, .exportWriteFailure:
            return .fileWriteError
        case .incompatibleProtocol, .macBusy, .cancelled:
            return .unknown
        }
    }

    /// Unlike `performCatchUpExportIfNeeded`, this always runs the full
    /// scheduled export window (yesterday for daily, last 7 days for weekly)
    /// rather than short-circuiting on `lastExportDate` — the user explicitly
    /// asked for an export, so honor that intent.
    @MainActor private func performScheduledNotificationTriggeredExport(pendingRequestID: PendingExportRequest.ID? = nil) async {
        guard schedule.isEnabled || hasEnabledProfileEntries else {
            logger.info("Schedule disabled, skipping notification-triggered export")
            notificationExportResult = NotificationExportResult(
                status: .failure(reason: String(localized: "Scheduling is disabled", comment: "Error message when scheduling is disabled")),
                timestamp: now()
            )
            return
        }
        guard schedule.isEnabled else {
            // Profile entries own scheduling: honor the tap with due profile
            // work instead of the legacy window math.
            logger.info("Notification-triggered export running due profile occurrences (legacy schedule off)")
            await runDueProfileOccurrences()
            return
        }

        let calendar = Calendar.current
        let currentDate = now()
        let pendingRequest = loadPendingScheduledExportRequest(id: pendingRequestID)
        let dates = pendingRequest?.dates ?? ScheduleDateMath.scheduledExportDates(
            schedule: schedule,
            fireDate: currentDate,
            calendar: calendar
        )
        let fallbackDate = calendar.startOfDay(
            for: calendar.date(byAdding: .day, value: -1, to: currentDate) ?? currentDate
        )
        let startDate = dates.first ?? fallbackDate
        let endDate = dates.last ?? fallbackDate
        let target = scheduledTarget(for: pendingRequest)
        let targetLabel = scheduledTargetLabel(for: target)
        let notificationOperationID = pendingRequest?.id ?? UUID()

        beginNotificationExportActivity(
            operationID: notificationOperationID,
            source: .scheduled,
            dates: dates,
            target: target
        )
        cancelPendingExportFallbackNotification(for: pendingRequest)
        let result = await runCancellableNotificationExport(
            operationID: notificationOperationID
        ) {
            await self.runScheduledExport(
                dates: dates,
                target: target,
                settingsSnapshot: pendingRequest?.settingsSnapshot,
                originalRequestedDates: pendingRequest?.originalRequestedDates,
                originalCalendarTimeZoneIdentifier: pendingRequest?.originalCalendarTimeZoneIdentifier,
                quotaJobID: notificationOperationID,
                notificationOperationID: notificationOperationID,
                expectedRequest: pendingRequest
            )
        }
        let completion = await completePendingScheduledExport(pendingRequest, result: result)
        let didCompleteRequest = (completion == .clearedAfterSuccess
            || (pendingRequest == nil && result.didCompleteAllRequestedDates))
            && (pendingRequest.map(canRecordScheduledProgress) ?? schedule.isEnabled)

        if didCompleteRequest {
            var updatedSchedule = schedule
            updatedSchedule.updateLastExport(at: pendingRequest?.scheduledFireDate ?? currentDate)
            schedule = updatedSchedule
        }

        if result.totalCount > 0 {
            let shouldRecordResult = result.successCount > 0
                || result.dailyNoteSkipCount > 0
                || !result.wasCancelled
            if !isExportLimitResult(result), shouldRecordResult {
                ExportOrchestrator.recordResult(
                    result, source: .scheduled,
                    dateRangeStart: startDate, dateRangeEnd: endDate,
                    targetLabel: targetLabel,
                    exportTarget: target,
                    idempotencyKey: target == .googleDrive ? pendingRequest?.id : nil,
                    appleExportEnginePin: pendingRequest?.settingsSnapshot?.appleExportEnginePin
                )
            }
            notificationExportResult = makeNotificationExportResult(
                from: result,
                operationID: notificationOperationID
            )
        } else {
            notificationExportResult = NotificationExportResult(
                status: .noExportNeeded,
                timestamp: now(),
                operationID: notificationOperationID
            )
        }
    }

    /// Runs a scheduled export and posts a user-visible UNNotification with
    /// the result. Used by the server-driven silent-push handler, which
    /// fires while the app is backgrounded — the in-app `notificationExportResult`
    /// alert is invisible at that moment, so we mirror the BG-task path's
    /// notification posting behavior here instead.
    @MainActor func performSilentPushExport(fireDate: Date? = nil, kind: ScheduledExportKind = .completedDay) async {
        guard schedule.isEnabled || hasEnabledProfileEntries else {
            logger.info("Silent push received but scheduling is disabled")
            return
        }
        // Dual-mode: wake entry evaluation first so an enabled legacy schedule
        // does not starve profile occurrences (and vice versa), then fall
        // through to the legacy occurrence handling below.
        if hasEnabledProfileEntries {
            await runDueProfileOccurrencesToCompletion()
        }
        guard schedule.isEnabled else { return }
        if schedule.frequency == .custom, kind == .completedDay, fireDate == nil {
            logger.info("Custom schedule push skipped: missing fire date")
            return
        }

        let currentDate = now()
        guard let resolvedFireDate = fireDate
            ?? ScheduleDateMath.latestScheduledOccurrenceDate(schedule: schedule, kind: kind, now: currentDate)
        else {
            logger.info("Silent push skipped: no scheduled occurrence")
            return
        }

        guard ScheduleDateMath.shouldRunScheduledOccurrence(
            schedule: schedule,
            kind: kind,
            fireDate: resolvedFireDate,
            now: currentDate
        ) else {
            logger.info("Silent push skipped: scheduled occurrence is not due")
            return
        }

        guard beginScheduledOccurrenceExport(fireDate: resolvedFireDate) else { return }
        defer { finishScheduledOccurrenceExport(fireDate: resolvedFireDate) }
        let endBackgroundTime = beginBackgroundTime()
        defer { endBackgroundTime() }

        let pendingRequest = await preparePendingScheduledExport(fireDate: resolvedFireDate, kind: kind)
        guard pendingRequest != nil else { return }
        let range = pendingRequest.map(scheduledExportHistoryRange) ?? fallbackScheduledExportHistoryRange(kind: kind)
        let dates = pendingRequest?.dates ?? fallbackScheduledExportDates(kind: kind)
        let target = scheduledTarget(for: pendingRequest)
        await armInterruptedRunReminder(for: pendingRequest)
        let result = await runScheduledExport(
            dates: dates,
            target: target,
            settingsSnapshot: pendingRequest?.settingsSnapshot,
            originalRequestedDates: pendingRequest?.originalRequestedDates,
            originalCalendarTimeZoneIdentifier: pendingRequest?.originalCalendarTimeZoneIdentifier,
            quotaJobID: pendingRequest?.id,
            expectedRequest: pendingRequest
        )

        await processAutomaticScheduledExportResult(
            result,
            pendingRequest: pendingRequest,
            target: target,
            dateRangeStart: range.start,
            dateRangeEnd: range.end,
            fallbackDaysToExport: range.totalCount,
            scheduledFireDate: resolvedFireDate
        )
    }

    /// Checks for and exports any missed days since last export
    /// Call this when the app becomes active
    @MainActor func performCatchUpExportIfNeeded() async {
        guard schedule.isEnabled || hasEnabledProfileEntries else {
            logger.info("Scheduling disabled, skipping catch-up")
            return
        }
        if hasEnabledProfileEntries {
            // The app-active drain already handles persisted recovery. Only
            // discover unqueued occurrences here, rather than retrying a
            // just-failed drain or bypassing a deferred Connected Mac target.
            await runDueProfileOccurrences(skippingPendingRecovery: true)
        }
        if schedule.isEnabled {
            _ = await performCatchUpExportInternal()
        }
    }

    /// Internal method that performs catch-up export and returns result for UI display
    @MainActor private func performCatchUpExportInternal() async -> NotificationExportResult {
        let currentDate = now()
        if schedule.target == .connectedMac, !scheduledConnectedMacHandshakeComplete {
            logger.info("Catch-up deferred until the Connected Mac handshake completes")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        guard let fireDate = ScheduleDateMath.latestScheduledOccurrenceDate(
            schedule: schedule,
            now: currentDate
        ) else {
            logger.info("Catch-up skipped: no scheduled occurrence")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        guard ScheduleDateMath.shouldRunScheduledOccurrence(
            schedule: schedule,
            fireDate: fireDate,
            now: currentDate
        ) else {
            logger.info("Catch-up skipped: scheduled occurrence is not due")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        do {
            let alreadyPending = try pendingExportStore.loadAll().contains { request in
                request.source == .scheduled
                    && request.profileID == nil
                    && request.scheduledFireDate == fireDate
                    && request.scheduledKind == .completedDay
            }
            if alreadyPending {
                logger.info("Catch-up skipped: unresolved dates for this occurrence are already pending")
                return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
            }
        } catch {
            logger.error("Catch-up could not inspect pending work: \(error.localizedDescription)")
            return NotificationExportResult(
                status: .failure(reason: "Could not inspect pending scheduled exports"),
                timestamp: currentDate
            )
        }

        guard beginScheduledOccurrenceExport(fireDate: fireDate) else {
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }
        defer { finishScheduledOccurrenceExport(fireDate: fireDate) }

        let calendar = Calendar.current
        let eligibleDates = ScheduleDateMath.scheduledExportDates(
            schedule: schedule,
            fireDate: fireDate,
            calendar: calendar
        )
        guard let oldestDateToExport = eligibleDates.first,
              let newestDateToExport = eligibleDates.last else {
            logger.info("Catch-up check: No eligible export dates")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        // Check what dates are missing. lastExportDate is when the export RAN,
        // but exports are for the previous day's data.
        let lastExportedDataDay: Date
        if let lastExport = schedule.lastExportDate {
            let exportRunDay = calendar.startOfDay(for: lastExport)
            lastExportedDataDay = calendar.date(byAdding: .day, value: -1, to: exportRunDay)!
        } else {
            // Never exported, start from the beginning of the current eligible window.
            lastExportedDataDay = calendar.date(byAdding: .day, value: -1, to: oldestDateToExport)!
        }

        if lastExportedDataDay >= newestDateToExport {
            logger.info("Catch-up check: No missed exports")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        // Calculate missed dates within the current eligible scheduled window.
        var missedDates: [Date] = []
        let dayAfterLastExport = calendar.date(byAdding: .day, value: 1, to: lastExportedDataDay)!
        var checkDate = max(dayAfterLastExport, oldestDateToExport)

        while checkDate <= newestDateToExport {
            missedDates.append(checkDate)
            checkDate = calendar.date(byAdding: .day, value: 1, to: checkDate)!
        }

        guard !missedDates.isEmpty else {
            logger.info("Catch-up check: No dates to export")
            return NotificationExportResult(status: .noExportNeeded, timestamp: currentDate)
        }

        logger.info("Catch-up: Found \(missedDates.count) missed date(s) to export")

        // Persist the exact catch-up range before writing. A partial result is
        // reconciled to residual dates by ScheduledExportCoordinator, so a
        // later app-active drain cannot append successful local days again.
        let target = schedule.target
        let pendingRequest = PendingExportRequest(
            dates: missedDates,
            source: .scheduled,
            scheduledFireDate: fireDate,
            scheduledKind: .completedDay,
            createdAt: currentDate,
            notificationMetadata: ["notification": ExportNotificationType.pendingExport.rawValue],
            exportTarget: target,
            settingsSnapshot: await makeSettingsSnapshotForNewScheduledOperation(target: target),
            scheduleEnabledAt: schedule.enabledAt,
            apiDestinationIdentity: target == .apiEndpoint ? apiIdentity(for: nil) : nil,
            calendar: calendar
        )
        do {
            try pendingExportStore.upsert(pendingRequest)
        } catch {
            logger.error("Catch-up could not persist pending work: \(error.localizedDescription)")
            return NotificationExportResult(
                status: .failure(reason: "Could not save pending scheduled export"),
                timestamp: currentDate
            )
        }

        let result = await runScheduledExport(
            dates: pendingRequest.dates,
            target: target,
            settingsSnapshot: pendingRequest.settingsSnapshot,
            originalRequestedDates: pendingRequest.originalRequestedDates,
            originalCalendarTimeZoneIdentifier: pendingRequest.originalCalendarTimeZoneIdentifier,
            quotaJobID: pendingRequest.id,
            expectedRequest: pendingRequest
        )
        let completion = await completePendingScheduledExport(pendingRequest, result: result)
        processPendingScheduledExportResult(
            result,
            request: pendingRequest,
            target: target,
            completion: completion
        )
        logger.info("Catch-up export completed: \(result.successCount)/\(result.totalCount) days")
        return makeNotificationExportResult(from: result)
    }

    /// Performs export for specific missed dates using shared ExportOrchestrator
    private func performCatchUpExport(for dates: [Date]) async -> ExportOrchestrator.ExportResult {
        let healthKitManager = HealthKitManager.shared
        let vaultManager = VaultManager()
        let advancedSettings = AdvancedExportSettings()

        vaultManager.refreshVaultAccess()
        if vaultManager.requiresVaultReselection {
            return scheduledFailureResult(
                dates: dates,
                reason: .accessDenied,
                message: VaultManager.destinationChangedMessage,
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }
        guard vaultManager.hasVaultAccess else {
            let reason: ExportFailureReason = vaultManager.hasSavedVaultFolder ? .accessDenied : .noVaultSelected
            return ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: reason) },
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }

        guard let accessLease = vaultManager.beginVaultAccess() else {
            return ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .accessDenied) },
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }
        defer { accessLease.stop() }

        return await ExportOrchestrator.exportDatesBackground(
            dates,
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: advancedSettings,
            externalIntegrations: scheduledExternalIntegrations
        )
    }

    // MARK: - Background Task Execution

    /// Handles background task execution
    // MARK: - Phase 3 profile scheduling runtime

    /// True when any scheduled entry is enabled; background triggers use the
    /// per-profile evaluator instead of the legacy single schedule.
    @MainActor var hasEnabledProfileEntries: Bool {
        !scheduledEntryStore.enabledEntries().isEmpty
    }

    /// Production destination adoption: writes the profile's folder binding
    /// into the persisted vault keys (a fresh `VaultManager()` resolves them
    /// during the run). API endpoints are resolved directly into immutable values.
    /// Nil adopts the active profile's folder destination,
    /// restoring the state the UI expects after a profile run.
    @MainActor private static func defaultAdoptProfileDestinations(_ profile: ExportProfile?) {
        let destinationStore = ProfileDestinationStore()
        if let bindingID = profile?.folderVaultID {
            VaultManager().adoptPersistedVault(
                destinationID: bindingID,
                from: destinationStore
            )
        }
        // API destinations are resolved as immutable values, never adopted into global
        // URL/Keychain settings. Concurrent profiles cannot redirect each other's uploads.
        if let profile,
           let gatewayID = destinationStore.agentDataGatewayBinding(profileID: profile.id),
           let gateway = destinationStore.agentDataGateway(id: gatewayID) {
            let gatewaySettings = AgentDataGatewaySettings()
            gatewaySettings.endpointURLString = gateway.endpointURLString
        }
    }

    /// Per-profile occurrence in-flight key. Unlike the legacy fire-minute
    /// key, this includes the profile so two profiles at the same minute run
    /// independently.
    @MainActor private func profileOccurrenceKey(
        profileID: UUID,
        kind: ScheduledExportKind,
        fireDate: Date
    ) -> String {
        let minute = scheduledOccurrenceKey(for: fireDate).timeIntervalSince1970
        return "\(profileID.uuidString)|\(kind.rawValue)|\(Int(minute))"
    }

    /// Evaluates every enabled entry and runs each due occurrence. The
    /// coalesced wake-up's single decision point: one BGTask wake-up or
    /// HealthKit delivery calls this. Local-folder runs serialize on the
    /// folder gate (persisted vault state is global); all other targets run
    /// concurrently.
    @MainActor func runDueProfileOccurrences(skippingPendingRecovery: Bool = false) async {
        // Restore the next wake-up even when opening the app before a due
        // occurrence. Local notifications are one-shot and may need re-arming
        // after a relaunch or reboot without another schedule-editor save.
        // Preserve attempted recovery and already-armed request identities.
        defer {
            if systemSideEffectsEnabled, !TestMode.isUITesting {
                scheduleBackgroundTask(cancelPendingFallbacks: false)
            }
        }
        var due = scheduledEntryStore.dueOccurrences(now: now())
        if skippingPendingRecovery {
            do {
                let pending = try pendingExportStore.loadAll()
                due.removeAll { occurrence in
                    pending.contains { request in
                        request.source == .scheduled
                            && request.profileID == occurrence.profileID
                            && request.scheduledFireDate == occurrence.fireDate
                            && request.scheduledKind == occurrence.kind
                    }
                }
            } catch {
                logger.error("Profile catch-up could not inspect pending work: \(error.localizedDescription)")
                return
            }
        }
        guard !due.isEmpty else { return }
        let endBackgroundTime = beginBackgroundTime()
        defer { endBackgroundTime() }

        await withTaskGroup(of: Void.self) { group in
            for occurrence in due {
                group.addTask { [weak self] in
                    await self?.runProfileOccurrence(occurrence)
                }
            }
        }
    }

    /// Legacy-path companion for wake-ups (phase 3 dual-mode): runs the legacy
    /// schedule's single due occurrence when one is due. Wake-ups run entries
    /// first (`runDueProfileOccurrences`) and then this, so an enabled legacy
    /// schedule keeps auto-running beside enabled profile entries instead of
    /// arming fallback notifications only a manual tap could satisfy.
    ///
    /// Consolidates the former `handleBackgroundTask` and
    /// `handleHealthKitBackgroundDelivery` bodies (including the delivery
    /// path's already-exported guard, which is a safe no-op for the BG-task
    /// path). `onExpirationArmed` receives the expiration closure right before
    /// the export starts so the BG-task wrapper can install it on its task.
    enum LegacyOccurrenceOutcome {
        /// Nothing was due, already exported, or deduped against an in-flight run.
        case skipped
        /// The export ran; carries `didCompleteAllRequestedDates`.
        case ran(completed: Bool)
    }

    @MainActor private func runDueLegacyOccurrence(
        onExpirationArmed: (@escaping () -> Void) -> Void = { _ in }
    ) async -> LegacyOccurrenceOutcome {
        guard schedule.isEnabled else { return .skipped }

        let currentDate = now()
        guard let occurrence = ScheduleDateMath.legacyWakeOccurrence(
            schedule: schedule,
            now: currentDate
        ) else {
            logger.info("Wake-up skipped: no scheduled occurrence is due")
            scheduleBackgroundTask()
            return .skipped
        }

        let fireDate = occurrence.fireDate
        let kind = occurrence.kind
        let calendar = Calendar.current

        if kind == .completedDay {
            let eligibleDates = ScheduleDateMath.scheduledExportDates(
                schedule: schedule,
                fireDate: fireDate,
                calendar: calendar
            )
            guard let eligibleEndDate = eligibleDates.last else {
                logger.info("Wake-up skipped: no eligible export dates")
                return .skipped
            }

            if let lastExport = schedule.lastExportDate {
                let lastExportDay = calendar.startOfDay(for: lastExport)
                let lastExportedDataDay = calendar.date(byAdding: .day, value: -1, to: lastExportDay) ?? lastExportDay
                if lastExportedDataDay >= eligibleEndDate {
                    logger.info("Scheduled occurrence already exported, skipping")
                    return .skipped
                }
            }
        }

        guard beginScheduledOccurrenceExport(fireDate: fireDate) else { return .skipped }
        defer { finishScheduledOccurrenceExport(fireDate: fireDate) }
        let endBackgroundTime = beginBackgroundTime()
        defer { endBackgroundTime() }

        let pendingRequest = await preparePendingScheduledExport(fireDate: fireDate, kind: kind)
        guard pendingRequest != nil else { return .skipped }
        let range = pendingRequest.map(scheduledExportHistoryRange) ?? fallbackScheduledExportHistoryRange(kind: kind)
        let dates = pendingRequest?.dates ?? fallbackScheduledExportDates(kind: kind)
        let target = scheduledTarget(for: pendingRequest)
        await armInterruptedRunReminder(for: pendingRequest)

        // Schedule the next task without clearing the pending occurrence this
        // run is about to fulfill (preserved retries keep their fallbacks).
        scheduleBackgroundTask(cancelPendingFallbacks: false)

        onExpirationArmed({ [weak self] in
            guard let self else { return }
            DiagnosticRecorder.shared.record(.backgroundExpired, fields: [.trigger: .text("background_task")])
            self.logger.warning("Background task expired")
            Task { @MainActor in
                await self.sendExportNotification(success: false, daysExported: 0, failureReason: .backgroundTaskExpired)
                ExportHistoryManager.shared.recordFailure(
                    id: target == .googleDrive ? (pendingRequest?.id ?? UUID()) : UUID(),
                    source: .scheduled,
                    dateRangeStart: range.start,
                    dateRangeEnd: range.end,
                    reason: .backgroundTaskExpired,
                    totalCount: range.totalCount,
                    exportTarget: target,
                    appleExportEnginePin: pendingRequest?.settingsSnapshot?.appleExportEnginePin
                )
            }
        })

        let result = await runScheduledExport(
            dates: dates,
            target: target,
            settingsSnapshot: pendingRequest?.settingsSnapshot,
            originalRequestedDates: pendingRequest?.originalRequestedDates,
            originalCalendarTimeZoneIdentifier: pendingRequest?.originalCalendarTimeZoneIdentifier,
            quotaJobID: pendingRequest?.id,
            expectedRequest: pendingRequest
        )

        await processAutomaticScheduledExportResult(
            result,
            pendingRequest: pendingRequest,
            target: target,
            dateRangeStart: range.start,
            dateRangeEnd: range.end,
            fallbackDaysToExport: range.totalCount,
            scheduledFireDate: fireDate
        )

        return .ran(completed: result.didCompleteAllRequestedDates)
    }

    /// MainActor body executed under the folder gate: adopt destinations,
    /// run, restore. Called from the sendable gate closure with `await`.
    @MainActor private func runGatedFolderProfileExport(
        profile: ExportProfile,
        dates: [Date],
        target: ExportTargetSelection,
        settings: ExportSettingsSnapshot,
        originalRequestedDates: [Date],
        originalCalendarTimeZoneIdentifier: String?,
        quotaJobID: UUID?,
        notificationOperationID: UUID?,
        request: PendingExportRequest
    ) async -> ExportOrchestrator.ExportResult {
        // The permit can be acquired long after evaluation: recheck opt-in and the durable
        // fence here, not just before waiting for another profile's folder export.
        guard !Task.isCancelled, canStartProfileRequest(request) else {
            return scheduledFailureResult(dates: dates, reason: .unknown,
                message: "Scheduled recovery was invalidated.", wasCancelled: true)
        }
        scheduledProfileDestinationAdopter(profile)
        defer {
            scheduledProfileDestinationAdopter(scheduledProfileStore.activeProfile)
        }
        return await runScheduledExport(
            dates: dates,
            target: target,
            settingsSnapshot: settings,
            originalRequestedDates: originalRequestedDates,
            originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
            quotaJobID: quotaJobID,
            notificationOperationID: notificationOperationID,
            expectedRequest: request
        )
    }

    /// Runs one profile-scoped export with destination adoption and restore.
    /// Local-folder runs serialize on the folder gate because adopted vault
    /// state is process-global; other targets run without the gate.
    @MainActor private func runProfileScopedExport(
        profile: ExportProfile,
        dates: [Date],
        target: ExportTargetSelection,
        settings: ExportSettingsSnapshot,
        originalRequestedDates: [Date],
        originalCalendarTimeZoneIdentifier: String?,
        quotaJobID: UUID?,
        notificationOperationID: UUID? = nil,
        googleDriveDestinationSnapshot suppliedDriveSnapshot: GoogleDriveDestinationSnapshot? = nil,
        request: PendingExportRequest
    ) async -> ExportOrchestrator.ExportResult {
        guard !Task.isCancelled, canStartProfileRequest(request) else {
            return scheduledFailureResult(dates: dates, reason: .unknown,
                message: "Scheduled recovery was invalidated.", wasCancelled: true)
        }
        guard !isSharedSetupV2ProfileBlocked(profile.id) else {
            return scheduledFailureResult(
                dates: dates,
                reason: .unknown,
                message: SharedSetupV2ExecutionGate.blockedExecutionMessage
            )
        }
        if target == .localIPhoneFolder {
            return await profileFolderRunGate.withPermit {
                await self.runGatedFolderProfileExport(
                    profile: profile,
                    dates: dates,
                    target: target,
                    settings: settings,
                    originalRequestedDates: originalRequestedDates,
                    originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
                    quotaJobID: quotaJobID,
                    notificationOperationID: notificationOperationID,
                    request: request
                )
            }
        }

        scheduledProfileDestinationAdopter(profile)
        defer {
            scheduledProfileDestinationAdopter(scheduledProfileStore.activeProfile)
        }
        // Durable work must use its queued authority, never a profile's later rebind.
        // Missing snapshots fail closed in the Drive runner instead of selecting a new folder.
        let driveSnapshot = suppliedDriveSnapshot
        return await runScheduledExport(
            dates: dates,
            target: target,
            settingsSnapshot: settings,
            originalRequestedDates: originalRequestedDates,
            originalCalendarTimeZoneIdentifier: originalCalendarTimeZoneIdentifier,
            quotaJobID: quotaJobID,
            notificationOperationID: notificationOperationID,
            googleDriveDestinationSnapshot: driveSnapshot,
            expectedRequest: request
        )
    }

    /// Narrows a fresh completed-day request to the days that need rewriting and
    /// persists the narrowed residual dates, so completion and retries see exactly
    /// the planned work. The immutable original window still drives range summaries.
    @MainActor private func planIncrementalProfileRun(
        profile: ExportProfile,
        entry: ScheduledExportEntry,
        request: PendingExportRequest
    ) async -> (request: PendingExportRequest, rollupDates: [Date])? {
        guard request.source == .scheduled, !request.dates.isEmpty else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = request.originalCalendarTimeZoneIdentifier
            .flatMap(TimeZone.init(identifier:)) ?? .current
        let settings = request.settingsSnapshot ?? profile.settings
        let prepared = await incrementalScheduledExport.prepare(
            profile: profile,
            entry: entry,
            settings: settings,
            requestID: request.id,
            windowDates: request.dates,
            calendar: calendar,
            now: now(),
            missingFileDays: { [weak self] daysWithData in
                guard let self, profile.target == .localIPhoneFolder, !daysWithData.isEmpty else { return [] }
                return await self.missingLocalFileDays(
                    profile: profile, settings: settings, days: daysWithData, calendar: calendar)
            }
        )
        let plan = prepared.plan
        logger.info("Incremental scheduled run: \(plan.mode.rawValue, privacy: .public) \(plan.datesToExport.count)/\(request.dates.count) days")
        guard plan.mode == .incremental, plan.datesToExport.count < request.dates.count else {
            return (request, prepared.rollupDates)
        }
        guard let stored = try? pendingExportStore.loadAll().first(where: { $0.id == request.id }) else {
            return nil
        }
        let narrowed = stored.replacingResidualDates(plan.datesToExport, attemptedAt: stored.attemptedAt ?? now())
        do {
            try pendingExportStore.upsert(narrowed)
        } catch {
            logger.error("Failed to save incremental scheduled dates: \(error.localizedDescription)")
            return nil
        }
        return (narrowed, prepared.rollupDates)
    }

    /// Days whose daily files are missing from the profile's folder. Runs under the
    /// folder gate because destination adoption is process-global.
    @MainActor private func missingLocalFileDays(
        profile: ExportProfile,
        settings: ExportSettingsSnapshot,
        days: Set<Date>,
        calendar: Calendar
    ) async -> Set<Date> {
        await profileFolderRunGate.withPermit {
            await self.missingLocalFileDaysWithPermit(
                profile: profile, settings: settings, days: days, calendar: calendar)
        }
    }

    @MainActor private func missingLocalFileDaysWithPermit(
        profile: ExportProfile,
        settings: ExportSettingsSnapshot,
        days: Set<Date>,
        calendar: Calendar
    ) -> Set<Date> {
        do {
            scheduledProfileDestinationAdopter(profile)
            defer { scheduledProfileDestinationAdopter(scheduledProfileStore.activeProfile) }
            let vaultManager = VaultManager()
            vaultManager.refreshVaultAccess()
            guard let lease = vaultManager.beginVaultAccess(), let vaultURL = vaultManager.vaultURL else {
                // Unknown folder state: let the export itself report access problems.
                return []
            }
            defer { lease.stop() }
            let advanced = settings.makeAdvancedExportSettings()
            return IncrementalExportMissingFiles.missingDays(
                windowDates: days.sorted(),
                daysWithData: days,
                settings: advanced,
                vaultURL: vaultURL,
                healthSubfolder: settings.healthSubfolder ?? vaultManager.healthSubfolder,
                fileExists: { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) }
            )
        }
    }

    /// "Re-export everything": the profile's next scheduled run exports its whole window.
    @MainActor func resetIncrementalExport(profileID: UUID) throws {
        try incrementalScheduledExport.reset(profileID: profileID)
        incrementalStatusRevision &+= 1
    }

    @MainActor private func runProfileOccurrence(
        _ due: ScheduledExportEntryStore.DueEntryOccurrence
    ) async {
        guard beginProfileOccurrenceExport(
            profileID: due.profileID,
            kind: due.kind,
            fireDate: due.fireDate
        ) else { return }
        defer {
            finishProfileOccurrenceExport(
                profileID: due.profileID,
                kind: due.kind,
                fireDate: due.fireDate
            )
        }

        let overlapPolicy = profileOverlapPolicies.policy(for: due.profileID)
        guard await profileOverlapGate.admit(due.profileID, policy: overlapPolicy) == .run else {
            logger.info("Profile occurrence skipped: an earlier run is still in progress")
            return
        }
        defer {
            let gate = profileOverlapGate
            let profileID = due.profileID
            Task { @MainActor in await gate.finish(profileID) }
        }

        guard let entry = scheduledEntryStore.entry(id: due.entryID),
              entry.isEnabled,
              entry.recoveryGeneration == due.recoveryGeneration,
              entry.enabledAt == due.enabledAt,
              ScheduleDateMath.shouldRunScheduledOccurrence(
                schedule: entry.dateMathProjection, kind: due.kind,
                fireDate: due.fireDate, now: now()
              ) else { return }
        guard let profile = scheduledProfileStore.profile(id: due.profileID) else {
            guard scheduledProfileStore.unknownProfileRecordCount == 0 else {
                // This build cannot read every stored profile, so this one may still exist.
                // Keep its schedule for a build that can read it.
                logger.error("Scheduled entry's profile is missing or unreadable; keeping its schedule")
                return
            }
            logger.error("Scheduled entry references a missing profile; disabling entry")
            scheduledEntryStore.update(profileID: due.profileID) { $0.isEnabled = false }
            return
        }
        guard !isSharedSetupV2ProfileBlocked(profile.id) else {
            logger.info("Blocked imported profile skipped for scheduled occurrence")
            scheduledEntryStore.update(profileID: due.profileID) { $0.isEnabled = false }
            notificationExportResult = NotificationExportResult(
                status: .failure(
                    reason: SharedSetupV2ExecutionGate.blockedExecutionMessage
                ),
                timestamp: now()
            )
            return
        }

        let driveSnapshot = scheduledGoogleDriveDestinationStore
            .destination(id: profile.googleDriveDestinationID)
            .map(GoogleDriveDestinationSnapshot.init(destination:))
        // A queued evaluator result may outlive another trigger's successful
        // run. Recheck the occurrence after acquiring its in-flight identity.
        let lastSuccess = due.kind == .completedDay ? entry.lastExportDate : entry.lastTodayRefreshDate
        guard lastSuccess.map({ $0 < due.fireDate }) ?? true else { return }

        let context = ScheduledExportCoordinator.ScheduledProfileRequestContext(
            profileID: profile.id,
            profileName: profile.name,
            target: profile.target,
            settings: profile.settings,
            googleDriveDestinationSnapshot: driveSnapshot,
            recoveryGeneration: entry.recoveryGeneration,
            enabledAt: entry.enabledAt,
            apiDestinationIdentity: profile.target == .apiEndpoint ? apiIdentity(for: profile) : nil
        )
        let preparedRequest: PendingExportRequest
        do {
            preparedRequest = try await scheduledExportCoordinator.preparePendingScheduledExport(
                schedule: entry.dateMathProjection,
                fireDate: due.fireDate,
                kind: due.kind,
                profile: context
            )
        } catch {
            // Do not fall back to a fresh window if persisted residual work
            // cannot be read or saved: that could replay already-uploaded days.
            logger.error("Failed to prepare profile scheduled export: \(error.localizedDescription)")
            return
        }
        // Only a fresh occurrence is planned; a retry keeps its exact residual dates
        // and its staged incremental state.
        let isFreshOccurrence = preparedRequest.attemptedAt == nil
        markPendingExportRequestAttempted(preparedRequest)
        await armInterruptedRunReminder(for: preparedRequest)

        var pendingRequest = preparedRequest
        var rollupDates = pendingRequest.originalRequestedDates
        if isFreshOccurrence, due.kind == .completedDay, entry.onlyUpdateChangedDays,
           let narrowed = await planIncrementalProfileRun(profile: profile, entry: entry, request: pendingRequest) {
            pendingRequest = narrowed.request
            rollupDates = narrowed.rollupDates
        }

        // The coordinator creates the full occurrence window once, then reuses
        // exact unresolved dates on retries, including after lookback edits.
        let dates = pendingRequest.dates
        let target = pendingRequest.exportTarget ?? context.target
        let settings = pendingRequest.settingsSnapshot ?? context.settings
        activeProfileRequests[pendingRequest.id] = pendingRequest
        defer {
            activeProfileRequests.removeValue(forKey: pendingRequest.id)
            refreshPendingRecoveryProfiles()
        }
        let result = await runCancellableNotificationExport(operationID: pendingRequest.id) {
            await self.runProfileScopedExport(
                profile: profile, dates: dates, target: target, settings: settings,
                originalRequestedDates: rollupDates,
                originalCalendarTimeZoneIdentifier: pendingRequest.originalCalendarTimeZoneIdentifier,
                quotaJobID: pendingRequest.id,
                notificationOperationID: pendingRequest.id,
                googleDriveDestinationSnapshot: pendingRequest.googleDriveDestinationSnapshot, request: pendingRequest
            )
        }

        let completion = await completePendingScheduledExport(pendingRequest, result: result)
        // A failed run keeps its reminder: profile failures have no notification of their own.
        if result.wasCancelled || isExportLimitResult(result) {
            settleInterruptedRunReminder(for: pendingRequest, completion: completion)
        }
        if completion == .clearedAfterSuccess, due.kind == .completedDay {
            // Anchors advance only after every planned day was written.
            if incrementalScheduledExport.commit(requestID: pendingRequest.id, profileID: profile.id) != nil {
                incrementalStatusRevision &+= 1
            }
        }
        if completion == .clearedAfterSuccess, canRecordScheduledProgress(pendingRequest) {
            scheduledEntryStore.recordSuccess(
                profileID: due.profileID,
                kind: due.kind,
                occurrenceDate: due.fireDate,
                expectedRecoveryGeneration: pendingRequest.recoveryGeneration
            )
        }

        let rangeStart = dates.first ?? due.fireDate
        let rangeEnd = dates.last ?? due.fireDate
        if result.successCount > 0 || result.dailyNoteSkipCount > 0 {
            if result.didCompleteAllRequestedDates, canRecordScheduledProgress(pendingRequest) {
                await sendExportNotification(
                    success: true,
                    daysExported: result.successCount,
                    dailyNoteUpdateCount: result.dailyNoteUpdateCount,
                    dailyNoteSkipCount: result.dailyNoteSkipCount
                )
            }
            if !isExportLimitResult(result) {
                ExportOrchestrator.recordResult(
                    result,
                    source: .scheduled,
                    dateRangeStart: rangeStart,
                    dateRangeEnd: rangeEnd,
                    targetLabel: scheduledTargetLabel(for: target, profile: profile),
                    exportTarget: target,
                    idempotencyKey: target == .googleDrive ? pendingRequest.id : nil,
                    appleExportEnginePin: settings.appleExportEnginePin,
                    profileName: pendingRequest.profileName ?? profile.name,
                    profileID: profile.id
                )
            }
        } else if result.totalCount > 0, !isExportLimitResult(result) {
            ExportOrchestrator.recordResult(
                result,
                source: .scheduled,
                dateRangeStart: rangeStart,
                dateRangeEnd: rangeEnd,
                targetLabel: scheduledTargetLabel(for: target, profile: profile),
                exportTarget: target,
                idempotencyKey: target == .googleDrive ? pendingRequest.id : nil,
                appleExportEnginePin: settings.appleExportEnginePin,
                profileName: pendingRequest.profileName ?? profile.name,
                profileID: profile.id
            )
        }
        if target == .googleDrive,
           result.didCompleteAllRequestedDates,
           !scheduledQuotaAccountingFailures.contains(pendingRequest.id) {
            await GoogleDriveExportService.shared?.acknowledgeCompletedOperation(pendingRequest.id)
        }
    }

    @MainActor private func handleBackgroundTask(_ task: BGProcessingTask) async {
        logger.info("Background processing task started")

        // Phase 3 dual-mode: entries first when enabled, then the legacy
        // schedule's due occurrence, so both run when both are enabled.
        if hasEnabledProfileEntries {
            // Profile legs get a minimal expiration record so an expiry while
            // they run still logs and history-records the interruption (the
            // legacy leg installs its richer handler via onExpirationArmed).
            task.expirationHandler = { [weak self] in
                guard let self else { return }
                self.logger.warning("Background task expired during profile occurrences")
                Task { @MainActor in
                    ExportHistoryManager.shared.recordFailure(
                        source: .scheduled,
                        dateRangeStart: Date(),
                        dateRangeEnd: Date(),
                        reason: .backgroundTaskExpired,
                        totalCount: 0,
                        exportTarget: nil
                    )
                }
            }
            await runDueProfileOccurrencesToCompletion()
        }

        let outcome = await runDueLegacyOccurrence { expirationHandler in
            task.expirationHandler = expirationHandler
        }

        switch outcome {
        case .skipped:
            task.setTaskCompleted(success: true)
        case .ran(let completed):
            task.setTaskCompleted(success: completed)
        }
    }

    /// Performs the actual health data export in the background using shared ExportOrchestrator
    private func performBackgroundExport(
        dates: [Date],
        settingsSnapshot: ExportSettingsSnapshot?,
        originalRequestedDates: [Date]?,
        originalCalendarTimeZoneIdentifier: String?,
        notificationOperationID: UUID?
    ) async -> ExportOrchestrator.ExportResult {
        logger.info("Starting background export")

        guard !dates.isEmpty else {
            logger.info("No scheduled export dates to export")
            return ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: 0,
                failedDateDetails: []
            )
        }

        // Get the required managers
        let healthKitManager = await MainActor.run { HealthKitManager.shared }
        let vaultManager = VaultManager()
        let advancedSettings = settingsSnapshot?.makeAdvancedExportSettings()
            ?? AdvancedExportSettings()
        if let originalCalendarTimeZoneIdentifier,
           let originalCalendarTimeZone = TimeZone(identifier: originalCalendarTimeZoneIdentifier) {
            advancedSettings.exportTimeZoneOverride = originalCalendarTimeZone
        }

        // Check if vault is configured and currently accessible.
        vaultManager.refreshVaultAccess()
        if vaultManager.requiresVaultReselection {
            logger.error("Scheduled export blocked because the saved destination changed")
            return scheduledFailureResult(
                dates: dates,
                reason: .accessDenied,
                message: VaultManager.destinationChangedMessage,
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }
        guard vaultManager.hasVaultAccess else {
            logger.error("No vault access in background")
            let reason: ExportFailureReason = vaultManager.hasSavedVaultFolder ? .accessDenied : .noVaultSelected
            return ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: reason) },
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }

        logger.info("Vault access confirmed")
        logger.info("Exporting \(dates.count) days of data")

        guard let accessLease = vaultManager.beginVaultAccess() else {
            logger.error("Could not start vault security scope in background")
            return ExportOrchestrator.ExportResult(
                successCount: 0,
                totalCount: dates.count,
                failedDateDetails: dates.map { FailedDateDetail(date: $0, reason: .accessDenied) },
                formatsPerDate: advancedSettings.looseFormatsPerDate
            )
        }
        defer { accessLease.stop() }

        let result = await ExportOrchestrator.exportDatesBackground(
            dates,
            healthKitManager: healthKitManager,
            vaultManager: vaultManager,
            settings: advancedSettings,
            frozenSettingsSnapshot: settingsSnapshot,
            requestedRollupDates: originalRequestedDates,
            operationSurface: settingsSnapshot == nil
                ? .legacyOnly
                : .localVaultRangeWithoutSideEffects,
            externalIntegrations: scheduledExternalIntegrations,
            onProgress: { [weak self] processed, total, date in
                self?.updateNotificationExportActivity(
                    operationID: notificationOperationID,
                    phase: .capturing,
                    processedDays: processed,
                    totalDays: total,
                    message: "Exporting \(date) to the iPhone folder…"
                )
            }
        )

        logger.info("Background export completed. Success: \(result.successCount)/\(result.totalCount)")
        return result
    }

    @MainActor
    private func preparePendingScheduledExport(
        fireDate: Date? = nil,
        kind: ScheduledExportKind = .completedDay,
        entry: ScheduledExportEntry? = nil
    ) async -> PendingExportRequest? {
        let capturedSchedule = schedule
        defer { refreshPendingRecoveryProfiles() }
        let resolvedFireDate = fireDate
            ?? ScheduleDateMath.latestScheduledOccurrenceDate(schedule: capturedSchedule, kind: kind, now: now())
            ?? now()

        // Profile entries arm their fallback request with the profile's own
        // context so a notification tap retries the profile's exact dates
        // against its destinations. A legacy-shaped request could never run
        // from a tap while the legacy schedule is off ("Scheduling is
        // disabled"), even though the armed occurrence belonged to the entry.
        let profileContext: ScheduledExportCoordinator.ScheduledProfileRequestContext?
        if let entry {
            guard let current = scheduledEntryStore.entry(id: entry.id), current.isEnabled,
                  current.recoveryGeneration == entry.recoveryGeneration,
                  current.enabledAt == entry.enabledAt else { return nil }
            guard let profile = scheduledProfileStore.profile(id: entry.profileID) else {
                logger.error("Cannot arm profile fallback: entry \(entry.profileID.uuidString) references a missing profile")
                return nil
            }
            let driveSnapshot = scheduledGoogleDriveDestinationStore
                .destination(id: profile.googleDriveDestinationID)
                .map(GoogleDriveDestinationSnapshot.init(destination:))
            guard !isSharedSetupV2ProfileBlocked(profile.id) else {
                logger.info("Cannot arm fallback for blocked imported profile")
                return nil
            }
            profileContext = ScheduledExportCoordinator.ScheduledProfileRequestContext(
                profileID: profile.id,
                profileName: profile.name,
                target: profile.target,
                settings: profile.settings,
                googleDriveDestinationSnapshot: driveSnapshot,
                recoveryGeneration: entry.recoveryGeneration,
                enabledAt: entry.enabledAt,
                apiDestinationIdentity: profile.target == .apiEndpoint ? apiIdentity(for: profile) : nil
            )
        } else {
            profileContext = nil
        }

        do {
            return try await scheduledExportCoordinator.preparePendingScheduledExport(
                schedule: entry?.dateMathProjection ?? capturedSchedule,
                fireDate: resolvedFireDate,
                kind: kind,
                profile: profileContext,
                apiDestinationIdentity: capturedSchedule.target == .apiEndpoint && profileContext == nil
                    ? apiIdentity(for: nil) : nil,
                makeSettingsSnapshot: {
                    await makeSettingsSnapshotForNewScheduledOperation(
                        target: profileContext?.target ?? capturedSchedule.target
                    )
                }
            )
        } catch {
            logger.error("Failed to prepare pending scheduled export: \(error.localizedDescription)")
            return nil
        }
    }

    @MainActor
    private func loadPendingScheduledExportRequest(id: PendingExportRequest.ID?) -> PendingExportRequest? {
        guard let id else { return nil }

        do {
            return try pendingExportStore.loadAll().first { request in
                request.id == id && request.source == .scheduled
            }
        } catch {
            logger.error("Failed to load pending scheduled export request: \(error.localizedDescription)")
            return nil
        }
    }

    @MainActor
    private func cancelPendingExportFallbackNotification(for request: PendingExportRequest?) {
        guard let request else { return }
        exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
    }

    /// Swaps the "tap to export" fallback for a reminder that appears if this run is cut off.
    /// A profile that keeps failing is retried at every wake-up; only its first attempt arms a
    /// reminder, and a copy already on the lock screen stays until a run succeeds.
    @MainActor
    private func armInterruptedRunReminder(for request: PendingExportRequest?) async {
        guard let request else { return }
        if let attemptedAt = request.attemptedAt, request.profileID != nil,
           now().timeIntervalSince(attemptedAt) >= UserNotificationExportScheduler.interruptedRunDelay {
            exportNotificationScheduler.cancelArmedPendingExportNotification(id: request.id)
            return
        }
        exportNotificationScheduler.cancelPendingExportNotification(id: request.id)
        // Best effort: iOS refuses reminders without notification permission.
        try? await exportNotificationScheduler.scheduleInterruptedRunReminder(for: request)
    }

    /// Drops the reminder of a run that reported back. Completed, locked and partial runs already
    /// removed or replaced it.
    @MainActor
    private func settleInterruptedRunReminder(
        for request: PendingExportRequest?, completion: ScheduledExportCompletion?
    ) {
        guard let request, completion == nil || completion == .preservedFailure
            || completion == .preservedWithoutAttempt else { return }
        exportNotificationScheduler.cancelArmedPendingExportNotification(id: request.id)
    }

    @MainActor
    private func completePendingScheduledExport(
        _ request: PendingExportRequest?,
        result: ExportOrchestrator.ExportResult
    ) async -> ScheduledExportCompletion? {
        defer { refreshPendingRecoveryProfiles() }
        guard let request else {
            if result.primaryFailureReason == .deviceLocked {
                await sendExportReminderNotification()
            }
            return nil
        }

        do {
            return try await scheduledExportCoordinator.completePendingScheduledExport(
                request,
                result: result
            )
        } catch {
            logger.error("Failed to complete pending scheduled export: \(error.localizedDescription)")
            if result.primaryFailureReason == .deviceLocked {
                await sendExportReminderNotification()
            }
            // The stored request stays as this run's preserved retry; mark it
            // attempted so a later bulk fallback cancel cannot destroy it.
            markPendingExportRequestAttempted(request)
            return nil
        }
    }

    /// Re-persists a pending request with `attemptedAt` set so bulk fallback
    /// cancellation classifies it as a preserved retry rather than an armed
    /// fallback. Used on paths that preserve the request without going
    /// through `ScheduledExportCoordinator`'s retry creation.
    @MainActor private func markPendingExportRequestAttempted(_ request: PendingExportRequest) {
        defer { refreshPendingRecoveryProfiles() }
        // Mark the stored copy: a run may already have persisted reduced
        // residual dates, which this stale snapshot must not overwrite.
        let request = loadPendingExportRequest(id: request.id, source: request.source) ?? request
        guard request.attemptedAt == nil else { return }
        if request.source == .scheduled {
            guard shouldRetainScheduledRequest(request), isPendingExportRequestStillStored(request) else { return }
        }
        let attempted = request.markingAttempted(at: now())
        do {
            try pendingExportStore.upsert(attempted)
        } catch {
            logger.error("Failed to mark pending export attempted: \(error.localizedDescription)")
        }
    }

    @MainActor
    private func scheduledExportHistoryRange(for request: PendingExportRequest) -> (start: Date, end: Date, totalCount: Int) {
        if let first = request.dates.first, let last = request.dates.last {
            return (first, last, request.dates.count)
        }

        let calendar = Calendar.current
        let fireDate = request.scheduledFireDate ?? Date()
        let dates = ScheduleDateMath.exportDates(
            for: request.scheduledKind,
            schedule: schedule,
            fireDate: fireDate,
            calendar: calendar
        )

        if let first = dates.first, let last = dates.last {
            return (first, last, dates.count)
        }

        let fallback = calendar.startOfDay(for: calendar.date(byAdding: .day, value: -1, to: fireDate) ?? fireDate)
        return (fallback, fallback, 0)
    }

    @MainActor
    private func fallbackScheduledExportDates(kind: ScheduledExportKind = .completedDay) -> [Date] {
        let fireDate = ScheduleDateMath.latestScheduledOccurrenceDate(schedule: schedule, kind: kind, now: now()) ?? now()
        return ScheduleDateMath.exportDates(
            for: kind,
            schedule: schedule,
            fireDate: fireDate
        )
    }

    @MainActor
    private func fallbackScheduledExportHistoryRange(kind: ScheduledExportKind = .completedDay) -> (start: Date, end: Date, totalCount: Int) {
        let fireDate = ScheduleDateMath.latestScheduledOccurrenceDate(schedule: schedule, kind: kind, now: now()) ?? now()
        let dates = ScheduleDateMath.exportDates(
            for: kind,
            schedule: schedule,
            fireDate: fireDate
        )
        if let first = dates.first, let last = dates.last { return (first, last, dates.count) }
        let fallback = Calendar.current.startOfDay(for: fireDate)
        return (fallback, fallback, 0)
    }

    @MainActor
    private func processAutomaticScheduledExportResult(
        _ result: ExportOrchestrator.ExportResult,
        pendingRequest: PendingExportRequest?,
        target: ExportTargetSelection,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        fallbackDaysToExport: Int,
        scheduledFireDate: Date
    ) async {
        let completion = await completePendingScheduledExport(pendingRequest, result: result)
        // This path posts its own failure notification below.
        settleInterruptedRunReminder(for: pendingRequest, completion: completion)
        let targetLabel = scheduledTargetLabel(for: target)
        let hasActionablePendingNotification = completion == .preservedPartialSuccess
            || completion == .preservedDeviceLocked
        let didCompleteRequest = (completion == .clearedAfterSuccess
            || (pendingRequest == nil && result.didCompleteAllRequestedDates))
            && (pendingRequest.map(canRecordScheduledProgress) ?? schedule.isEnabled)

        if didCompleteRequest {
            var updatedSchedule = schedule
            switch pendingRequest?.scheduledKind ?? .completedDay {
            case .completedDay:
                updatedSchedule.updateLastExport(at: pendingRequest?.scheduledFireDate ?? scheduledFireDate)
            case .todayRefresh:
                updatedSchedule.lastTodayRefreshDate = pendingRequest?.scheduledFireDate ?? now()
                updatedSchedule.save()
            }
            schedule = updatedSchedule
        }

        if result.successCount > 0 || result.dailyNoteSkipCount > 0 {
            if didCompleteRequest {
                logger.info("Scheduled export completed successfully")
                await sendExportNotification(
                    success: true,
                    daysExported: result.successCount,
                    dailyNoteUpdateCount: result.dailyNoteUpdateCount,
                    dailyNoteSkipCount: result.dailyNoteSkipCount
                )
            } else {
                // ScheduledExportCoordinator has posted a stable-ID pending
                // notification whose payload retries only unresolved dates.
                logger.info("Scheduled export partially completed; pending dates preserved for retry")
                if !hasActionablePendingNotification, completion != .discarded {
                    await sendExportNotification(
                        success: false,
                        daysExported: max(result.totalCount, fallbackDaysToExport),
                        failureReason: result.primaryFailureReason,
                        errorDetails: result.failedDateDetails.first?.errorDetails,
                        profileName: pendingRequest?.profileName,
                        folderName: scheduledFolderName(for: target)
                    )
                }
            }

            ExportOrchestrator.recordResult(
                result,
                source: .scheduled,
                dateRangeStart: dateRangeStart,
                dateRangeEnd: dateRangeEnd,
                targetLabel: targetLabel,
                exportTarget: target,
                idempotencyKey: target == .googleDrive ? pendingRequest?.id : nil,
                appleExportEnginePin: pendingRequest?.settingsSnapshot?.appleExportEnginePin
            )
        } else if result.totalCount > 0 {
            logger.error("Scheduled export failed")

            let failureReason = result.primaryFailureReason
            if failureReason != .deviceLocked && !hasActionablePendingNotification && completion != .discarded {
                await sendExportNotification(
                    success: false,
                    daysExported: max(result.totalCount, fallbackDaysToExport),
                    failureReason: failureReason,
                    errorDetails: result.failedDateDetails.first?.errorDetails,
                    profileName: pendingRequest?.profileName,
                    folderName: scheduledFolderName(for: target)
                )
            }

            if !isExportLimitResult(result) {
                ExportOrchestrator.recordResult(
                    result,
                    source: .scheduled,
                    dateRangeStart: dateRangeStart,
                    dateRangeEnd: dateRangeEnd,
                    targetLabel: targetLabel,
                    exportTarget: target,
                    idempotencyKey: target == .googleDrive ? pendingRequest?.id : nil,
                    appleExportEnginePin: pendingRequest?.settingsSnapshot?.appleExportEnginePin
                )
            }
        }

        if target == .googleDrive,
           didCompleteRequest,
           let operationID = pendingRequest?.id,
           !scheduledQuotaAccountingFailures.contains(operationID) {
            await GoogleDriveExportService.shared?.acknowledgeCompletedOperation(operationID)
        }
    }

    // MARK: - Notifications

    /// Sends a notification after a scheduled export completes
    private func sendExportNotification(
        success: Bool,
        daysExported: Int,
        failureReason: ExportFailureReason? = nil,
        errorDetails: String? = nil,
        profileName: String? = nil,
        folderName: String? = nil,
        dailyNoteUpdateCount: Int = 0,
        dailyNoteSkipCount: Int = 0
    ) async {
        let content = UNMutableNotificationContent()

        if success {
            if dailyNoteSkipCount > 0 {
                content.title = String(localized: "Daily Notes Completed", comment: "Notification title for daily note terminal skips")
                if dailyNoteUpdateCount == 0 {
                    content.body = String(localized: "Skipped \(dailyNoteSkipCount) missing daily note(s); no export files were created", comment: "Scheduled daily note only terminal skip body")
                } else {
                    content.body = String(localized: "Updated \(dailyNoteUpdateCount) and skipped \(dailyNoteSkipCount) daily note(s); no export files were created", comment: "Scheduled daily note only mixed completion body")
                }
            } else {
                content.title = String(localized: "Export Completed", comment: "Notification title")
                content.body = String(localized: "Successfully exported \(daysExported) days of health data", comment: "Export notification body for the number of exported days, including Today Refresh and recovery")
            }
            content.sound = .default
        } else {
            content.title = errorDetails == Self.exportLimitReachedMessage
                ? String(localized: "Free Export Limit Reached", comment: "Notification title when scheduled export quota is exhausted")
                : String(localized: "Export Failed", comment: "Notification title for failure")
            var body: String
            if errorDetails == Self.exportLimitReachedMessage {
                body = Self.exportLimitReachedMessage
            } else if errorDetails == VaultManager.destinationChangedMessage {
                body = String(
                    localized: "The saved export folder changed. Open Health.md and re-select the intended folder before the next export.",
                    comment: "Scheduled export notification when the saved folder resolves elsewhere"
                )
            } else {
                // NotificationsG: profile and cause class only. System error text can
                // carry paths or record dates, so it stays in history and Diagnostics.
                body = ScheduledExportNotificationCopy.failureBody(
                    profileName: profileName,
                    folderName: folderName,
                    reason: failureReason
                )
            }
            content.body = body
            content.sound = .default
        }

        // Create the request with a unique identifier
        let request = UNNotificationRequest(
            identifier: "com.codybontecou.healthmd.export.\(UUID().uuidString)",
            content: content,
            trigger: nil // nil trigger means deliver immediately
        )

        // Add the notification request
        do {
            try await UNUserNotificationCenter.current().add(request)
            logger.info("Notification sent: \(content.title)")
        } catch {
            logger.error("Failed to send notification: \(error.localizedDescription)")
        }
    }

    /// Sends a "tap to export" reminder notification when export fails due to device lock
    @MainActor
    private func sendExportReminderNotification() async {
        let request = await makePendingExportRequest(
            scheduledFireDate: ScheduleDateMath.latestScheduledOccurrenceDate(
                schedule: schedule,
                now: Date()
            )
        )

        do {
            try pendingExportStore.upsert(request)
            try await exportNotificationScheduler.sendImmediatePendingExportNotification(for: request)
            logger.info("Export reminder notification sent")
        } catch {
            logger.error("Failed to send export reminder notification: \(error.localizedDescription)")
        }
    }

    private func schedulePendingExportFallbackNotification(
        for nextRunDate: Date,
        kind: ScheduledExportKind = .completedDay,
        entry: ScheduledExportEntry? = nil
    ) {
        Task {
            if await preparePendingScheduledExport(fireDate: nextRunDate, kind: kind, entry: entry) != nil {
                logger.info("Pending export fallback notification scheduled for \(nextRunDate)")
            } else {
                logger.error("Failed to schedule pending export fallback notification")
            }
        }
    }

    @MainActor private func cancelScheduledPendingExportFallbackNotifications() {
        // Only still-armed fallbacks are stale when automation is re-armed or
        // disabled: their occurrence has not fired yet, so the request will be
        // re-armed for whatever occurrence comes next. A request that a run
        // attempted is a preserved retry — deleting it would destroy the
        // recovery surface the run just advertised, regardless of how recently
        // it was preserved. The fallback-window check only classifies
        // pre-marker requests persisted by older builds.
        let fallbackWindow = exportNotificationScheduler.fallbackDelay
        cancelScheduledPendingExportFallbackNotifications(matching: { request in
            guard request.attemptedAt == nil,
                  let fireDate = request.scheduledFireDate else { return false }
            return fireDate.addingTimeInterval(fallbackWindow) > now()
        })
    }

    @MainActor private func cancelScheduledPendingExportFallbackNotifications(matching shouldCancel: (PendingExportRequest) -> Bool) {
        do {
            let scheduledRequestIDs = Set(try pendingExportStore.loadAll()
                .filter { $0.source == .scheduled && shouldCancel($0) }
                .map(\.id))
            guard !scheduledRequestIDs.isEmpty else { return }

            for requestID in scheduledRequestIDs {
                exportNotificationScheduler.cancelPendingExportNotification(id: requestID)
            }
            try pendingExportStore.clearCompletedRequests(ids: scheduledRequestIDs)
        } catch {
            logger.error("Failed to cancel pending export fallback notifications: \(error.localizedDescription)")
        }
    }

    private func makePendingExportRequest(scheduledFireDate: Date?) async -> PendingExportRequest {
        let calendar = Calendar.current
        let referenceDate = scheduledFireDate
            ?? ScheduleDateMath.latestScheduledOccurrenceDate(schedule: schedule, now: Date(), calendar: calendar)
            ?? Date()

        return PendingExportRequest(
            dates: ScheduleDateMath.scheduledExportDates(
                schedule: schedule,
                fireDate: referenceDate,
                calendar: calendar
            ),
            source: .scheduled,
            scheduledFireDate: referenceDate,
            scheduledKind: .completedDay,
            notificationMetadata: ["notification": ExportNotificationType.pendingExport.rawValue],
            exportTarget: schedule.target,
            settingsSnapshot: await makeSettingsSnapshotForNewScheduledOperation(
                target: schedule.target
            ),
            scheduleEnabledAt: schedule.enabledAt,
            apiDestinationIdentity: schedule.target == .apiEndpoint ? apiIdentity(for: nil) : nil
        )
    }

    // MARK: - Helper Methods

    /// Calculates the next scheduled run date based on current settings.
    /// The next plan pairs the winning occurrence with its owning scheduled
    /// entry so the fallback notification armed for it is profile-scoped
    /// (phase 3): a legacy-shaped fallback request can never run from a
    /// notification tap while the legacy schedule is off.
    private struct NextRunPlan {
        let occurrence: ScheduleDateMath.DueScheduledOccurrence
        /// Owning enabled entry when the next occurrence belongs to a
        /// profile; nil for the legacy schedule.
        let entry: ScheduledExportEntry?
    }

    private func calculateNextRunPlan() -> NextRunPlan? {
        // Phase 3: the coalesced wake-up arms for the earliest next occurrence
        // across every enabled entry, falling back to the legacy schedule.
        // Fresh read: the UI saves schedule edits through its own store
        // instance, and the next-occurrence projection must observe them
        // immediately (next-export status, BGTask begin date, worker sync).
        let entryPlans: [NextRunPlan] = scheduledEntryStore.enabledEntries()
            .flatMap { entry in
                ScheduleDateMath.nextScheduledOccurrences(schedule: entry.dateMathProjection, now: now())
                    .map { NextRunPlan(occurrence: $0, entry: entry) }
            }
        if hasEnabledProfileEntries {
            let legacy: [NextRunPlan] = schedule.isEnabled
                ? ScheduleDateMath.nextScheduledOccurrences(schedule: schedule, now: now())
                    .map { NextRunPlan(occurrence: $0, entry: nil) }
                : []
            return (entryPlans + legacy).min { $0.occurrence.fireDate < $1.occurrence.fireDate }
        }
        return ScheduleDateMath.nextScheduledOccurrences(schedule: schedule, now: now())
            .map { NextRunPlan(occurrence: $0, entry: nil) }
            .first
    }

    private func calculateNextRunDate() -> Date {
        calculateNextRunPlan()?.occurrence.fireDate
            ?? now().addingTimeInterval(3600)
    }

    /// Returns a human-readable string describing the next scheduled export.
    @MainActor func getNextExportDescription() -> String? {
        guard isSchedulingActive else { return nil }

        let nextDate = calculateNextRunDate()
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short

        return formatter.string(from: nextDate)
    }
}
