#if os(iOS)
import SwiftUI

/// Per-profile scheduled-export configuration card for the Schedule tab.
///
/// Phase 3 surface (see `docs/features/export-profiles.md`): one row per
/// export profile with a schedule toggle and cadence editor. Mutations go
/// through `ScheduledExportEntryStore` and finish with
/// `schedulingManager.refreshScheduledAutomation()` so background tasks and
/// worker sync follow immediately. The footer notes when no schedules are
/// enabled.
///
/// Observes the shared `ExportProfileCoordinator`'s stores so profiles created
/// or removed on other screens (for example Settings → Export Profiles) appear
/// here immediately; a private store instance would snapshot the list once and
/// go stale, hiding newly added profiles.
struct ProfileScheduleSection: View {
    @EnvironmentObject private var schedulingManager: SchedulingManager
    @ObservedObject private var profileStore: ExportProfileStore
    @ObservedObject private var entryStore: ScheduledExportEntryStore
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var editingProfile: ExportProfile?
    @State private var recoveryProfile: ExportProfile?
    @State private var showDiscardConfirmation = false
    @State private var isDiscardingRecovery = false
    @State private var showRecoveryError = false

    init(coordinator: ExportProfileCoordinator) {
        _profileStore = ObservedObject(wrappedValue: coordinator.profileStore)
        _entryStore = ObservedObject(wrappedValue: coordinator.scheduledEntryStore)
    }

    private func rowDivider(leading: CGFloat = 0) -> some View {
        Rectangle()
            .fill(Color.borderSubtle)
            .frame(height: 1)
            .padding(.leading, leading)
    }

    private func inlineIcon(_ systemName: String, isActive: Bool) -> some View {
        Image(systemName: systemName)
            .font(.body.weight(.medium))
            .foregroundStyle(isActive ? Color.accent : Color.textMuted)
            .frame(width: 32, height: 32)
            .accessibilityHidden(true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: Spacing.s3) {
                inlineIcon("person.crop.circle.badge.clock", isActive: entryStore.entries.contains(where: \.isEnabled))

                VStack(alignment: .leading, spacing: 3) {
                    Text("Profile Schedules")
                        .font(Typography.bodyEmphasis())
                        .foregroundStyle(Color.textPrimary)
                }
            }
            .padding(.horizontal, Spacing.s4)
            .padding(.top, Spacing.s3)
            .padding(.bottom, Spacing.s2)

            ForEach(Array(profileStore.profiles.enumerated()), id: \.element.id) { index, profile in
                if index > 0 { rowDivider(leading: 40) }
                profileRow(profile)
            }

            rowDivider(leading: 0)
                .padding(.top, Spacing.s2)

            usageFooter
                .padding(.horizontal, Spacing.s4)
                .padding(.bottom, Spacing.s3)
        }
        .background(
            RoundedRectangle(cornerRadius: 16)
                .fill(Color.bgPrimary)
        )
        .sheet(item: $editingProfile) { profile in
            ProfileScheduleEditorSheet(
                profile: profile,
                entry: entryStore.entry(profileID: profile.id),
                onSave: { entry in
                    _ = entryStore.upsert(entry)
                    schedulingManager.refreshScheduledAutomation()
                }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .confirmationDialog("Discard Pending Recovery?", isPresented: $showDiscardConfirmation, titleVisibility: .visible) {
            Button("Discard Pending Recovery", role: .destructive) {
                guard let profile = recoveryProfile else { return }
                // Protection may have been enabled while the confirmation was open.
                configurationProtection.performConfigurationChange {
                    isDiscardingRecovery = true
                    defer { isDiscardingRecovery = false }
                    do {
                        try schedulingManager.discardPendingRecovery(profileID: profile.id)
                        _ = entryStore.allEntries()
                    } catch {
                        showRecoveryError = true
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if let profile = recoveryProfile {
                Text("Discard unresolved scheduled exports for \(profile.name)? Your profile, API credentials, export history, completed files and completed-run progress stay unchanged. No export starts now; an enabled schedule waits for its next ordinary occurrence.")
            }
        }
        .alert("Unable to discard pending recovery", isPresented: $showRecoveryError) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Pending recovery could not be fully cleared. Please try again. Your profile and credentials were not removed.")
        }
    }

    // MARK: - Rows

    private func profileRow(_ profile: ExportProfile) -> some View {
        let entry = entryStore.entry(profileID: profile.id)
        return VStack(alignment: .leading, spacing: Spacing.s2) {
            SchedulingProfileRow(
                name: profile.name,
                summary: cadenceSummary(for: entry),
                isEnabled: Binding(
                    get: { entry?.isEnabled ?? false },
                    set: { isEnabled in
                        setEntryEnabled(isEnabled, for: profile, existing: entry)
                    }
                ),
                identifier: "schedule.profile.\(profile.id.uuidString)",
                onEdit: { editingProfile = profile }
            )
            if schedulingManager.pendingRecoveryProfileIDs.contains(profile.id), entry != nil {
                SchedulingProfileManagementAction(
                    icon: "trash", title: String(localized: "Discard Pending Recovery"), isDestructive: true
                ) {
                    configurationProtection.performConfigurationChange {
                        recoveryProfile = profile
                        showDiscardConfirmation = true
                    }
                }
                .accessibilityIdentifier("schedule.profile.\(profile.id.uuidString).discardRecovery")
                .accessibilityLabel(Text("Discard pending recovery for \(profile.name)"))
                .accessibilityHint("Keeps credentials, history and completed exports. Requires confirmation.")
                .disabled(isDiscardingRecovery)
            }
        }
        .padding(.horizontal, Spacing.s4)
        .padding(.vertical, Spacing.s2)
    }

    private func setEntryEnabled(
        _ isEnabled: Bool,
        for profile: ExportProfile,
        existing entry: ScheduledExportEntry?
    ) {
        if let entry {
            _ = entryStore.update(profileID: profile.id) { $0.isEnabled = isEnabled }
        } else {
            // Seed new entries from the legacy schedule's preferred time so a
            // user migrating from single-schedule mode keeps their routine.
            let legacy = schedulingManager.schedule
            let entry = ScheduledExportEntry(
                profileID: profile.id,
                isEnabled: isEnabled,
                frequency: .daily,
                preferredHour: legacy.preferredHour,
                preferredMinute: legacy.preferredMinute,
                lookbackDays: profile.newDailyLookbackDays
            )
            _ = entryStore.upsert(entry)
        }
        if isEnabled {
            Task { @MainActor in
                _ = await schedulingManager.requestNotificationPermissions()
            }
        }
        schedulingManager.refreshScheduledAutomation()
    }

    private func cadenceSummary(for entry: ScheduledExportEntry?) -> String {
        guard let entry, entry.isEnabled else {
            return String(localized: "Not scheduled. Tap to configure.", comment: "Profile schedule row summary when off")
        }

        let time = String(
            format: "%d:%02d",
            locale: Locale.current,
            entry.preferredHour,
            entry.preferredMinute
        )
        switch entry.frequency {
        case .daily:
            return String(localized: "Daily at \(time)", comment: "Profile schedule cadence summary")
        case .weekly:
            let weekday = weekdayName(entry.weekday)
            return String(localized: "Weekly on \(weekday) at \(time)", comment: "Profile schedule cadence summary")
        case .custom:
            return ScheduleDisplayCopy.cadence(count: entry.customInterval, unit: entry.customUnit, at: time)
        }
    }

    private func weekdayName(_ isoWeekday: Int) -> String {
        let symbols = Calendar.current.veryShortWeekdaySymbols
        // ISO 1 = Monday … 7 = Sunday; veryShortWeekdaySymbols starts Sunday.
        let sundayFirst = isoWeekday % 7
        return symbols[sundayFirst]
    }

    // MARK: - Usage footer

    private var usageFooter: some View {
        let enabledCount = entryStore.entries.filter(\.isEnabled).count
        return VStack(alignment: .leading, spacing: 3) {
            if enabledCount == 0 {
                Text(String(
                    localized: "No profile schedules enabled.",
                    comment: "Profile schedule footer when nothing is enabled"
                ))
            }
        }
        .font(Typography.caption())
        .foregroundStyle(Color.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Cadence editor sheet for one profile's schedule entry.
struct ProfileScheduleEditorSheet: View {
    let profile: ExportProfile
    /// Nil while the profile has no entry yet; the sheet creates one on save.
    let entry: ScheduledExportEntry?
    let onSave: (ScheduledExportEntry) -> Void

    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @Environment(\.dismiss) private var dismiss
    @State private var draft: ScheduledExportEntry

    init(
        profile: ExportProfile,
        entry: ScheduledExportEntry?,
        onSave: @escaping (ScheduledExportEntry) -> Void
    ) {
        self.profile = profile
        self.entry = entry
        self.onSave = onSave
        // Start from the existing entry, or daily defaults seeded later by the
        // caller's toggle path when none exists.
        _draft = State(initialValue: entry ?? ScheduledExportEntry(
            profileID: profile.id,
            isEnabled: true,
            frequency: .daily,
            lookbackDays: profile.newDailyLookbackDays
        ))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    // The native navigation title may elide a long profile
                    // name. Keep its complete reading surface in the Form.
                    Text(profile.name)
                        .font(Typography.headline())
                        .fixedSize(horizontal: false, vertical: true)
                    Toggle("Enabled", isOn: $draft.isEnabled)
                } header: {
                    Text("Schedule")
                }

                Section {
                    SchedulingChoicePicker(
                        title: "Frequency",
                        choices: ScheduleFrequency.allCases.map { SchedulingChoice(value: $0, title: $0.description, titleIsResolved: true) },
                        selection: frequencyBinding
                    )
                    .accessibilityIdentifier("schedule.profile.editor.frequency")

                    if draft.frequency == .weekly {
                        SchedulingValueMenu(
                            title: "Day",
                            choices: (1...7).map { SchedulingChoice(value: $0, title: weekdayLabel($0)) },
                            selection: $draft.weekday
                        )
                    }

                    if draft.frequency == .custom {
                        SchedulingNumberControl(
                            title: "Custom frequency interval", value: $draft.customInterval,
                            bounds: 1...365, identifier: "schedule.profile.editor.interval",
                            valueDescription: ScheduleDisplayCopy.cadence(count: draft.customInterval, unit: draft.customUnit)
                        )
                        SchedulingValueMenu(
                            title: "Unit",
                            choices: ScheduleIntervalUnit.allCases.map {
                                SchedulingChoice(value: $0, title: ScheduleDisplayCopy.unitChoiceLabel($0), titleIsResolved: true)
                            },
                            selection: $draft.customUnit
                        )
                        SchedulingLabeledControl(title: "Starting", value: Text(draft.customAnchorDate, style: .date)) {
                            DatePicker("Starting", selection: customAnchorDateBinding, displayedComponents: .date)
                                .accessibilityIdentifier("schedule.profile.editor.starting")
                                .accessibilityHint("Sets the first day and repeating phase of the custom schedule")
                        }
                    }

                    SchedulingLabeledControl(title: "Time", value: Text(timeBinding.wrappedValue, style: .time)) {
                        DatePicker(
                            "Time",
                            selection: timeBinding,
                            displayedComponents: .hourAndMinute
                        )
                    }
                } header: {
                    Text("Cadence")
                }

                if profile.target == .apiEndpoint { ReceiverCoverageSettingsButton(profile: profile) }
                Section {
                    SchedulingNumberControl(
                        title: "Lookback window", value: $draft.lookbackDays,
                        bounds: ExportSchedule.minimumLookbackDays...ExportSchedule.maximumLookbackDays,
                        identifier: "schedule.profile.editor.lookback",
                        valueDescription: draft.lookbackDays == 1
                            ? String(localized: "Lookback: 1 day")
                            : String(localized: "Lookback: \(draft.lookbackDays) days")
                    )

                    Toggle("Today Refresh", isOn: $draft.todayRefreshEnabled)
                    if draft.todayRefreshEnabled {
                        SchedulingValueMenu(
                            title: "Refresh Interval",
                            choices: ExportSchedule.todayRefreshMinuteOptions.map {
                                SchedulingChoice(value: $0, title: ExportSchedule.todayRefreshLabel($0), titleIsResolved: true)
                            },
                            selection: $draft.todayRefreshMinutes
                        )
                    }
                } header: {
                    Text("Scope")
                } footer: {
                    Text("Refresh windows are best effort; iOS may delay background runs. Each run exports the profile's metrics and formats to its own destination. Scheduled exports require an active trial or subscription, or Lifetime access.")
                }
            }
            .navigationTitle(profile.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        // The cadence stays inspectable, but persisting a
                        // schedule entry mutates the profile's automation, so
                        // the shared lock can reject an editor that was
                        // already open when protection was turned on.
                        configurationProtection.performConfigurationChange {
                            onSave(normalizedDraft)
                            dismiss()
                        }
                    }
                }
            }
        }
        // The sheet covers the app-level toast, so blocked saves surface a
        // sheet-local one; its settings shortcut dismisses the editor.
        .overlay(alignment: .top) {
            ConfigurationProtectionToast(configurationProtection: configurationProtection)
                .padding(.horizontal, Spacing.s4)
                .padding(.top, Spacing.s2)
        }
        .onChange(of: configurationProtection.settingsNavigationRequestID) { _, requestID in
            if requestID != nil {
                dismiss()
            }
        }
    }

    private var normalizedDraft: ScheduledExportEntry {
        var entry = draft
        // Keep lookback aligned with frequency defaults when it still carries
        // another frequency's default, mirroring the legacy schedule editor.
        let currentDefault = ExportSchedule.defaultLookbackDays(
            for: entry.frequency,
            customInterval: entry.customInterval,
            customUnit: entry.customUnit
        )
        if entry.lookbackDays == currentDefault { return entry }
        return entry
    }

    /// Entering Custom starts its cadence today, matching the schedule settings editor.
    private var frequencyBinding: Binding<ScheduleFrequency> {
        Binding(
            get: { draft.frequency },
            set: { newValue in
                if newValue == .custom, draft.frequency != .custom {
                    draft.customAnchorDate = Calendar.current.startOfDay(for: Date())
                }
                draft.frequency = newValue
            }
        )
    }

    private var customAnchorDateBinding: Binding<Date> {
        Binding(
            get: { draft.customAnchorDate },
            set: { draft.customAnchorDate = Calendar.current.startOfDay(for: $0) }
        )
    }

    private var timeBinding: Binding<Date> {
        Binding(
            get: {
                Calendar.current.date(
                    bySettingHour: draft.preferredHour,
                    minute: draft.preferredMinute,
                    second: 0,
                    of: Date()
                ) ?? Date()
            },
            set: { newValue in
                let components = Calendar.current.dateComponents([.hour, .minute], from: newValue)
                draft.preferredHour = components.hour ?? 8
                draft.preferredMinute = components.minute ?? 0
            }
        )
    }

    private func weekdayLabel(_ isoWeekday: Int) -> String {
        let symbols = Calendar.current.weekdaySymbols
        let sundayFirst = isoWeekday % 7
        return symbols[sundayFirst]
    }
}
#endif
