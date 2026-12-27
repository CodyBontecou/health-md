import Foundation
import Combine
import os

/// Connects export profiles to the live export surface.
///
/// Phase 2 editing-authority model (feature decision 1): once any profile
/// exists, the active profile is the single source of truth. Switching
/// profiles loads the profile's frozen `ExportSettingsSnapshot` into the
/// shared `AdvancedExportSettings` object via `apply(snapshot:)`, and edits
/// are flushed back into the profile (debounced). The legacy defaults keys
/// remain that shared object's backing store, so every existing consumer —
/// manual export, preview, Mac jobs, Shortcuts — observes the active
/// profile's configuration without per-consumer changes.
///
/// Destinations: profile-bound folders live in `ProfileDestinationStore` as
/// security-scoped bookmarks and are adopted into `VaultManager` (which keeps
/// resolution, staleness detection, and expected-path verification). Profile
/// API endpoints are stored alongside; adopting one writes it into the shared
/// `APIExportSettings` used by the export pipeline.
@MainActor
final class ExportProfileCoordinator: ObservableObject {
    /// `nonisolated deinit` keeps teardown off the MainActor back-deployed
    /// dealloc path, which trips a libmalloc
    /// POINTER_BEING_FREED_WAS_NOT_ALLOCATED abort on the iOS 26.2 runtime
    /// when nested ObservableObject stores are released (seen on CI
    /// simulators; fixed in newer runtimes). All state is already torn down
    /// by the time deinit runs, so no isolation is required.
    nonisolated deinit {}

    /// Non-nil once a profile is active. UI uses this to label the export
    /// surface with the active profile name.
    @Published private(set) var activeProfileName: String?
    /// Mirrors the active profile's target so containers can sync their
    /// `exportTargetSelection` binding when the profile changes.
    @Published private(set) var activeTarget: ExportTargetSelection?

    let profileStore: ExportProfileStore
    let destinationStore: ProfileDestinationStore
    let googleDriveDestinationStore: GoogleDriveDestinationStore
    /// Phase 3: scheduled entries bound to profiles. Owned here so bootstrap
    /// migration (legacy schedule → Default profile entry) and profile
    /// deletion (entry cleanup) stay coupled.
    let scheduledEntryStore: ScheduledExportEntryStore

    /// The shared live export settings the Export tab edits. Read-only access
    /// for surfaces (profile editor) that seed a draft from current state.
    var liveSettings: AdvancedExportSettings { settings }

    /// The shared live API endpoint settings. Test/verification access for
    /// asserting that editor imports never touch live state.
    var apiExportSettingsForTesting: APIExportSettings { apiExportSettings }

    private let settings: AdvancedExportSettings
    private let vaultManager: VaultManager
    private let apiExportSettings: APIExportSettings
    private let agentDataGatewaySettings: AgentDataGatewaySettings
    private let now: () -> Date
    private let sharedSetupV2ExecutionGate: SharedSetupV2ExecutionGate
    private let sharedSetupV2ProfileTransaction: SharedSetupV2ProfileTransaction
    private var flushCancellable: AnyCancellable?

    private static let logger = Logger(
        subsystem: "com.codybontecou.healthmd",
        category: "ExportProfileCoordinator"
    )

    /// Debounce window for flushing edits back into the active profile.
    /// Profile switches and teardown call `flushEdits()` immediately.
    private static let editFlushInterval: TimeInterval = 0.6

    init(
        profileStore: ExportProfileStore,
        destinationStore: ProfileDestinationStore,
        googleDriveDestinationStore: GoogleDriveDestinationStore? = nil,
        scheduledEntryStore: ScheduledExportEntryStore,
        settings: AdvancedExportSettings,
        vaultManager: VaultManager,
        apiExportSettings: APIExportSettings,
        initialTarget: ExportTargetSelection,
        now: @escaping () -> Date = { Date() },
        agentDataGatewaySettings: AgentDataGatewaySettings? = nil,
        sharedSetupV2ExecutionGate: SharedSetupV2ExecutionGate? = nil,
        sharedSetupV2ProfileTransaction: SharedSetupV2ProfileTransaction? = nil
    ) {
        self.profileStore = profileStore
        self.destinationStore = destinationStore
        self.googleDriveDestinationStore = googleDriveDestinationStore ?? GoogleDriveDestinationStore()
        self.scheduledEntryStore = scheduledEntryStore
        self.settings = settings
        self.vaultManager = vaultManager
        self.apiExportSettings = apiExportSettings
        self.agentDataGatewaySettings = agentDataGatewaySettings ?? AgentDataGatewaySettings()
        self.now = now
        self.sharedSetupV2ExecutionGate = sharedSetupV2ExecutionGate
            ?? SharedSetupV2ExecutionGate()
        self.sharedSetupV2ProfileTransaction = sharedSetupV2ProfileTransaction
            ?? SharedSetupV2ProfileTransaction()

        bootstrapIfNeeded(initialTarget: initialTarget)
        removeKeystrokeAPIEndpointsIfNeeded()

        guard profileStore.unknownProfileRecordCount == 0 || profileStore.activeProfileID != nil,
              let activeID = profileStore.activeProfileID ?? profileStore.profiles.first?.id else {
            return
        }
        activate(profileID: activeID, adoptVault: true)
    }

    // MARK: - Upgrade cleanup

    /// Removes the per-keystroke endpoint rows Health.md 3.5 saved (see
    /// `APIEndpointKeystrokeCleanup`). Runs before activation adopts an
    /// endpoint, so the live Settings URL is still the pre-upgrade one. Skipped
    /// (and retried next launch) while any profile record is unreadable, since
    /// its endpoint binding cannot be proven.
    private func removeKeystrokeAPIEndpointsIfNeeded() {
        guard profileStore.unknownProfileRecordCount == 0 else { return }
        let referenced = Set(profileStore.profiles.compactMap(\.apiEndpointID))
        guard let removed = destinationStore.removeKeystrokeAPIEndpointsIfNeeded(
            referencedEndpointIDs: referenced,
            liveEndpointURLString: apiExportSettings.endpointURLString
        ) else { return }
        Self.logger.info("API endpoint keystroke cleanup removed \(removed, privacy: .public) saved endpoints")
    }

    // MARK: - Bootstrap

    /// Creates the migration Default profile on first profile-mode launch,
    /// binding the user's current vault folder and API endpoint so behavior
    /// is identical to the pre-profile single-destination state.
    private func bootstrapIfNeeded(initialTarget: ExportTargetSelection) {
        if profileStore.unknownProfileRecordCount > 0, profileStore.activeProfileID == nil {
            // Unknown/corrupt profile authority must never be replaced by a synthesized Default or
            // permit a legacy schedule to run live settings under another destination.
            var legacy = ExportSchedule.load()
            if legacy.isEnabled {
                legacy.isEnabled = false
                legacy.save()
            }
            return
        }
        guard profileStore.profiles.isEmpty, profileStore.unknownProfileRecordCount == 0 else { return }

        var folderVaultID: UUID?
        if let persisted = vaultManager.persistedVaultSnapshot() {
            let destination = destinationStore.upsertVault(
                name: persisted.displayName,
                standardizedPath: persisted.standardizedPath,
                bookmarkData: persisted.bookmarkData,
                identity: persisted.identity
            )
            folderVaultID = destination.id
        }

        var bootstrapAgentDataGatewayBinding: UUID?
        var apiEndpointID: UUID?
        let trimmedURL = apiExportSettings.endpointURLString
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedURL.isEmpty {
            let token = apiExportSettings.bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)
            let endpoint = destinationStore.upsertAPIEndpoint(
                name: String(localized: "Default Endpoint", comment: "Name of the API endpoint migrated from existing settings"),
                endpointURLString: trimmedURL,
                bearerToken: token.isEmpty ? nil : token
            )
            apiEndpointID = endpoint.id
        }

        // The gateway destination carries no credential in v1; migration
        // binds the live single-gateway state when one exists. The binding is
        // native store state (the ExportProfile payload is unchanged).
        let trimmedGatewayURL = agentDataGatewaySettings.endpointURLString
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedGatewayURL.isEmpty {
            let gateway = destinationStore.upsertAgentDataGateway(
                name: String(localized: "Default Gateway", comment: "Name of the Agent Data gateway migrated from existing settings"),
                endpointURLString: trimmedGatewayURL
            )
            bootstrapAgentDataGatewayBinding = gateway.id
        }

        let didCreate = profileStore.migrateDefaultProfileIfNeeded(
            settings: ExportSettingsSnapshot.from(settings),
            target: initialTarget,
            folderVaultID: folderVaultID,
            apiEndpointID: apiEndpointID
        )
        if didCreate, let bootstrapAgentDataGatewayBinding,
           let defaultProfileID = profileStore.activeProfileID {
            destinationStore.setAgentDataGatewayBinding(
                profileID: defaultProfileID,
                gatewayID: bootstrapAgentDataGatewayBinding
            )
        }

        // Phase 3: an enabled legacy schedule becomes the Default profile's
        // scheduled entry exactly once, then the legacy schedule is disabled
        // so exactly one runtime path (per-profile entries) owns scheduling
        // and the legacy configuration card no longer shows a duplicate.
        if didCreate, let defaultProfileID = profileStore.activeProfileID {
            let legacy = ExportSchedule.load()
            if scheduledEntryStore.migrateLegacyScheduleIfNeeded(
                legacy: legacy,
                defaultProfileID: defaultProfileID
            ) {
                var disabled = legacy
                disabled.isEnabled = false
                disabled.save()
            }
        }
    }

    // MARK: - Activation

    /// Switches the active profile: flushes outgoing edits, applies the new
    /// snapshot to the shared settings object, adopts its destination
    /// bindings, and publishes its target.
    @discardableResult
    func activate(profileID: UUID) -> Bool {
        activate(profileID: profileID, adoptVault: true)
    }

    @discardableResult
    private func activate(
        profileID: UUID,
        adoptVault: Bool,
        flushOutgoing: Bool = true
    ) -> Bool {
        if flushOutgoing { flushEdits() }
        guard !sharedSetupV2ExecutionGate.isExecutionBlocked(profileID: profileID),
              profileStore.activate(id: profileID),
              let profile = profileStore.profile(id: profileID) else { return false }

        settings.apply(snapshot: profile.settings)
        activeProfileName = profile.name
        activeTarget = profile.target
        observeEdits()

        if adoptVault {
            adoptVaultDestination(for: profile)
        }
        adoptAPIEndpoint(for: profile)
        adoptAgentDataGateway(for: profile)
        return true
    }

    func isProfileExecutionBlocked(_ profileID: UUID) -> Bool {
        sharedSetupV2ExecutionGate.isExecutionBlocked(profileID: profileID)
    }

    var isActiveProfileExecutionBlocked: Bool {
        guard let activeID = profileStore.activeProfileID else {
            return profileStore.hasProfiles
        }
        return isProfileExecutionBlocked(activeID)
    }

    private func adoptVaultDestination(for profile: ExportProfile) {
        vaultManager.adoptPersistedVault(
            destinationID: profile.folderVaultID,
            from: destinationStore
        )
    }

    private func adoptAPIEndpoint(for profile: ExportProfile) {
        guard let bindingID = profile.apiEndpointID,
              let endpoint = destinationStore.apiEndpoint(id: bindingID) else { return }
        apiExportSettings.endpointURLString = endpoint.endpointURLString
        apiExportSettings.bearerToken = destinationStore.token(for: endpoint.id) ?? ""
    }

    private func adoptAgentDataGateway(for profile: ExportProfile) {
        guard let bindingID = destinationStore.agentDataGatewayBinding(profileID: profile.id),
              let gateway = destinationStore.agentDataGateway(id: bindingID) else { return }
        agentDataGatewaySettings.endpointURLString = gateway.endpointURLString
    }

    // MARK: - Edit flush

    /// The live settings as a snapshot, keeping the profile fields the live settings
    /// don't carry. A profile's own subfolder lives only in its snapshot, so a plain
    /// `from(settings)` would write nil over it on every flush of the active profile.
    private func liveSnapshot(keepingFieldsOf profile: ExportProfile?) -> ExportSettingsSnapshot {
        ExportSettingsSnapshot.from(settings, healthSubfolder: profile?.settings.healthSubfolder)
    }

    private func observeEdits() {
        flushCancellable = settings.objectWillChange
            .debounce(for: .seconds(Self.editFlushInterval), scheduler: RunLoop.main)
            .sink { [weak self] _ in
                self?.flushEdits()
            }
    }

    /// Freezes the current shared settings into the active profile. Called
    /// debounced on edits, immediately on profile switch, and by containers
    /// before exports or teardown. The snapshot round-trip preserves renderer
    /// authority and timezone provenance.
    /// Name of the shared folder chosen in Settings, which profiles without their own
    /// folder write to; nil before one is chosen.
    var sharedFolderName: String? {
        vaultManager.hasVaultSelection ? vaultManager.vaultName : nil
    }

    func flushEdits() {
        // Keep observing later edits. This cancellable owns the subscription,
        // not just the currently debounced save.
        guard let activeID = profileStore.activeProfileID,
              !isProfileExecutionBlocked(activeID) else { return }
        profileStore.updateSettings(
            id: activeID,
            settings: liveSnapshot(keepingFieldsOf: profileStore.profile(id: activeID))
        )
    }

    // MARK: - Target changes

    /// Called by containers when the user changes the export target control
    /// while a profile is active.
    func userSelectedTarget(_ target: ExportTargetSelection) {
        guard let activeID = profileStore.activeProfileID,
              !isProfileExecutionBlocked(activeID) else { return }
        profileStore.updateTarget(id: activeID, target: target)
        activeTarget = target
    }

    // MARK: - Destination changes

    /// Commits a standard folder-picker result into both the live vault state
    /// and the active profile destination. Binding occurs only after bookmark
    /// and trusted-selection persistence succeeds, so a denied replacement
    /// cannot displace the profile's prior valid folder.
    @discardableResult
    func selectVaultFolder(_ url: URL) -> Bool {
        guard vaultManager.setVaultFolder(url) else { return false }
        vaultFolderWasSelected()
        return true
    }

    /// Persists the live vault as the active profile's bound destination.
    /// Re-selecting a folder already stored reuses its destination row.
    func vaultFolderWasSelected() {
        guard let activeID = profileStore.activeProfileID,
              let persisted = vaultManager.persistedVaultSnapshot() else { return }

        let destination = destinationStore.upsertVault(
            name: persisted.displayName,
            standardizedPath: persisted.standardizedPath,
            bookmarkData: persisted.bookmarkData,
            identity: persisted.identity
        )
        if isProfileExecutionBlocked(activeID) {
            try? confirmFolderRebind(profileID: activeID, destinationID: destination.id)
        } else {
            profileStore.setFolderBinding(profileID: activeID, destinationID: destination.id)
        }
    }

    /// Explicit local folder confirmation. Merely editing, opening, or
    /// renaming a profile never reaches this API.
    func confirmFolderRebind(profileID: UUID, destinationID: UUID) throws {
        guard destinationStore.vault(id: destinationID) != nil,
              let prior = profileStore.profile(id: profileID),
              prior.target == .localIPhoneFolder,
              profileStore.setFolderBinding(
                profileID: profileID,
                destinationID: destinationID
              ),
              profileStore.profile(id: profileID)?.folderVaultID == destinationID else {
            throw SharedSetupV2ExecutionGateError.rebindNotConfirmed
        }
        do {
            try sharedSetupV2ExecutionGate.confirmRebind(
                profileID: profileID,
                confirmation: .deviceFolder(destinationID: destinationID)
            )
        } catch {
            guard profileStore.setFolderBinding(
                profileID: profileID,
                destinationID: prior.folderVaultID
            ), profileStore.profile(id: profileID)?.folderVaultID == prior.folderVaultID else {
                throw SharedSetupV2ExecutionGateError.persistenceVerificationFailed
            }
            throw error
        }
        if profileStore.activeProfileID == profileID {
            _ = activate(profileID: profileID, adoptVault: true, flushOutgoing: false)
        }
    }

    /// API URLs alone are insufficient. The caller must finish a local
    /// credential-confirmation flow and pass that explicit result here.
    func confirmAPIEndpointRebind(
        profileID: UUID,
        endpointID: UUID,
        credentialsConfirmed: Bool
    ) throws {
        guard credentialsConfirmed,
              destinationStore.apiEndpoint(id: endpointID) != nil,
              let prior = profileStore.profile(id: profileID),
              prior.target == .apiEndpoint,
              profileStore.setAPIEndpointBinding(profileID: profileID, endpointID: endpointID),
              profileStore.profile(id: profileID)?.apiEndpointID == endpointID else {
            throw SharedSetupV2ExecutionGateError.rebindNotConfirmed
        }
        do {
            try sharedSetupV2ExecutionGate.confirmRebind(
                profileID: profileID,
                confirmation: .apiEndpoint(
                    endpointID: endpointID,
                    credentialsConfirmed: true
                )
            )
        } catch {
            guard profileStore.setAPIEndpointBinding(
                profileID: profileID,
                endpointID: prior.apiEndpointID
            ), profileStore.profile(id: profileID)?.apiEndpointID == prior.apiEndpointID else {
                throw SharedSetupV2ExecutionGateError.persistenceVerificationFailed
            }
            throw error
        }
        if profileStore.activeProfileID == profileID {
            _ = activate(profileID: profileID, adoptVault: false, flushOutgoing: false)
        }
    }

    /// Connected Mac intent requires an explicit local pairing/rebind hook.
    func confirmConnectedMacRebind(
        profileID: UUID,
        pairingConfirmed: Bool
    ) throws {
        guard pairingConfirmed,
              profileStore.profile(id: profileID)?.target == .connectedMac else {
            throw SharedSetupV2ExecutionGateError.rebindNotConfirmed
        }
        try sharedSetupV2ExecutionGate.confirmRebind(
            profileID: profileID,
            confirmation: .connectedMac(pairingConfirmed: true)
        )
        if profileStore.activeProfileID == profileID {
            _ = activate(profileID: profileID, adoptVault: false, flushOutgoing: false)
        }
    }

    /// Imports a freshly picked folder into the shared destination store for
    /// the profile editor — without touching the live shared vault. Returns
    /// the destination id for the editor draft's folder binding; the binding
    /// only reaches live state when saving an active profile adopts it.
    /// Re-selecting an already-saved folder reuses its destination row.
    @discardableResult
    func importFolderSelection(_ url: URL) -> UUID? {
        guard let selection = vaultManager.selectionMetadata(for: url) else { return nil }
        let destination = destinationStore.upsertVault(
            name: selection.displayName,
            standardizedPath: selection.standardizedPath,
            bookmarkData: selection.bookmarkData,
            identity: selection.identity
        )
        return destination.id
    }

    /// Imports a newly configured API endpoint into the shared destination
    /// store for the profile editor — without touching the live shared
    /// endpoint settings. The bearer token is stored in the destination
    /// store's Keychain-backed token slot. Re-entering an already-saved URL
    /// reuses its endpoint row. Returns the endpoint id for the editor
    /// draft's binding; the binding only reaches live state when saving an
    /// active profile adopts it.
    @discardableResult
    func importAPIEndpointSelection(
        name: String,
        endpointURLString: String,
        bearerToken: String?
    ) -> UUID? {
        let trimmedURL = endpointURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty else { return nil }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        // Upsert overwrites the row's name, so an empty form name must fall
        // back to the existing row's name (then the URL) rather than blank it.
        let existing = destinationStore.apiEndpoint(id: destinationStore.apiEndpoints.first {
            $0.endpointURLString.trimmingCharacters(in: .whitespacesAndNewlines)
                .caseInsensitiveCompare(trimmedURL) == .orderedSame
        }?.id)?.name
        let resolvedName = !trimmedName.isEmpty
            ? trimmedName
            : (existing ?? trimmedURL)
        let endpoint = destinationStore.upsertAPIEndpoint(
            name: resolvedName,
            endpointURLString: trimmedURL,
            bearerToken: bearerToken
        )
        return endpoint.id
    }

    /// Called when the live API settings change while a profile is active
    /// (Settings > API endpoint, which edits the active automation only).
    ///
    /// When no other automation uses the active profile's bound endpoint, the
    /// endpoint is edited in place, keeping its name. When it is shared (for
    /// example with the automation this one was duplicated from), a new URL
    /// saves or reuses a separate endpoint and rebinds only the active profile,
    /// as 3.5 did, so the other automations keep sending where they did.
    /// Deliberate shared edits go through `saveAPIEndpoint(editingID:)`, whose
    /// editor lists every automation the change applies to. Saved endpoints
    /// are unique by URL and own their token, so a token-only change to a
    /// shared endpoint still reaches every automation using that URL; the
    /// Settings sheet says so (`otherProfileNamesSharingActiveAPIEndpoint()`).
    func apiEndpointDidChange() {
        guard let activeID = profileStore.activeProfileID,
              !isProfileExecutionBlocked(activeID) else { return }

        let trimmedURL = apiExportSettings.endpointURLString
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty else { return }

        let token = apiExportSettings.bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if let boundID = profileStore.profile(id: activeID)?.apiEndpointID,
           let bound = destinationStore.apiEndpoint(id: boundID),
           !profileStore.profiles.contains(where: { $0.id != activeID && $0.apiEndpointID == boundID }),
           destinationStore.updateAPIEndpoint(
               id: bound.id,
               name: bound.name,
               endpointURLString: trimmedURL,
               bearerToken: token.isEmpty ? nil : token
           ) {
            return
        }
        let existingName = destinationStore.apiEndpoints.first {
            $0.endpointURLString.caseInsensitiveCompare(trimmedURL) == .orderedSame
        }?.name
        let endpoint = destinationStore.upsertAPIEndpoint(
            name: existingName ?? (URL(string: trimmedURL)?.host ?? trimmedURL),
            endpointURLString: trimmedURL,
            bearerToken: token.isEmpty ? nil : token
        )
        profileStore.setAPIEndpointBinding(profileID: activeID, endpointID: endpoint.id)
    }

    /// Revokes/removes one local Drive authority without deleting remote files. Every profile
    /// referencing it becomes explicitly unbound and its schedule is paused; no fallback target
    /// is selected.
    func disconnectGoogleDrive(
        destinationID: UUID,
        manager: GoogleDriveConnectionManager? = nil,
        commitAllowed: @MainActor () -> Bool = {
            !UserDefaults.standard.bool(forKey: ConfigurationProtectionManager.storageKey)
        }
    ) async throws {
        try Task.checkCancellation()
        guard commitAllowed() else { throw CancellationError() }
        let manager = manager ?? GoogleDriveConnectionManager(destinationStore: googleDriveDestinationStore)
        try await manager.disconnect(destinationID: destinationID, commitAllowed: commitAllowed)
        // Detach only after revocation and current admission. No suspension between this check
        // and any profile/schedule writes; a denied delayed revocation leaves them untouched.
        try Task.checkCancellation()
        guard commitAllowed() else { throw CancellationError() }
        for profile in profileStore.profiles where profile.googleDriveDestinationID == destinationID {
            _ = profileStore.setGoogleDriveBinding(profileID: profile.id, destinationID: nil)
            _ = scheduledEntryStore.update(profileID: profile.id) { $0.isEnabled = false }
        }
    }

    /// Points a profile at a connected Google Drive folder and makes it upload there.
    /// Used by onboarding, which configures the Default automation directly.
    @discardableResult
    func bindGoogleDrive(_ destinationID: UUID, toProfile profileID: UUID) -> Bool {
        googleDriveDestinationStore.reload()
        guard googleDriveDestinationStore.destination(id: destinationID) != nil,
              !isProfileExecutionBlocked(profileID),
              profileStore.updateTarget(id: profileID, target: .googleDrive),
              profileStore.setGoogleDriveBinding(profileID: profileID, destinationID: destinationID) else { return false }
        if profileStore.activeProfileID == profileID { activeTarget = .googleDrive }
        return true
    }

    // MARK: - Saved API endpoints

    /// Creates a saved endpoint, or edits `editingID` in place so the change
    /// applies to every automation bound to it. Returns the endpoint id, or nil
    /// when the URL is empty or already used by another saved endpoint.
    @discardableResult
    func saveAPIEndpoint(
        editingID: UUID?,
        name: String,
        endpointURLString: String,
        bearerToken: String?
    ) -> UUID? {
        if let editingID {
            guard destinationStore.updateAPIEndpoint(
                id: editingID,
                name: name,
                endpointURLString: endpointURLString,
                bearerToken: bearerToken
            ) else { return nil }
            readoptActiveEndpointIfBound(to: editingID)
            return editingID
        }
        return importAPIEndpointSelection(
            name: name,
            endpointURLString: endpointURLString,
            bearerToken: bearerToken
        )
    }

    /// Points a profile at a saved endpoint and makes it send to the API.
    @discardableResult
    func bindAPIEndpoint(_ endpointID: UUID, toProfile profileID: UUID) -> Bool {
        guard destinationStore.apiEndpoint(id: endpointID) != nil,
              !isProfileExecutionBlocked(profileID),
              profileStore.updateTarget(id: profileID, target: .apiEndpoint),
              profileStore.setAPIEndpointBinding(profileID: profileID, endpointID: endpointID) else { return false }
        if profileStore.activeProfileID == profileID {
            activeTarget = .apiEndpoint
            readoptActiveEndpointIfBound(to: endpointID)
        }
        return true
    }

    /// Deletes a saved endpoint and unbinds every automation that used it.
    /// When the active profile or the live settings pointed at it, the live
    /// settings are cleared so nothing is ever sent to a different endpoint.
    func deleteAPIEndpoint(id: UUID) {
        guard let endpoint = destinationStore.apiEndpoint(id: id) else { return }
        let liveMatches = apiExportSettings.endpointURLString
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .caseInsensitiveCompare(endpoint.endpointURLString) == .orderedSame
        let affected = profileStore.profiles.filter { $0.apiEndpointID == id }.map(\.id)
        for profileID in affected {
            profileStore.setAPIEndpointBinding(profileID: profileID, endpointID: nil)
        }
        destinationStore.deleteAPIEndpoint(id: id)
        if liveMatches || affected.contains(where: { $0 == profileStore.activeProfileID }) {
            apiExportSettings.endpointURLString = ""
            apiExportSettings.bearerToken = ""
        }
    }

    /// Names of the automations bound to a saved endpoint, in list order.
    func profileNames(usingAPIEndpoint id: UUID) -> [String] {
        profileStore.profiles.filter { $0.apiEndpointID == id }.map(\.name)
    }

    /// Names of the other automations bound to the active profile's endpoint,
    /// in list order. Empty when the active profile has no endpoint or is its
    /// only user.
    func otherProfileNamesSharingActiveAPIEndpoint() -> [String] {
        guard let active = profileStore.activeProfile,
              let endpointID = active.apiEndpointID else { return [] }
        return profileStore.profiles
            .filter { $0.id != active.id && $0.apiEndpointID == endpointID }
            .map(\.name)
    }

    private func readoptActiveEndpointIfBound(to endpointID: UUID) {
        guard let activeID = profileStore.activeProfileID,
              let active = profileStore.profile(id: activeID),
              active.apiEndpointID == endpointID else { return }
        adoptAPIEndpoint(for: active)
    }

    /// Imports a newly configured Agent Data gateway into the shared
    /// destination store for the profile editor — without touching the live
    /// shared gateway settings. Re-entering an already-saved URL reuses its
    /// gateway row. Returns the gateway id for the editor draft's binding;
    /// the binding only reaches live state when saving an active profile
    /// adopts it.
    @discardableResult
    func importAgentDataGatewaySelection(
        name: String,
        endpointURLString: String
    ) -> UUID? {
        let trimmedURL = endpointURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty else { return nil }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        // Upsert overwrites the row's name, so an empty form name must fall
        // back to the existing row's name (then the URL) rather than blank it.
        let existing = destinationStore.agentDataGateway(id: destinationStore.agentDataGateways.first {
            $0.endpointURLString.trimmingCharacters(in: .whitespacesAndNewlines)
                .caseInsensitiveCompare(trimmedURL) == .orderedSame
        }?.id)?.name
        let resolvedName = !trimmedName.isEmpty
            ? trimmedName
            : (existing ?? trimmedURL)
        let gateway = destinationStore.upsertAgentDataGateway(
            name: resolvedName,
            endpointURLString: trimmedURL
        )
        return gateway.id
    }

    /// Called when Agent Data gateway settings change while a profile is
    /// active. Upserts the gateway and binds it to the active profile.
    func agentDataGatewayDidChange() {
        guard let activeID = profileStore.activeProfileID,
              !isProfileExecutionBlocked(activeID) else { return }

        let trimmedURL = agentDataGatewaySettings.endpointURLString
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty else { return }

        let gateway = destinationStore.upsertAgentDataGateway(
            name: trimmedURL,
            endpointURLString: trimmedURL
        )
        destinationStore.setAgentDataGatewayBinding(profileID: activeID, gatewayID: gateway.id)
    }

    // MARK: - Profile management

    /// Creates a new profile from the flushed live settings with an explicit
    /// name, target, and destination binding — the creation-form path. When a
    /// folder binding is chosen, activation adopts it so the Export tab's
    /// live state matches the profile the user just configured.
    @discardableResult
    func createProfile(
        name: String,
        target: ExportTargetSelection,
        folderVaultID: UUID? = nil,
        googleDriveDestinationID: UUID? = nil,
        apiEndpointID: UUID? = nil,
        agentDataGatewayID: UUID? = nil,
        settings newSettings: ExportSettingsSnapshot? = nil
    ) -> ExportProfile? {
        flushEdits()
        guard let source = profileStore.activeProfile,
              !isProfileExecutionBlocked(source.id) else { return nil }
        let created = profileStore.add(
            name: name,
            settings: newSettings ?? liveSnapshot(keepingFieldsOf: source),
            target: target,
            folderVaultID: folderVaultID,
            apiEndpointID: target == .apiEndpoint ? apiEndpointID : nil,
            googleDriveDestinationID: googleDriveDestinationID
        )
        if target == .agentDataGateway {
            let resolvedGatewayID = agentDataGatewayID
                ?? destinationStore.agentDataGatewayBinding(profileID: source.id)
            destinationStore.setAgentDataGatewayBinding(
                profileID: created.id,
                gatewayID: resolvedGatewayID
            )
        }
        activate(profileID: created.id, adoptVault: folderVaultID != nil)
        return created
    }

    /// Prefill suggestion for the creation form: "Profile", then "Profile 2",
    /// "Profile 3", … skipping names already taken (case-insensitive).
    func suggestedProfileName() -> String {
        let taken = Set(
            profileStore.profiles
                .map { $0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        )
        guard !taken.contains("profile") else {
            var counter = 2
            while taken.contains("profile \(counter)") { counter += 1 }
            return "Profile \(counter)"
        }
        return "Profile"
    }

    /// Live creation-form overlap preview: names of existing profiles whose
    /// exports would write the same files as a candidate with this target,
    /// folder binding, and the flushed live settings the form will save.
    func overlapPreviewNames(
        target: ExportTargetSelection,
        folderVaultID: UUID?,
        googleDriveDestinationID: UUID? = nil
    ) -> [String] {
        overlapPreviewNames(
            target: target,
            folderVaultID: folderVaultID,
            googleDriveDestinationID: googleDriveDestinationID,
            settings: liveSnapshot(keepingFieldsOf: profileStore.activeProfile)
        )
    }

    /// Overlap preview with an explicit settings override — the profile
    /// editor passes its draft so the warning tracks in-progress edits, and the
    /// edited profile's ID so its saved copy is not reported as an overlap.
    func overlapPreviewNames(
        target: ExportTargetSelection,
        folderVaultID: UUID?,
        googleDriveDestinationID: UUID? = nil,
        settings: ExportSettingsSnapshot,
        editingProfileID: UUID? = nil
    ) -> [String] {
        let candidateID = UUID()
        let identities = profilePathIdentities().filter { $0.profileID != editingProfileID } + [
            ExportProfileOverlapDetector.ProfilePathIdentity(
                profileID: candidateID,
                name: "",
                target: target,
                settings: settings,
                destinationRootKey: destinationRootKey(
                    target: target,
                    folderVaultID: folderVaultID,
                    googleDriveDestinationID: googleDriveDestinationID
                )
            )
        ]
        return ExportProfileOverlapDetector.overlappingProfileNames(
            for: candidateID,
            among: identities
        )
    }

    /// Creates a new profile duplicating the active profile's current frozen
    /// state and destinations, then activates it.
    @discardableResult
    func addProfileDuplicatingActive() -> ExportProfile? {
        guard let source = profileStore.activeProfile,
              !isProfileExecutionBlocked(source.id) else { return nil }
        let copy = profileStore.add(
            name: source.name,
            settings: liveSnapshot(keepingFieldsOf: source),
            target: source.target,
            folderVaultID: source.folderVaultID,
            apiEndpointID: source.apiEndpointID,
            googleDriveDestinationID: source.googleDriveDestinationID
        )
        if source.target == .agentDataGateway,
           let bindingID = destinationStore.agentDataGatewayBinding(profileID: source.id) {
            destinationStore.setAgentDataGatewayBinding(
                profileID: copy.id,
                gatewayID: bindingID
            )
        }
        activate(profileID: copy.id, adoptVault: false)
        return copy
    }

    /// Duplicates an arbitrary profile (including destination bindings)
    /// without activating the copy. The copy starts unscheduled; activating
    /// it later adopts its destinations like any other switch.
    @discardableResult
    func duplicateProfile(id: UUID) -> ExportProfile? {
        guard !isProfileExecutionBlocked(id) else { return nil }
        guard let copy = profileStore.duplicate(id: id) else { return nil }
        if let bindingID = destinationStore.agentDataGatewayBinding(profileID: id) {
            destinationStore.setAgentDataGatewayBinding(
                profileID: copy.id,
                gatewayID: bindingID
            )
        }
        return copy
    }

    /// Deletes a profile (forbidden for the last remaining profile by the
    /// store) and activates the first remaining profile. The profile's
    /// scheduled entry is removed so no orphaned automation survives the
    /// profile, and the Shared Setup v2 sidecar is compacted so no stale
    /// retained-intent row or blocked-set entry outlives the profile.
    /// Returns false when deletion was refused.
    @discardableResult
    func deleteProfile(id: UUID) -> Bool {
        let wasActive = profileStore.activeProfileID == id
        guard profileStore.delete(id: id) else { return false }
        _ = scheduledEntryStore.delete(profileID: id)
        // Incremental anchors and the sample-day index belong to the deleted profile.
        IncrementalScheduledExportStore().remove(profileID: id)
        // Its run history goes with it; a myself.md connection is revoked
        // (data already sent stays on myself.md, as with Stop sending).
        AutomationRunStore.shared.deleteAutomation(id.uuidString.lowercased())
        if MyselfMdConnectionStore.shared.record(profileID: id) != nil {
            Task { await MyselfMdConnector().disconnect(profileID: id) }
        }
        compactSharedSetupV2Sidecar(afterDeleting: id)
        // Deleting another profile leaves the active one alone. Deleting the active one
        // hands over to the next without flushing: the live settings still hold the
        // deleted profile's values, and the store has already pointed the active id at
        // the next profile, so a flush would write them into that profile.
        guard wasActive, let next = profileStore.profiles.first else { return true }
        activate(profileID: next.id, adoptVault: true, flushOutgoing: false)
        return true
    }

    /// Chosen failure semantics for sidecar compaction on deletion: the
    /// deletion stands and a compaction failure leaves stale-but-inert
    /// sidecar state, logged for observability. Apple's native profile store,
    /// scheduled-entry store, and Shared Setup v2 keys are separate stores,
    /// so the cross-store atomicity Android gets from its single DataStore
    /// edit (`ExportProfileRepository.delete`) is not achievable here, and
    /// the native deletion has already succeeded by the time compaction
    /// runs — reporting the whole delete as failed would lie about state.
    /// The stale state is inert by construction:
    /// - `SharedSetupV2ProfileTransaction` read paths already treat rows and
    ///   blocked ids whose profile no longer exists as deleted state.
    /// - Native profile ids are freshly generated UUIDs, so a stale blocked
    ///   id can never be inherited by a future profile.
    /// - The next successful deletion retries compaction against the same
    ///   keys, so the bounded store still converges on hygiene.
    private func compactSharedSetupV2Sidecar(afterDeleting profileID: UUID) {
        do {
            _ = try sharedSetupV2ProfileTransaction.compactAfterProfileDeletion(
                profileID: profileID
            )
        } catch {
            Self.logger.error(
                "Shared Setup v2 sidecar compaction failed after profile deletion: \(String(describing: error), privacy: .public)"
            )
        }
    }

    @discardableResult
    func renameProfile(id: UUID, to name: String) -> String? {
        let renamed = profileStore.rename(id: id, to: name)
        if id == profileStore.activeProfileID, renamed != nil {
            activeProfileName = renamed
        }
        return renamed
    }

    /// Full profile update from the editor sheet: identity, destination
    /// bindings, and the frozen settings snapshot in one save. Editing the
    /// active profile also syncs the shared live settings and adopts the new
    /// bindings so the Export tab reflects the edit immediately; editing a
    /// non-active profile never touches live state.
    @discardableResult
    func updateProfile(
        id: UUID,
        name: String,
        target: ExportTargetSelection,
        folderVaultID: UUID?,
        apiEndpointID: UUID?,
        googleDriveDestinationID: UUID? = nil,
        agentDataGatewayID: UUID? = nil,
        settings newSettings: ExportSettingsSnapshot
    ) -> ExportProfile? {
        guard profileStore.profile(id: id) != nil else { return nil }

        _ = profileStore.rename(id: id, to: name)
        _ = profileStore.updateTarget(id: id, target: target)
        _ = profileStore.setFolderBinding(
            profileID: id,
            destinationID: target == .localIPhoneFolder ? folderVaultID : nil
        )
        _ = profileStore.setAPIEndpointBinding(
            profileID: id,
            endpointID: target == .apiEndpoint ? apiEndpointID : nil
        )
        _ = profileStore.setGoogleDriveBinding(
            profileID: id,
            destinationID: target == .googleDrive ? googleDriveDestinationID : nil
        )
        destinationStore.setAgentDataGatewayBinding(
            profileID: id,
            gatewayID: target == .agentDataGateway ? agentDataGatewayID : nil
        )
        _ = profileStore.updateSettings(id: id, settings: newSettings)

        guard let updated = profileStore.profile(id: id) else { return nil }
        guard id == profileStore.activeProfileID,
              !isProfileExecutionBlocked(id) else { return updated }

        // Active-profile sync: live settings, published identity, and the
        // bound destinations must match what the editor just saved. No
        // flushEdits first — the live settings are about to be replaced by
        // the saved snapshot, so flushing would only write stale values.
        settings.apply(snapshot: newSettings)
        activeProfileName = updated.name
        activeTarget = updated.target
        if folderVaultID != nil {
            adoptVaultDestination(for: updated)
        }
        if apiEndpointID != nil {
            adoptAPIEndpoint(for: updated)
        }
        if agentDataGatewayID != nil {
            adoptAgentDataGateway(for: updated)
        }
        return updated
    }

    // MARK: - Output path overlap

    /// Path identities for every profile, resolving each local-folder
    /// profile's effective destination root: its bound vault when one is
    /// bound, otherwise the live shared vault (unbound profiles export
    /// through the legacy shared vault state). Connected Mac profiles share
    /// the Mac's single selected destination; API endpoints upload rather
    /// than write files and never participate.
    func profilePathIdentities() -> [ExportProfileOverlapDetector.ProfilePathIdentity] {
        let liveVaultRoot = vaultManager.vaultURL?.standardizedFileURL.path
            ?? vaultManager.pathForDisplay
        return profileStore.profiles.map { profile in
            ExportProfileOverlapDetector.ProfilePathIdentity(
                profileID: profile.id,
                name: profile.name,
                target: profile.target,
                settings: profile.settings,
                destinationRootKey: destinationRootKey(
                    target: profile.target,
                    folderVaultID: profile.folderVaultID,
                    googleDriveDestinationID: profile.googleDriveDestinationID,
                    liveVaultRoot: liveVaultRoot
                )
            )
        }
    }

    /// Names of other profiles whose exports write the same files for shared
    /// dates (same destination root and identical rendered output paths).
    /// Surfaced when a profile is created or duplicated and as a persistent
    /// detail-card warning, because profile names never appear in file paths
    /// and the collision is otherwise invisible until files are overwritten.
    func overlappingProfileNames(for profileID: UUID) -> [String] {
        ExportProfileOverlapDetector.overlappingProfileNames(
            for: profileID,
            among: profilePathIdentities()
        )
    }

    private func destinationRootKey(
        target: ExportTargetSelection,
        folderVaultID: UUID?,
        googleDriveDestinationID: UUID? = nil,
        liveVaultRoot: String? = nil
    ) -> String? {
        switch target {
        case .localIPhoneFolder:
            if let vault = destinationStore.vault(id: folderVaultID) {
                return vault.standardizedPath
            }
            return liveVaultRoot
                ?? vaultManager.vaultURL?.standardizedFileURL.path
                ?? vaultManager.pathForDisplay
        case .connectedMac:
            return ExportProfileOverlapDetector.connectedMacRootKey
        case .apiEndpoint, .agentDataGateway, .myselfMd:
            // Upload destinations never write local files.
            return nil
        case .googleDrive:
            guard googleDriveDestinationStore.destination(id: googleDriveDestinationID) != nil,
                  let googleDriveDestinationID else { return nil }
            return "google-drive:\(googleDriveDestinationID.uuidString.lowercased())"
        }
    }
}
