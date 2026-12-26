#if os(iOS)

import Foundation

extension ClinicPolicyDataType {
    /// The metric category the managed profile enables for this type.
    var appleCategoryID: String {
        switch self {
        case .sleep: return HealthMetricCategory.sleep.rawValue
        case .heartRate, .heartRateVariability: return HealthMetricCategory.heart.rawValue
        case .steps: return HealthMetricCategory.activity.rawValue
        case .workouts: return HealthMetricCategory.workouts.rawValue
        case .bodyMass: return HealthMetricCategory.bodyMeasurements.rawValue
        }
    }
}

/// The one managed clinic export profile (daily-connection.md, "What the phone does").
///
/// It is derived from the verified clinic status, never from patient input: API endpoint = the
/// grant endpoint, the policy's data mapped to Apple metric selections, daily at `sendAt`.
/// When `patientMayChange` is false it always matches the policy; when true the patient may turn
/// types off and move the time, but never add types or change the endpoint. Sharing off pauses
/// it; the end of sponsorship removes it. Local data is never touched.
@MainActor
enum ClinicManagedProfile {
    static let profileIDKey = "clinicManagedProfile.profileID.v1"
    /// Fingerprint of the policy the patient's choices were made under; a new policy resets them.
    static let policyFingerprintKey = "clinicManagedProfile.policy.v1"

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

    /// The managed profile's metric IDs mapped back to policy types (in policy order).
    static func enabledTypes(of profile: ExportProfile, policy: ClinicPolicy) -> [ClinicPolicyDataType] {
        let enabled = profile.settings.metricSelection.enabledMetricIDs
        return policy.data.filter { !$0.appleMetricIDs.isDisjoint(with: enabled) }
    }

    /// Brings the managed profile in line with the clinic status. Returns true when schedules changed.
    @discardableResult
    static func reconcile(status: ClinicSponsorshipStatus, coordinator: ExportProfileCoordinator,
                          settings: AdvancedExportSettings, defaults: UserDefaults = .standard) -> Bool {
        let store = coordinator.profileStore
        let existing = profileID(defaults: defaults).flatMap { store.profile(id: $0) }
        guard status.active, let endpoint = status.endpoint, let name = status.clinicName else {
            guard let existing else {
                defaults.removeObject(forKey: profileIDKey)
                return false
            }
            return remove(existing, coordinator: coordinator, defaults: defaults)
        }
        guard let policy = status.policy else {
            // No applicable policy: pause daily sending; never fall back to a patient-built profile.
            guard let existing else { return false }
            return coordinator.scheduledEntryStore.update(profileID: existing.id) { $0.isEnabled = false }
        }
        let fingerprint = "\(policy.clinicID)|\(policy.destinationID)|\(policy.policyVersion)|\(endpoint)"
        let policyChanged = defaults.string(forKey: policyFingerprintKey) != fingerprint
        guard let endpointID = coordinator.importAPIEndpointSelection(
            name: name, endpointURLString: endpoint, bearerToken: nil) else { return false }

        let allowed = ClinicPolicyDataType.appleMetricIDs(for: policy.data)
        if let existing {
            var snapshot = existing.settings
            var selection = snapshot.metricSelection
            let kept = selection.enabledMetricIDs.intersection(allowed)
            selection.enabledMetricIDs = (!policy.patientMayChange || policyChanged || kept.isEmpty) ? allowed : kept
            selection.enabledCategoryIDs = Set(policy.data.map(\.appleCategoryID))
            selection.nativeDetailMetricIDs = []
            snapshot.exportFormats = [.json]
            if selection != snapshot.metricSelection || existing.settings.exportFormats != [.json]
                || existing.apiEndpointID != endpointID || existing.target != .apiEndpoint {
                snapshot.setMetricSelection(selection)
                _ = coordinator.updateProfile(id: existing.id, name: existing.name, target: .apiEndpoint,
                    folderVaultID: nil, apiEndpointID: endpointID, settings: snapshot)
            }
            defaults.set(fingerprint, forKey: policyFingerprintKey)
            return upsertSchedule(profileID: existing.id, policy: policy, enabled: status.sharingAuthorized,
                resetTime: !policy.patientMayChange || policyChanged, coordinator: coordinator)
        }

        var snapshot = ExportSettingsSnapshot.from(settings)
        snapshot.exportFormats = [.json]
        snapshot.dailyNoteInjection.enabled = false
        snapshot.detailPolicy = .summary
        snapshot.setMetricSelection(MetricSelectionSnapshot(enabledMetricIDs: allowed,
            enabledCategoryIDs: Set(policy.data.map(\.appleCategoryID))))
        let previousActive = store.activeProfileID
        guard let created = coordinator.createProfile(name: uniqueName(name, in: store), target: .apiEndpoint,
            apiEndpointID: endpointID, settings: snapshot) else { return false }
        defaults.set(created.id.uuidString, forKey: profileIDKey)
        defaults.set(fingerprint, forKey: policyFingerprintKey)
        // Creating activates the new profile; the patient's own automation stays the active one.
        if let previousActive, previousActive != created.id { _ = coordinator.activate(profileID: previousActive) }
        return upsertSchedule(profileID: created.id, policy: policy, enabled: status.sharingAuthorized,
            resetTime: true, coordinator: coordinator)
    }

    /// Patient choices on an editable managed profile: types off (never added) and the time.
    static func setTypes(_ types: [ClinicPolicyDataType], policy: ClinicPolicy,
                         coordinator: ExportProfileCoordinator, defaults: UserDefaults = .standard) {
        guard policy.patientMayChange, let id = profileID(defaults: defaults),
              let profile = coordinator.profileStore.profile(id: id) else { return }
        let chosen = types.filter(policy.data.contains)
        guard !chosen.isEmpty else { return }
        var snapshot = profile.settings
        var selection = snapshot.metricSelection
        selection.enabledMetricIDs = ClinicPolicyDataType.appleMetricIDs(for: chosen)
        snapshot.setMetricSelection(selection)
        coordinator.saveSettings(snapshot, for: profile)
        ClinicCloudReporter.shared.setNeedsReport()
    }

    static func setTime(hour: Int, minute: Int, policy: ClinicPolicy,
                        coordinator: ExportProfileCoordinator, defaults: UserDefaults = .standard) {
        guard policy.patientMayChange, let id = profileID(defaults: defaults),
              (0..<24).contains(hour), (0..<60).contains(minute) else { return }
        _ = coordinator.scheduledEntryStore.update(profileID: id) {
            $0.preferredHour = hour
            $0.preferredMinute = minute
        }
        ClinicCloudReporter.shared.setNeedsReport()
    }

    /// What the managed profile sends now and when, for the cloud report (nil without one).
    static func reportedSchedule(coordinator: ExportProfileCoordinator, policy: ClinicPolicy?,
                                 defaults: UserDefaults = .standard)
        -> (data: [ClinicPolicyDataType], hour: Int, minute: Int)? {
        guard let policy, let id = profileID(defaults: defaults),
              let profile = coordinator.profileStore.profile(id: id) else { return nil }
        let time = scheduledTime(coordinator: coordinator, defaults: defaults) ?? (policy.sendHour, policy.sendMinute)
        return (enabledTypes(of: profile, policy: policy), time.hour, time.minute)
    }

    static func scheduledTime(coordinator: ExportProfileCoordinator,
                              defaults: UserDefaults = .standard) -> (hour: Int, minute: Int)? {
        guard let id = profileID(defaults: defaults),
              let entry = coordinator.scheduledEntryStore.entry(profileID: id) else { return nil }
        return (entry.preferredHour, entry.preferredMinute)
    }

    // MARK: - Private

    private static func upsertSchedule(profileID: UUID, policy: ClinicPolicy, enabled: Bool, resetTime: Bool,
                                       coordinator: ExportProfileCoordinator) -> Bool {
        let entries = coordinator.scheduledEntryStore
        if let entry = entries.entry(profileID: profileID) {
            let needsTime = resetTime && (entry.preferredHour != policy.sendHour || entry.preferredMinute != policy.sendMinute)
            guard entry.isEnabled != enabled || needsTime || entry.frequency != .daily else { return false }
            return entries.update(profileID: profileID) {
                $0.isEnabled = enabled
                $0.frequency = .daily
                if needsTime { $0.preferredHour = policy.sendHour; $0.preferredMinute = policy.sendMinute }
            }
        }
        return entries.upsert(ScheduledExportEntry(profileID: profileID, isEnabled: enabled, frequency: .daily,
            preferredHour: policy.sendHour, preferredMinute: policy.sendMinute))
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
        defaults.removeObject(forKey: policyFingerprintKey)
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
