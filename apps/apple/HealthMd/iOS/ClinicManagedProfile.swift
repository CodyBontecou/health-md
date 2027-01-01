#if os(iOS)

import Foundation

/// The one managed clinic export profile (daily-connection.md, "What the phone does").
///
/// It is derived from the clinic status, never edited on its own: API endpoint = the grant
/// endpoint, the types and daily time the patient chose (`ClinicDataChoice`, kept in the secure
/// clinic record). Sharing off, no choice or no policy pauses it; the end of sponsorship removes
/// it. Local data is never touched.
@MainActor
enum ClinicManagedProfile {
    static let profileIDKey = "clinicManagedProfile.profileID.v1"

    static func profileID(defaults: UserDefaults = .standard) -> UUID? {
        defaults.string(forKey: profileIDKey).flatMap(UUID.init(uuidString:))
    }

    static func isManaged(_ profileID: UUID, defaults: UserDefaults = .standard) -> Bool {
        self.profileID(defaults: defaults) == profileID
    }

    /// The saved endpoint the managed profile sends to; other screens show it read-only.
    static func managedEndpointID(coordinator: ExportProfileCoordinator,
                                  defaults: UserDefaults = .standard) -> UUID? {
        profileID(defaults: defaults).flatMap { coordinator.profileStore.profile(id: $0)?.apiEndpointID }
    }

    /// The clinic's name when `urlString` is the managed profile's clinic endpoint (canonical
    /// match), so endpoint screens show "Managed by <clinic>" instead of editable fields.
    static func managingClinic(forEndpoint urlString: String, defaults: UserDefaults = .standard) -> String? {
        let status = ClinicSponsorshipManager.shared.status
        guard ClinicAccessFeature.isEnabled, profileID(defaults: defaults) != nil, status.active,
              let clinic = status.clinicName, let approved = status.endpoint,
              let lhs = ClinicExportAuthorization.canonicalClinicEndpoint(urlString),
              lhs == ClinicExportAuthorization.canonicalClinicEndpoint(approved) else { return nil }
        return clinic
    }

    /// Brings the managed profile in line with the clinic status. Returns true when schedules changed.
    @discardableResult
    static func reconcile(status: ClinicSponsorshipStatus, coordinator: ExportProfileCoordinator,
                          settings: AdvancedExportSettings, defaults: UserDefaults = .standard) -> Bool {
        if !status.storageUnavailable { guardStatus = status }
        let store = coordinator.profileStore
        let existing = profileID(defaults: defaults).flatMap { store.profile(id: $0) }
        guard status.active, let endpoint = status.endpoint, let name = status.clinicName else {
            guard let existing else {
                if !status.hasMembership { defaults.removeObject(forKey: profileIDKey) }
                return false
            }
            // A grant that ran out keeps the schedule: each send renews it first, and pausing would
            // cancel the background wake-up that does so. Only the end of the membership removes it.
            if status.grantLapsed { return false }
            if status.hasMembership || status.storageUnavailable {
                return coordinator.scheduledEntryStore.update(profileID: existing.id) { $0.isEnabled = false }
            }
            return remove(existing, coordinator: coordinator, defaults: defaults)
        }
        guard status.policy != nil, let choice = status.choice, !choice.types.isEmpty else {
            // No applicable policy, or nothing chosen: pause; never fall back to a patient-built profile.
            guard let existing else { return false }
            return coordinator.scheduledEntryStore.update(profileID: existing.id) { $0.isEnabled = false }
        }
        guard let endpointID = coordinator.importAPIEndpointSelection(
            name: name, endpointURLString: endpoint, bearerToken: nil) else { return false }
        let selection = MetricSelectionSnapshot(enabledMetricIDs: choice.dailyTypes,
            enabledCategoryIDs: ClinicDataCatalog.categoryIDs(choice.dailyTypes))
        if let existing {
            var snapshot = existing.settings
            snapshot.setMetricSelection(selection)
            // Nothing beyond the choice, and none of the patient's own extras (S4).
            snapshot = choice.narrowed(snapshot)
            if snapshot != existing.settings || existing.apiEndpointID != endpointID || existing.target != .apiEndpoint {
                _ = coordinator.updateProfile(id: existing.id, name: existing.name, target: .apiEndpoint,
                    folderVaultID: nil, apiEndpointID: endpointID, settings: snapshot)
            }
            return upsertSchedule(profileID: existing.id, choice: choice, enabled: status.managedProfileMaySend,
                                  coordinator: coordinator)
        }

        var snapshot = ExportSettingsSnapshot.from(settings)
        snapshot.setMetricSelection(selection)
        // The managed profile never inherits the patient's advanced settings (S4).
        snapshot = choice.narrowed(snapshot)
        let previousActive = store.activeProfileID
        guard let created = coordinator.createProfile(name: uniqueName(name, in: store), target: .apiEndpoint,
            apiEndpointID: endpointID, settings: snapshot) else { return false }
        defaults.set(created.id.uuidString, forKey: profileIDKey)
        // Creating activates the new profile; the patient's own automation stays the active one.
        if let previousActive, previousActive != created.id { _ = coordinator.activate(profileID: previousActive) }
        return upsertSchedule(profileID: created.id, choice: choice, enabled: status.managedProfileMaySend,
                              coordinator: coordinator)
    }

    // MARK: - Outside views (S1, S2, S8)

    /// True when a send for this profile and endpoint is clinic-bound (S1): the managed profile,
    /// or any clinic endpoint. Such a send needs the clinic's grant, consent and sharing on.
    static func isClinicBound(profileID: UUID?, endpoint: String?, defaults: UserDefaults = .standard) -> Bool {
        if let profileID, isManaged(profileID, defaults: defaults) { return true }
        return endpoint.map { ClinicSponsorshipManager.shared.isClinicEndpoint($0) } ?? false
    }

    /// The managed profile follows every clinic status change from the manager, also in a
    /// background launch with no view (S2). Uses plain stores: no coordinator, no UI.
    /// - Access ended or the patient left: pause it, clear its clinic endpoint (even when it is the
    ///   only profile), drop its pending recovery, and turn refresh requests off.
    /// - The grant ran out while still a member: keep it. The next send renews the grant first.
    /// - Sharing off, nothing chosen or no applied policy: pause it. All clear again: resume it.
    /// The foreground reconcile (`reconcile`) still creates, updates and finally removes it.
    static func applyOutsideViews(_ status: ClinicSponsorshipStatus) {
        let changed = applyOutsideViews(status, defaults: .standard, profiles: ExportProfileStore(),
            entries: ScheduledExportEntryStore(), destinations: ProfileDestinationStore())
        let ended = !status.active && !status.hasMembership
        guard changed || ended, !TestMode.isUnitTesting else { return }
        // Deferred: the manager may publish while SchedulingManager itself is starting.
        Task { @MainActor in
            if ended, let id = profileID() {
                try? SchedulingManager.shared.discardPendingRecovery(profileID: id)
            }
            if changed, !TestMode.suppressesRuntimeServices { SchedulingManager.shared.refreshScheduledAutomation() }
            await ClinicSyncDoorbellManager.shared.reconcile()
        }
    }

    /// Store-only part of `applyOutsideViews`; returns true when a schedule or binding changed.
    @discardableResult
    static func applyOutsideViews(_ status: ClinicSponsorshipStatus, defaults: UserDefaults,
                                  profiles: ExportProfileStore, entries: ScheduledExportEntryStore,
                                  destinations: ProfileDestinationStore) -> Bool {
        guardStatus = status
        guard !status.grantLapsed else { return false }
        guard let id = profileID(defaults: defaults), let profile = profiles.profile(id: id) else { return false }
        var changed = false
        let maySend = status.managedProfileMaySend
        if let entry = entries.entry(profileID: id), entry.isEnabled != maySend {
            // Resume only while the profile still points at the clinic's current endpoint.
            let pointsAtClinic = destinations.apiEndpoint(id: profile.apiEndpointID).map {
                ClinicExportAuthorization.canonicalClinicEndpoint($0.endpointURLString)
                    == status.endpoint.flatMap(ClinicExportAuthorization.canonicalClinicEndpoint)
            } ?? false
            if !maySend || pointsAtClinic {
                changed = entries.update(profileID: id) { $0.isEnabled = maySend } || changed
            }
        }
        if !status.active && !status.hasMembership, let endpointID = profile.apiEndpointID,
           destinations.apiEndpoint(id: endpointID) != nil {
            // Clear the clinic endpoint. The binding stays and now resolves to nothing, which
            // fails closed: a missing bound endpoint never falls back to another URL.
            destinations.deleteAPIEndpoint(id: endpointID)
            changed = true
        }
        return changed
    }

    /// Below-the-UI lock (S8): the managed profile's schedule may be turned on only while the
    /// clinic allows sending, and its settings never carry anything outside the patient's choice.
    /// The guards read the last status the manager applied (never `ClinicSponsorshipManager.shared`,
    /// which may still be initializing when its first status is applied).
    static func installStoreGuards() {
        ScheduledExportEntryStore.enableGuard = { profileID in
            guard isManaged(profileID) else { return true }
            return guardStatus?.managedProfileMaySend == true
        }
        ExportProfileStore.settingsGuard = { profileID, settings in
            guard isManaged(profileID) else { return settings }
            guard guardStatus?.policy != nil, let choice = guardStatus?.choice else { return nil }
            return choice.dailyTypes.isEmpty && choice.includesLabResults
                ? choice.narrowed(settings) : choice.restrict(settings)
        }
    }

    /// The clinic status the store guards decide on; nil until the manager applied one.
    private(set) static var guardStatus: ClinicSponsorshipStatus?

    // MARK: - Private

    private static func upsertSchedule(profileID: UUID, choice: ClinicDataChoice, enabled: Bool,
                                       coordinator: ExportProfileCoordinator) -> Bool {
        let entries = coordinator.scheduledEntryStore
        if let entry = entries.entry(profileID: profileID) {
            let hour = choice.sendHour, minute = choice.sendMinute
            guard entry.isEnabled != enabled || entry.frequency != .daily || !entry.catchUpMissedDays
                    || entry.preferredHour != hour || entry.preferredMinute != minute else { return false }
            return entries.update(profileID: profileID) {
                $0.isEnabled = enabled
                $0.frequency = .daily
                $0.preferredHour = hour
                $0.preferredMinute = minute
                $0.catchUpMissedDays = true
            }
        }
        var entry = ScheduledExportEntry(profileID: profileID, isEnabled: enabled, frequency: .daily,
            preferredHour: choice.sendHour, preferredMinute: choice.sendMinute)
        entry.catchUpMissedDays = true
        return entries.upsert(entry)
    }

    private static func remove(_ profile: ExportProfile, coordinator: ExportProfileCoordinator,
                               defaults: UserDefaults) -> Bool {
        let endpointID = profile.apiEndpointID
        _ = coordinator.scheduledEntryStore.update(profileID: profile.id) { $0.isEnabled = false }
        guard coordinator.deleteProfile(id: profile.id) else { return true } // the only profile: paused
        if let endpointID, coordinator.profileNames(usingAPIEndpoint: endpointID).isEmpty {
            coordinator.deleteAPIEndpoint(id: endpointID)
        }
        defaults.removeObject(forKey: profileIDKey)
        return true
    }

    private static func uniqueName(_ name: String, in store: ExportProfileStore) -> String {
        let taken = Set(store.profiles.map { $0.name.lowercased() })
        guard taken.contains(name.lowercased()) else { return name }
        var counter = 2
        while taken.contains("\(name) \(counter)".lowercased()) { counter += 1 }
        return "\(name) \(counter)"
    }
}
#endif
