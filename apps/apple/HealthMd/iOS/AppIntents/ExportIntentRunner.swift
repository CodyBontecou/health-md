import Foundation
import os.log

/// Shared runner for export-style App Intents. Centralizes the paywall gate,
/// vault scope handling, orchestrator call, history recording, free-export
/// accounting, and schedule bookkeeping so each intent can stay short.
struct ExportIntentForegroundRequiredError: LocalizedError, Equatable {
    let destination: ExportTargetSelection

    var errorDescription: String? {
        String(localized: "\(destination.title) exports require Health.md in the foreground. Open the app to upload or recover this profile; no local-vault fallback was used.")
    }
}

@MainActor
enum ExportIntentRunner {
    enum Outcome {
        case success(daysExported: Int, formatsPerDate: Int, dailyNoteUpdateCount: Int = 0)
        case partial(exported: Int, total: Int, formatsPerDate: Int, dailyNoteUpdateCount: Int = 0, dailyNoteSkipCount: Int = 0, reason: String)
        case pending(reason: String)
        case cancelled(remainingDates: [Date]?)
        case noVault
        case destinationChanged
        /// Drive authorization and journal recovery are foreground-only. This typed outcome is
        /// returned before any vault access so Shortcuts can never fall through to local files.
        case foregroundRequired(destination: ExportTargetSelection)
        case paywall
        case failure(reason: String)
        /// A profile parameter referenced a name that no longer exists.
        case profileNotFound(name: String)
        /// A v2-imported profile has no locally confirmed destination yet, or
        /// profile mode has no valid active row. Never falls back to live state.
        case profileRequiresRebind
    }

    /// Resolution of an intent's optional profile parameter (phase 4,
    /// decision 9): an explicit name resolves by trimmed/case-insensitive
    /// lookup and fails closed when missing; no name uses the active profile
    /// once any profile exists; with no profiles at all, legacy live settings
    /// keep pre-profile behavior.
    enum IntentProfileResolution: Equatable {
        case profile(ExportProfile)
        case legacySettings
        case notFound(String)
        case unavailable
    }

    static func resolveProfile(
        named rawName: String?,
        profileStore: ExportProfileStore
    ) -> IntentProfileResolution {
        guard profileStore.hasProfiles else { return .legacySettings }

        guard let rawName,
              !rawName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            if let active = profileStore.activeProfile {
                return .profile(active)
            }
            return .unavailable
        }

        if let named = profileStore.profile(named: rawName) {
            return .profile(named)
        }
        return .notFound(rawName)
    }

    private static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "ExportIntent")

    struct Dependencies {
        var refreshPurchaseStatus: () async -> Void
        /// Admission after `refreshPurchaseStatus`. A paid owner whose access
        /// can't be confirmed in a locked background run is
        /// `.entitlementUnresolved`, never the free-export limit.
        var exportAccess: () -> ScheduledExportAccessDecision
        var clinicExportAccess: (String) async -> Bool = { endpoint in
            await ClinicSponsorshipManager.shared.authorizeExport(endpoint: endpoint)
        }
        /// S1: the managed clinic profile or any clinic endpoint. Such a run needs the clinic's
        /// grant, consent and sharing and never falls back to the person's own access.
        var isClinicBound: (UUID?, String?) -> Bool = { profileID, endpoint in
            ClinicManagedProfile.isClinicBound(profileID: profileID, endpoint: endpoint)
        }
        var hasVaultAccess: () -> Bool
        var requiresVaultReselection: () -> Bool
        var refreshVaultAccess: () -> Void
        var withVaultAccess: (@escaping () async -> ExportOrchestrator.ExportResult) async -> ExportOrchestrator.ExportResult?
        var targetLabel: () -> String
        var makeSettings: () -> AdvancedExportSettings
        /// Profile store used for parameter resolution; injectable for tests.
        var profileStore: ExportProfileStore = ExportProfileStore()
        /// Phase 4: profile-scoped runs build request settings from the
        /// profile's frozen snapshot instead of live settings.
        var makeSettingsForProfile: (ExportProfile) -> AdvancedExportSettings = { profile in
            profile.settings.makeAdvancedExportSettings(userDefaults: .standard, forNewConfiguration: true)
        }
        /// Phase 4: adopt a profile's destinations (persisted vault keys +
        /// API endpoint) before a run; call with nil to adopt the active
        /// profile's destinations when restoring.
        var adoptProfileDestinations: (ExportProfile?) -> Void = { _ in }
        var restoreActiveProfileDestinations: () -> Void = { }
        var isProfileExecutionBlocked: (UUID) -> Bool = { profileID in
            SharedSetupV2ExecutionGate().isExecutionBlocked(profileID: profileID)
        }
        var resolveAPIDestination: (ExportProfile) -> APIExportDestinationSnapshot? = { profile in
            ExportIntentRunner.resolveAPIDestination(
                for: profile,
                destinationStore: ProfileDestinationStore(),
                legacyDestination: APIExportSettings().destinationSnapshot
            )
        }
        var exportAPIEndpoint: ([Date], AdvancedExportSettings, APIExportDestinationSnapshot) async -> ExportOrchestrator.ExportResult = { dates, settings, destination in
            await APIEndpointExportRunner.export(
                dates: dates,
                healthKitManager: HealthKitManager.shared,
                settings: settings,
                destination: destination,
                externalIntegrations: ConnectedAppsFeature.isEnabled ? ExternalIntegrationManager() : nil
            )
        }
        var exportDatesBackground: ([Date], AdvancedExportSettings) async -> ExportOrchestrator.ExportResult
        var recordResult: (ExportOrchestrator.ExportResult, ExportSource, Date, Date, String?, String?, ExportTargetSelection) -> Void
        var recordExportUse: () -> Void
        var updateScheduleLastExport: () -> Void
        var pendingExportStore: PendingExportStoring
        var exportNotificationScheduler: ExportNotificationScheduling
        var now: () -> Date
        var calendar: Calendar

        static func live() -> Self {
            let vaultManager = VaultManager()
            let settings = AdvancedExportSettings()

            return Self(
                refreshPurchaseStatus: {
                    await PurchaseManager.shared.refreshStatus()
                },
                exportAccess: {
                    PurchaseManager.shared.exportAccessDecision()
                },

                hasVaultAccess: {
                    vaultManager.hasVaultAccess
                },
                requiresVaultReselection: {
                    vaultManager.requiresVaultReselection
                },
                refreshVaultAccess: {
                    vaultManager.refreshVaultAccess()
                },
                withVaultAccess: { operation in
                    guard let accessLease = vaultManager.beginVaultAccess() else { return nil }
                    defer { accessLease.stop() }
                    return await operation()
                },
                targetLabel: {
                    String(localized: "iPhone: \(vaultManager.vaultName)")
                },
                makeSettings: {
                    settings
                },
                makeSettingsForProfile: { profile in
                    profile.settings.makeAdvancedExportSettings(userDefaults: .standard, forNewConfiguration: true)
                },
                adoptProfileDestinations: { profile in
                    ExportIntentRunner.adoptDestinationsForIntentRun(profile)
                },
                restoreActiveProfileDestinations: {
                    let store = ExportProfileStore()
                    ExportIntentRunner.adoptDestinationsForIntentRun(store.activeProfile)
                },
                exportDatesBackground: { dates, settings in
                    await ExportOrchestrator.exportDatesBackground(
                        dates,
                        healthKitManager: HealthKitManager.shared,
                        vaultManager: vaultManager,
                        settings: settings
                    )
                },
                recordResult: { result, source, dateRangeStart, dateRangeEnd, targetLabel, profileName, exportTarget in
                    ExportOrchestrator.recordResult(
                        result,
                        source: source,
                        dateRangeStart: dateRangeStart,
                        dateRangeEnd: dateRangeEnd,
                        targetLabel: targetLabel,
                        exportTarget: exportTarget,
                        fileCount: exportTarget == .apiEndpoint ? 0 : nil,
                        profileName: profileName
                    )
                },
                recordExportUse: {
                    PurchaseManager.shared.recordExportUse()
                },

                updateScheduleLastExport: {
                    var schedule = SchedulingManager.shared.schedule
                    schedule.updateLastExport()
                    SchedulingManager.shared.schedule = schedule
                },
                pendingExportStore: PendingExportStore(),
                exportNotificationScheduler: UserNotificationExportScheduler(),
                now: Date.init,
                calendar: .current
            )
        }
    }

    /// Resolve a bound profile directly, without copying its credentials into
    /// global preferences. A missing binding must never use another profile's URL.
    static func resolveAPIDestination(
        for profile: ExportProfile,
        destinationStore: ProfileDestinationStore,
        legacyDestination: APIExportDestinationSnapshot?
    ) -> APIExportDestinationSnapshot? {
        guard profile.target == .apiEndpoint else { return nil }
        guard let bindingID = profile.apiEndpointID else { return legacyDestination }
        destinationStore.reloadPersistedDestinations()
        guard let endpoint = destinationStore.apiEndpoint(id: bindingID),
              let url = APIExportSettings.supportedEndpointURL(from: endpoint.endpointURLString) else {
            return nil
        }
        let token = (destinationStore.token(for: bindingID) ?? "")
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

    /// Adopts a profile's destination bindings into the persisted vault keys
    /// and API endpoint settings so the runner's `VaultManager` (re-resolved
    /// by `refreshVaultAccess`) and API pipeline use the profile's
    /// destinations for this run. Mirrors `ExportProfileCoordinator` adoption.
    static func adoptDestinationsForIntentRun(_ profile: ExportProfile?) {
        let destinationStore = ProfileDestinationStore()
        if let bindingID = profile?.folderVaultID {
            VaultManager().adoptPersistedVault(
                destinationID: bindingID,
                from: destinationStore
            )
        }
        if let profile,
           let endpointID = profile.apiEndpointID,
           let endpoint = destinationStore.apiEndpoint(id: endpointID) {
            let apiSettings = APIExportSettings()
            apiSettings.endpointURLString = endpoint.endpointURLString
            apiSettings.bearerToken = destinationStore.token(for: endpoint.id) ?? ""
        }
        if let profile,
           let gatewayID = destinationStore.agentDataGatewayBinding(profileID: profile.id),
           let gateway = destinationStore.agentDataGateway(id: gatewayID) {
            let gatewaySettings = AgentDataGatewaySettings()
            gatewaySettings.endpointURLString = gateway.endpointURLString
        }
    }

    /// Convenience for intent entry points: resolves the live dependency
    /// graph on the main actor. Kept separate from the full `run` overload so
    /// `.live()` is never a default argument (SE-0466 default arguments are
    /// evaluated in a nonisolated context and `live()` is main-actor-isolated).
    static func run(
        dates: [Date],
        source: ExportSource = .shortcut,
        profileName: String? = nil
    ) async -> Outcome {
        await run(dates: dates, source: source, profileName: profileName, dependencies: .live())
    }

    static func run(dates: [Date], source: ExportSource = .shortcut, dependencies: Dependencies) async -> Outcome {
        await run(dates: dates, source: source, profileName: nil, dependencies: dependencies)
    }

    static func run(
        dates: [Date],
        source: ExportSource = .shortcut,
        profileName: String? = nil,
        dependencies: Dependencies
    ) async -> Outcome {
        let context = AppleSleepCaptureContext.resolve(timeZone: dependencies.calendar.timeZone,
                                                       attribution: HealthKitManager.shared.sleepDayAttribution)
        do { try context.requireShippedProfile() }
        catch { return .failure(reason: error.localizedDescription) }
        return await AppleSleepCaptureContext.pinned.withValue(context) {
            await runWithCaptureContext(dates: dates, source: source, profileName: profileName, dependencies: dependencies)
        }
    }

    private static func runWithCaptureContext(dates: [Date], source: ExportSource,
                                             profileName: String?, dependencies: Dependencies) async -> Outcome {
        guard !dates.isEmpty else {
            return .failure(reason: String(localized: "No dates to export"))
        }

        // Phase 4: resolve the profile before vault access so the runner's
        // vault manager re-resolves the profile's adopted destination.
        let runProfile: ExportProfile?
        switch resolveProfile(named: profileName, profileStore: dependencies.profileStore) {
        case .legacySettings:
            runProfile = nil
        case .profile(let profile):
            guard !dependencies.isProfileExecutionBlocked(profile.id) else {
                return .profileRequiresRebind
            }
            runProfile = profile
        case .notFound(let name):
            return .profileNotFound(name: name)
        case .unavailable:
            return .profileRequiresRebind
        }
        let isAPIExport = runProfile?.target == .apiEndpoint
        let exportTarget: ExportTargetSelection = isAPIExport ? .apiEndpoint : .localIPhoneFolder
        // API runs resolve immutable destination snapshots and need no global adoption.
        if let runProfile, !isAPIExport {
            dependencies.adoptProfileDestinations(runProfile)
        }
        defer {
            if runProfile != nil, !isAPIExport {
                dependencies.restoreActiveProfileDestinations()
            }
        }
        let profileNameForHistory = runProfile?.name

        guard runProfile?.target != .googleDrive else {
            return .foregroundRequired(destination: .googleDrive)
        }
        let apiDestination: APIExportDestinationSnapshot?
        if isAPIExport, let runProfile {
            guard let destination = dependencies.resolveAPIDestination(runProfile) else {
                return .failure(reason: ExportFailureReason.apiEndpointNotConfigured.shortDescription)
            }
            apiDestination = destination
        } else {
            apiDestination = nil
            dependencies.refreshVaultAccess()
            guard !dependencies.requiresVaultReselection() else {
                return .destinationChanged
            }
            guard dependencies.hasVaultAccess() else {
                return .noVault
            }
        }
        let targetLabel = apiDestination?.displayName ?? dependencies.targetLabel()

        await dependencies.refreshPurchaseStatus()

        let endpoint = apiDestination?.endpointURL.absoluteString
        let clinicBound = dependencies.isClinicBound(runProfile?.id, endpoint)
        let clinicAllowed = if clinicBound, let endpoint {
            await dependencies.clinicExportAccess(endpoint)
        } else { false }
        if clinicBound, !clinicAllowed {
            // Refused before any request; never a personal export (S1).
            return .failure(reason: String(localized: "Clinic sharing is off, so nothing was sent."))
        }
        let access: ScheduledExportAccessDecision = clinicAllowed ? .allowed : dependencies.exportAccess()
        switch access {
        case .allowed:
            break
        case .limitReached:
            return .paywall
        case .entitlementUnresolved:
            // #414: StoreKit can return nothing in a background run before
            // this device has a confirmed entitlement on record. Defer like a
            // locked Health read instead of telling a paid owner they hit the
            // free limit. API runs can't be queued as pending folder work.
            let reason = entitlementUnresolvedReason
            guard !isAPIExport else { return .failure(reason: reason) }
            guard await createPendingShortcutRequest(dates: dates, reason: reason, dependencies: dependencies) else {
                return .failure(reason: reason)
            }
            return .pending(reason: reason)
        }

        let settings = runProfile.map(dependencies.makeSettingsForProfile)
            ?? dependencies.makeSettings()

        let result: ExportOrchestrator.ExportResult
        if let apiDestination {
            result = await dependencies.exportAPIEndpoint(dates, settings, apiDestination)
        } else {
            // Connected Mac still uses the local folder: Shortcuts have no interactive handshake.
            guard let fileResult = await dependencies.withVaultAccess({
                await dependencies.exportDatesBackground(dates, settings)
            }) else {
                return .noVault
            }
            result = fileResult
        }

        let sortedDates = dates.sorted()

        if result.wasCancelled {
            if result.successCount > 0 || result.dailyNoteSkipCount > 0 {
                dependencies.recordResult(
                    result,
                    source,
                    sortedDates.first!,
                    sortedDates.last!,
                    targetLabel,
                    profileNameForHistory,
                    exportTarget
                )
            }
            if result.successCount > 0 {
                dependencies.recordExportUse()
            }
            return .cancelled(
                remainingDates: result.remainingDates(
                    from: dates,
                    calendar: dependencies.calendar
                )
            )
        }

        if result.successCount == 0,
           result.dailyNoteSkipCount > 0,
           result.didCompleteAllRequestedDates {
            dependencies.recordResult(
                result,
                source,
                sortedDates.first!,
                sortedDates.last!,
                targetLabel,
                profileNameForHistory,
                exportTarget
            )
            return .partial(
                exported: 0,
                total: result.totalCount,
                formatsPerDate: 0,
                dailyNoteUpdateCount: 0,
                dailyNoteSkipCount: result.dailyNoteSkipCount,
                reason: String(localized: "Create Note If Missing is off")
            )
        }

        if result.successCount == 0 {
            let reason = result.primaryFailureReason?.shortDescription ?? ExportFailureReason.unknown.shortDescription
            // Legacy pending Shortcut requests cannot pin an API destination. Do not
            // queue an upload as mutable folder work; the caller can rerun after unlock.
            if result.primaryFailureReason == .deviceLocked, !isAPIExport {
                let didPersistPendingRequest = await createPendingShortcutRequest(
                    dates: dates,
                    reason: reason,
                    dependencies: dependencies
                )
                guard didPersistPendingRequest else {
                    return .failure(reason: reason)
                }
                return .pending(reason: reason)
            }

            dependencies.recordResult(
                result,
                source,
                sortedDates.first!,
                sortedDates.last!,
                targetLabel,
                profileNameForHistory,
                exportTarget
            )
            logger.error("Shortcut export failed: \(reason)")
            return .failure(reason: reason)
        }

        dependencies.recordResult(
            result,
            source,
            sortedDates.first!,
            sortedDates.last!,
            targetLabel,
            profileNameForHistory,
            exportTarget
        )

        dependencies.recordExportUse()

        // Only mark the schedule's lastExport when yesterday was part of this
        // run — otherwise an arbitrary back-fill export would suppress the
        // next scheduled run.
        let calendar = dependencies.calendar
        let yesterday = calendar.startOfDay(for: calendar.date(byAdding: .day, value: -1, to: dependencies.now())!)
        if dates.contains(where: { calendar.isDate($0, inSameDayAs: yesterday) }) {
            dependencies.updateScheduleLastExport()
        }

        if result.isFullSuccess {
            return .success(
                daysExported: result.successCount,
                formatsPerDate: result.formatsPerDate,
                dailyNoteUpdateCount: result.dailyNoteUpdateCount
            )
        }

        let reason = result.hasDegradingPartialFailures
            ? result.localizedPartialFailureSummary
            : (result.primaryFailureReason?.shortDescription ?? String(localized: "Some days had no data"))
        return .partial(
            exported: result.successCount,
            total: result.totalCount,
            formatsPerDate: result.formatsPerDate,
            dailyNoteUpdateCount: result.dailyNoteUpdateCount,
            dailyNoteSkipCount: result.dailyNoteSkipCount,
            reason: reason
        )
    }

    static var entitlementUnresolvedReason: String {
        String(
            localized: "Health.md couldn't confirm your access in the background",
            comment: "Shortcut result reason when an export is deferred because purchase status could not be confirmed in the background"
        )
    }

    private static func createPendingShortcutRequest(
        dates: [Date],
        reason: String,
        dependencies: Dependencies
    ) async -> Bool {
        let request = PendingExportRequest(
            dates: dates,
            source: .shortcut,
            notificationMetadata: ["notification": ExportNotificationType.pendingExport.rawValue],
            sleepCaptureContext: AppleSleepCaptureContext.pinned.wrappedValue,
            calendar: dependencies.calendar
        )

        do {
            try dependencies.pendingExportStore.upsert(request)
        } catch {
            logger.error("Failed to persist pending Shortcut export: \(error.localizedDescription)")
            return false
        }

        do {
            try await dependencies.exportNotificationScheduler.sendImmediatePendingExportNotification(for: request)
            logger.info("Shortcut export deferred as pending: \(reason)")
        } catch {
            logger.error("Failed to send pending Shortcut export notification: \(error.localizedDescription)")
        }
        return true
    }

    /// Converts the typed runner outcome into a typed thrown App Intent failure. Export intents
    /// call this before returning a success result, so automation cannot mistake a blocked Drive
    /// profile for a completed local export.
    static func requireNoForegroundTransition(_ outcome: Outcome) throws {
        guard case .foregroundRequired(let destination) = outcome else { return }
        throw ExportIntentForegroundRequiredError(destination: destination)
    }

    /// Builds a localized dialog string for the outcome. Keeps user-facing
    /// copy consistent across export intents. `bundle` selects the string
    /// resources so tests can check a specific language.
    static func dialog(for outcome: Outcome, bundle: Bundle = .main) -> String {
        switch outcome {
        case .success(let days, let formats, let dailyNotes):
            if dailyNotes > 0 {
                return dailyNotes == 1
                    ? String(localized: "Updated 1 daily note.", bundle: bundle)
                    : String(localized: "Updated \(dailyNotes) daily notes.", bundle: bundle)
            }
            if formats > 1 {
                return days == 1
                    ? String(localized: "Exported 1 day × \(formats) formats of health data.", bundle: bundle)
                    : String(localized: "Exported \(days) days × \(formats) formats of health data.", bundle: bundle)
            }
            return days == 1
                ? String(localized: "Exported 1 day of health data.", bundle: bundle)
                : String(localized: "Exported \(days) days of health data.", bundle: bundle)
        case .partial(let exported, let total, let formats, let dailyNotes, let skippedDailyNotes, let reason):
            if skippedDailyNotes > 0 {
                if dailyNotes == 0 {
                    return String(localized: "Skipped \(skippedDailyNotes) missing daily note(s). \(reason). No export files were created.", bundle: bundle)
                }
                return String(localized: "Updated \(dailyNotes) and skipped \(skippedDailyNotes) daily note(s). \(reason). No export files were created.", bundle: bundle)
            }
            if dailyNotes > 0 {
                return String(localized: "Updated \(dailyNotes) of \(total) daily notes. \(reason).", bundle: bundle)
            }
            if formats > 1 {
                return String(localized: "Exported \(exported) of \(total) days × \(formats) formats. \(reason).", bundle: bundle)
            }
            return String(localized: "Exported \(exported) of \(total) days. \(reason).", bundle: bundle)
        case .pending:
            return String(localized: "Pending. Unlock your phone and tap the Health.md notification to export.", bundle: bundle)
        case .cancelled:
            return String(localized: "Export cancelled.", bundle: bundle)
        case .profileNotFound(let name):
            return String(localized: "No export profile named \(name) was found. Open Health.md to review your profiles.", bundle: bundle)
        case .profileRequiresRebind:
            // The gate's message stays English because run details are compared
            // against it; its text is also the catalog key.
            return String(localized: String.LocalizationValue(SharedSetupV2ExecutionGate.blockedExecutionMessage), bundle: bundle)
        case .noVault:
            return String(localized: "No vault selected. Open Health.md and choose a vault first.", bundle: bundle, comment: "Shortcut error: no vault folder selected")
        case .destinationChanged:
            return String(localized: "The saved export folder changed. Open Health.md and re-select the intended folder before exporting.", bundle: bundle)
        case .foregroundRequired(let destination):
            return String(localized: "\(destination.title) profiles require Health.md in the foreground. Open Health.md to upload or recover this export; no local-vault fallback was used.", bundle: bundle)
        case .paywall:
            return String(localized: "Free export limit reached. Unlock Health.md in the app to keep exporting.", bundle: bundle)
        case .failure(let reason):
            return String(localized: "Export failed: \(reason).", bundle: bundle)
        }
    }
}
