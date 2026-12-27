#if os(iOS)
import SwiftUI
import UIKit

/// Shared derivations for automation screens.
struct AutomationFacts {
    let coordinator: ExportProfileCoordinator
    /// Scheduled runs need paid access. Without it a schedule never runs, so the
    /// status must not promise a next run.
    var hasPaidAccess: Bool = PurchaseManager.shared.hasPaidAccess

    /// A clinic's managed profile runs on the clinic's access alone, never the patient's plan (S1).
    private func runsWithoutPlan(_ profile: ExportProfile) -> Bool {
        if ClinicManagedProfile.isManaged(profile.id) {
            return ClinicSponsorshipManager.shared.status.managedProfileMaySend
        }
        return hasPaidAccess
    }

    func entry(_ profile: ExportProfile) -> ScheduledExportEntry? {
        coordinator.scheduledEntryStore.entry(profileID: profile.id)
    }

    func destination(_ profile: ExportProfile) -> String {
        let store = coordinator.destinationStore
        let summary = ExportProfileDestinationSummary.from(
            profile: profile,
            vault: store.vault(id: profile.folderVaultID),
            endpoint: store.apiEndpoint(id: profile.apiEndpointID),
            googleDriveDestination: coordinator.googleDriveDestinationStore.destination(id: profile.googleDriveDestinationID),
            gateway: store.agentDataGateway(id: store.agentDataGatewayBinding(profileID: profile.id))
        )
        switch summary {
        // A profile without its own folder writes to the Settings folder, so name that one.
        case .localFolder(let name): return name ?? coordinator.sharedFolderName ?? HostDevice.current.folderName
        case .googleDrive(let label): return label ?? "Google Drive"
        case .connectedMac: return String(localized: "Connected Mac")
        case .myselfMd: return ExportTargetSelection.myselfMd.title
        case .apiEndpoint(let url), .agentDataGateway(let url):
            return url ?? String(localized: "not configured")
        }
    }

    func sentence(_ profile: ExportProfile, style: AutomationSentence.Style = .summary) -> AutomationSentence {
        .make(profile: profile, entry: entry(profile), destination: destination(profile), style: style)
    }

    /// The editable sentence of a profile with staged, unsaved settings.
    func composerSentence(_ profile: ExportProfile, settings: ExportSettingsSnapshot) -> AutomationSentence {
        composerSentence(profile, settings: settings, entry: entry(profile))
    }

    /// The editable sentence with a staged schedule too (the composer's inline editor).
    func composerSentence(
        _ profile: ExportProfile,
        settings: ExportSettingsSnapshot,
        entry: ScheduledExportEntry?
    ) -> AutomationSentence {
        .make(
            settings: settings,
            sends: profile.target == .apiEndpoint || profile.target == .agentDataGateway
                || profile.target == .myselfMd,
            sendsRecords: profile.target == .myselfMd,
            entry: entry,
            destination: destination(profile),
            style: .composer,
            availableMetricCount: AutomationSentence.availableMetricCount
        )
    }

    func nextRun(_ profile: ExportProfile, now: Date = Date()) -> Date? {
        guard let entry = entry(profile), entry.isEnabled else { return nil }
        return ScheduleDateMath.nextAnyRunDate(schedule: entry.dateMathProjection, now: now)
    }

    func statusLine(_ profile: ExportProfile, now: Date = Date()) -> String {
        if !runsWithoutPlan(profile) {
            return entry(profile)?.isEnabled == true
                ? String(localized: "Daily schedule needs paid access")
                : String(localized: "Manual")
        }
        guard let entry = entry(profile) else { return String(localized: "No schedule") }
        guard entry.isEnabled else { return String(localized: "Paused") }
        guard let next = nextRun(profile, now: now) else { return String(localized: "Scheduled") }
        return String(localized: "Next · \(next.formatted(.dateTime.weekday(.abbreviated).hour().minute()))")
    }

    /// The short status of the iPad list: "Sun 7:30", "Paused" or "No schedule".
    func shortStatus(_ profile: ExportProfile, now: Date = Date()) -> String {
        if !runsWithoutPlan(profile) {
            return entry(profile)?.isEnabled == true ? String(localized: "Needs access") : String(localized: "Manual")
        }
        guard let entry = entry(profile) else { return String(localized: "No schedule") }
        guard entry.isEnabled else { return String(localized: "Paused") }
        guard let next = nextRun(profile, now: now) else { return String(localized: "Scheduled") }
        return next.formatted(.dateTime.weekday(.abbreviated).hour().minute())
    }

    /// "8:00 AM": the schedule time the access strip names.
    func scheduleTimeDescription(_ profile: ExportProfile) -> String {
        let entry = entry(profile)
        var components = DateComponents()
        components.hour = entry?.preferredHour ?? 8
        components.minute = entry?.preferredMinute ?? 0
        let date = Calendar.current.date(from: components) ?? Date()
        return date.formatted(date: .omitted, time: .shortened)
    }

    /// Coverage of the 14 completed days before today, oldest first.
    func recentDays(_ profile: ExportProfile, ledger: CoverageLedger, now: Date = Date(), calendar: Calendar = .current) -> [CoverageStatus] {
        let today = calendar.startOfDay(for: now)
        let input = CoverageProjection.Input(
            profileID: profile.id,
            entry: entry(profile),
            ledger: ledger,
            now: now,
            calendar: calendar
        )
        return (1...14).reversed().compactMap { offset in
            calendar.date(byAdding: .day, value: -offset, to: today)
        }.map { CoverageProjection.day(for: $0, input: input).status }
    }

    /// "Daily 7:30", "Sunday 8:00", a custom cadence, "Paused" or "Off".
    static func scheduleShortLabel(_ entry: ScheduledExportEntry?) -> String {
        guard let entry else { return String(localized: "Off") }
        guard entry.isEnabled else { return String(localized: "Paused") }
        let base = cadenceShortLabel(entry)
        // The sentence leads with the refresh cadence ("Every 3 hours"), so the row
        // names it too instead of contradicting it with only the daily run.
        guard entry.todayRefreshEnabled else { return base }
        let refresh = ScheduleSheetCopy.refreshChipTitle(minutes: entry.todayRefreshMinutes)
        return String(localized: "\(base) · every \(refresh)", comment: "Schedule row: completed-day cadence, then the Refresh today interval")
    }

    private static func cadenceShortLabel(_ entry: ScheduledExportEntry) -> String {
        let cadence = ExportProfileCadenceSummary.from(entry)
        if let interval = cadence.customInterval, let unit = cadence.customUnit {
            return ScheduleDisplayCopy.cadence(count: interval, unit: unit, at: cadence.timeLabel)
        }
        if let weekday = cadence.weekdayIndex {
            return "\(ExportProfileCadenceSummary.weekdayName(weekday)) \(cadence.timeLabel)"
        }
        return "\(cadence.frequencyDescription) \(cadence.timeLabel)"
    }

    /// "MD · Bases": file-type abbreviations, so they are not translated.
    static func formatsShortLabel(_ formats: Set<ExportFormat>) -> String {
        ExportProfileCardSummary.sortedFormats(formats).map { format in
            switch format {
            case .markdown: return "MD"
            case .obsidianBases: return "Bases"
            case .json: return "JSON"
            case .csv: return "CSV"
            }
        }.joined(separator: " · ")
    }

    /// "Standard" until the frontmatter fields or Markdown body are customized.
    static func formatStyleLabel(_ customization: FormatCustomizationSnapshot) -> String {
        let standard = FormatCustomizationSnapshot.from(FormatCustomization())
        let isStandard = customization.frontmatterConfig == standard.frontmatterConfig
            && customization.markdownTemplate == standard.markdownTemplate
        return isStandard ? String(localized: "Standard") : String(localized: "Custom")
    }
}

/// The brief confirmation Duplicate shows on the source page (Android: a tick and a snackbar),
/// since the copy otherwise appears only in the list.
struct AutomationDuplicateConfirmation: Equatable, Identifiable {
    /// New for every Duplicate, so a repeat replays the haptic and restarts the timer.
    let id: UUID
    let copyID: UUID
    let copyName: String

    init(copy: ExportProfile, id: UUID = UUID()) {
        self.id = id
        copyID = copy.id
        copyName = copy.name
    }

    /// How long the confirmation stays before it hides itself.
    static let visibleDuration: Duration = .seconds(4)

    var message: String {
        String(
            localized: "Duplicated as “\(copyName)”",
            comment: "Brief confirmation after duplicating an automation; the interpolated value is the copy's name"
        )
    }
}

/// The settings rows of one automation, shared by its detail and the wide composer.
struct AutomationSettingsRows: View {
    let profile: ExportProfile
    let entry: ScheduledExportEntry?
    var includesAllRows = true
    /// Shows a Name row that renames the automation; nil hides it.
    var onRename: (() -> Void)? = nil
    let onPage: (GlassProfilePageKind) -> Void
    let onSchedule: () -> Void

    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager

    var body: some View {
        GlassPanel {
            if let onRename {
                row(String(localized: "Name"), value: profile.name, action: onRename)
                    .accessibilityIdentifier("glass.automation.name")
            }
            row(String(localized: "Metrics"), value: "\(profile.settings.metricSelection.enabledMetricIDs.count)") {
                onPage(.metrics)
            }
            .accessibilityIdentifier("glass.automation.metrics")
            row(
                String(localized: "Formats & detail"),
                value: AutomationFacts.formatsShortLabel(profile.settings.exportFormats)
            ) { onPage(.formats) }
            .accessibilityIdentifier("glass.automation.formats")
            // myself.md keeps the newest version of each day, so no write mode applies.
            row(String(localized: "Output"), value: profile.target == .myselfMd
                ? ExportTargetSelection.myselfMd.title
                : profile.settings.writeMode.localizedDisplayName) {
                onPage(.output)
            }
            .accessibilityIdentifier("glass.automation.output")
            if includesAllRows {
                row(
                    String(localized: "Format"),
                    value: AutomationFacts.formatStyleLabel(profile.settings.formatCustomization)
                ) { onPage(.formatCustom) }
                .accessibilityIdentifier("glass.automation.formatCustom")
            }
            row(String(localized: "Daily notes"), value: onOff(profile.settings.dailyNoteInjection.enabled)) {
                onPage(.dailyNotes)
            }
            .accessibilityIdentifier("glass.automation.dailyNotes")
            if includesAllRows {
                row(
                    String(localized: "Individual entries"),
                    value: entriesSummary(profile.settings.individualTracking)
                ) { onPage(.entries) }
                .accessibilityIdentifier("glass.automation.entries")
            }
            row(String(localized: "Schedule"), value: AutomationFacts.scheduleShortLabel(entry), action: onSchedule)
                .accessibilityIdentifier("glass.automation.schedule")
        }
    }

    /// "On" alone would claim entries are written while no metric is tracked.
    private func entriesSummary(_ tracking: IndividualTrackingSnapshot) -> String {
        guard tracking.globalEnabled else { return String(localized: "Off") }
        let tracked = tracking.metricConfigs.values.filter(\.trackIndividually).count
        return tracked == 0 ? String(localized: "None") : String(localized: "\(tracked) metrics")
    }

    private func onOff(_ isOn: Bool) -> String {
        isOn ? String(localized: "On") : String(localized: "Off")
    }

    private func row(_ title: String, value: String, action: @escaping () -> Void) -> some View {
        Button {
            configurationProtection.performConfigurationChange(action)
        } label: {
            GlassRow(title: title) {
                Text(value).glassFont(.rowSubtitle).foregroundStyle(palette.muted).lineLimit(1)
                Image(systemName: "chevron.right").foregroundStyle(palette.muted)
            }
        }
        .buttonStyle(.plain)
    }
}

/// The last 14 completed days of one automation, as small tiles.
struct AutomationRecentStrip: View {
    let days: [CoverageStatus]
    @Environment(\.glassPalette) private var palette

    var body: some View {
        HStack(spacing: 5) {
            ForEach(Array(days.enumerated()), id: \.offset) { _, status in
                tile(status)
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder private func tile(_ status: CoverageStatus) -> some View {
        let shape = RoundedRectangle(cornerRadius: 3, style: .continuous)
        switch status {
        case .complete:
            shape.fill(palette.fill).overlay(alignment: .top) { Color.glassWhite(0.22).frame(height: 1).clipShape(shape) }
                .frame(width: 12, height: 12)
        case .partial, .inProgress:
            shape.fill(palette.tint).frame(width: 12, height: 12)
        case .missing:
            shape.strokeBorder(palette.coral, style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                .frame(width: 12, height: 12)
        case .notDue, .paused:
            shape.fill(palette.surface).frame(width: 12, height: 12)
        }
    }
}

/// AutomationsGlass. An automation is an export profile with an optional schedule.
struct AutomationsScreen: View {
    @Binding var createOnArrival: Bool
    @ObservedObject var coordinator: ExportProfileCoordinator
    @ObservedObject private var profileStore: ExportProfileStore
    @ObservedObject private var entryStore: ScheduledExportEntryStore
    @ObservedObject private var ledgerStore = CoverageLedgerStore.shared
    let onRun: (UUID) -> Void
    let onPreview: (UUID) -> Void
    let onSchedulesChanged: () -> Void

    @Environment(\.glassPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @EnvironmentObject private var schedulingManager: SchedulingManager
    @ObservedObject private var purchaseManager = PurchaseManager.shared
    @State private var showCreation = false
    @State private var showAccessPaywall = false
    @State private var createdAutomation: AutomationEditRequest?
    @State private var composingAutomation: AutomationEditRequest?
    @State private var runAfterComposer: UUID?
    @State private var previewAfterComposer: UUID?
    @State private var selectedProfileID: UUID?
    /// The composer pane's unsaved choices; kept here so a switch can ask first.
    @State private var paneDraft = ComposerDraft()
    /// The automation picked while the pane had unsaved choices.
    @State private var pendingSelectionID: UUID?

    /// `historyContent` and `onOpenExportSettings` are ignored: AutomationsGlass has no
    /// "Schedule & history" or "All export settings" rows. Scheduling lives on each card's
    /// switch and ScheduleG, history and retry on the Archive and ExportResultG, and the
    /// old Export tab's settings on the automation pages (FormatsG holds sleep attribution).
    init(
        coordinator: ExportProfileCoordinator,
        createOnArrival: Binding<Bool> = .constant(false),
        historyContent: AnyView = AnyView(EmptyView()),
        onRun: @escaping (UUID) -> Void,
        onPreview: @escaping (UUID) -> Void,
        onSchedulesChanged: @escaping () -> Void,
        onOpenExportSettings: @escaping () -> Void = {}
    ) {
        self.coordinator = coordinator
        _profileStore = ObservedObject(wrappedValue: coordinator.profileStore)
        _entryStore = ObservedObject(wrappedValue: coordinator.scheduledEntryStore)
        self.onRun = onRun
        self.onPreview = onPreview
        self.onSchedulesChanged = onSchedulesChanged
        _createOnArrival = createOnArrival
    }

    private var facts: AutomationFacts {
        AutomationFacts(coordinator: coordinator, hasPaidAccess: purchaseManager.hasPaidAccess)
    }

    private func consumeCreationRequest() {
        guard createOnArrival else { return }
        createOnArrival = false
        configurationProtection.performConfigurationChange { showCreation = true }
    }

    /// iPadAutomationsG: regular width on iPad shows the list beside the selected
    /// automation. An unfolded phone keeps the column; its composer is DuoInnerComposeG.
    private var usesTwoPanes: Bool {
        horizontalSizeClass == .regular && UIDevice.current.userInterfaceIdiom == .pad
    }

    /// The selected automation, or the first one once the selection is deleted.
    private var paneProfileID: UUID? {
        if let selectedProfileID, profileStore.profile(id: selectedProfileID) != nil { return selectedProfileID }
        return profileStore.profiles.first?.id
    }

    private func detail(_ profileID: UUID) -> some View {
        AutomationDetailScreen(
            coordinator: coordinator,
            profileID: profileID,
            onRun: onRun,
            onPreview: onPreview,
            onSchedulesChanged: onSchedulesChanged
        )
    }

    var body: some View {
        Group {
            if usesTwoPanes {
                // iPadAutomationsG: the list and the composer each in a bordered glass pane.
                HStack(spacing: 16) {
                    NavigationStack { list }
                        .frame(width: 300)
                        .glassPane()
                    // iPadAutomationsG: the selected automation opens as the composer.
                    NavigationStack {
                        if let id = paneProfileID, let profile = profileStore.profile(id: id), isClinicManaged(profile) {
                            GlassClinicManagedProfileScreen(coordinator: coordinator,
                                clinicName: ClinicSponsorshipManager.shared.status.clinicName ?? profile.name)
                        } else if let id = paneProfileID {
                            AutomationComposerPane(
                                coordinator: coordinator,
                                profileID: id,
                                draft: $paneDraft,
                                onRun: onRun,
                                onPreview: onPreview,
                                onSchedulesChanged: onSchedulesChanged
                            )
                            .id(id)
                        }
                    }
                    .glassPane()
                }
                .padding(16)
            } else {
                NavigationStack { list.glassTabRoot() }
            }
        }
        .onAppear { consumeCreationRequest() }
        .onChange(of: createOnArrival) { _, _ in consumeCreationRequest() }
        .sheet(isPresented: $showAccessPaywall) {
            PaywallView(context: .schedule, profileCoordinator: coordinator)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showCreation, onDismiss: {
            composingAutomation = createdAutomation
            createdAutomation = nil
        }) {
            ExportProfileEditorSheet(coordinator: coordinator, usesAutomationWording: true) { profile in
                createdAutomation = AutomationEditRequest(id: profile.id)
            }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: $composingAutomation, onDismiss: {
            if let id = runAfterComposer {
                runAfterComposer = nil
                onRun(id)
            } else if let id = previewAfterComposer {
                previewAfterComposer = nil
                onPreview(id)
            }
        }) { request in
            NavigationStack {
                ComposerScreen(
                    coordinator: coordinator,
                    profileID: request.id,
                    onPreview: { id in previewAfterComposer = id; composingAutomation = nil },
                    onSchedulesChanged: onSchedulesChanged,
                    onRun: { id in runAfterComposer = id; composingAutomation = nil }
                )
            }
            .glassTheme()
        }
        .confirmationDialog(
            String(localized: "Save changes to this automation?"),
            isPresented: Binding(
                get: { pendingSelectionID != nil },
                set: { if !$0 { pendingSelectionID = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button(String(localized: "Save")) { saveDraftAndSwitch() }
            Button(String(localized: "Discard"), role: .destructive) { switchPane(to: pendingSelectionID) }
            Button(String(localized: "Cancel"), role: .cancel) { pendingSelectionID = nil }
        }
        // A deleted selection falls back to another automation; its staged choices go with it.
        .onChange(of: paneProfileID) { _, _ in paneDraft = ComposerDraft() }
        .accessibilityIdentifier("glass.automations")
    }

    /// "… or call with `healthmd export --profile`." with the command in mono. Non-breaking
    /// spaces and a word joiner after "--" keep the command on one line.
    private var introText: AttributedString {
        let command = "healthmd\u{00A0}export\u{00A0}--\u{2060}profile"
        var text = AttributedString(String(localized: "Saved exports you can schedule, run from Shortcuts, or call with \(command)."))
        if let range = text.range(of: command) {
            text[range].font = .system(.footnote, design: .monospaced)
        }
        return text
    }

    private var list: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        if usesTwoPanes {
                            GlassPaneHeading(title: String(localized: "Automations"))
                        } else {
                            Text("Automations").glassFont(.largeTitle).foregroundStyle(palette.text)
                                .lineLimit(1).minimumScaleFactor(0.5)
                        }
                        Spacer()
                        Button {
                            configurationProtection.performConfigurationChange { showCreation = true }
                        } label: {
                            Image(systemName: "plus")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(palette.text)
                                .frame(width: GlassMetrics.touchTarget, height: GlassMetrics.touchTarget)
                                .glassSurface(in: Circle(), isInteractive: true)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(String(localized: "New automation"))
                    }
                    // AutomationsGlass leads with the intro; iPadAutomationsG's list pane has none.
                    if !usesTwoPanes {
                        Text(introText)
                            .glassFont(.body)
                            .foregroundStyle(palette.muted)
                            .padding(.horizontal, 4)
                            .padding(.bottom, 4)
                    }

                    ForEach(profileStore.profiles) { profile in
                        if usesTwoPanes {
                            Button { select(profile.id) } label: { paneRow(profile) }
                                .accessibilityIdentifier("glass.automation.card")
                                .buttonStyle(.plain)
                        } else {
                            if isClinicManaged(profile) {
                                // The clinic's managed profile: its own read-only or limited page;
                                // sharing in Clinic access, not this switch, pauses it.
                                NavigationLink {
                                    GlassClinicManagedProfileScreen(coordinator: coordinator,
                                        clinicName: ClinicSponsorshipManager.shared.status.clinicName ?? profile.name)
                                } label: { card(profile) }
                                    .accessibilityIdentifier("glass.automation.clinicCard")
                                    .buttonStyle(.plain)
                            } else {
                            NavigationLink { detail(profile.id) } label: { card(profile) }
                                .accessibilityIdentifier("glass.automation.card")
                                .buttonStyle(.plain)
                                .overlay(alignment: .topTrailing) { enabledSwitch(profile) }
                            }
                            // Outside the link so the button keeps its own tap and accessibility element.
                            if !purchaseManager.hasPaidAccess && !isClinicManaged(profile) { accessStrip(profile) }
                        }
                    }
                }
                .padding(.horizontal, usesTwoPanes ? 16 : GlassMetrics.screenMargin)
                .padding(.top, usesTwoPanes ? 16 : 12)
                .padding(.bottom, usesTwoPanes ? 16 : GlassMetrics.scrollBottomInset)
            }
            .background((usesTwoPanes ? Color.clear : palette.bg).ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
    }

    private func isClinicManaged(_ profile: ExportProfile) -> Bool {
        ClinicAccessFeature.isEnabled && ClinicManagedProfile.isManaged(profile.id)
    }

    /// Unsaved pane choices are never dropped silently: switching asks to Save or Discard.
    private func select(_ profileID: UUID) {
        guard profileID != paneProfileID else { return }
        if paneDraft.isEmpty {
            selectedProfileID = profileID
        } else {
            pendingSelectionID = profileID
        }
    }

    private func saveDraftAndSwitch() {
        // The dialog clears the pending choice as it closes, possibly before an unlock finishes.
        let target = pendingSelectionID
        let staged = paneDraft
        configurationProtection.performConfigurationChange {
            if let id = paneProfileID, let current = profileStore.profile(id: id) {
                coordinator.saveSettings(staged.settings(from: current.settings), for: current)
            }
            switchPane(to: target)
        }
    }

    private func switchPane(to target: UUID?) {
        paneDraft = ComposerDraft()
        if let target { selectedProfileID = target }
        pendingSelectionID = nil
    }

    /// The schedule switch sits over the card, outside its link.
    @ViewBuilder private func enabledSwitch(_ profile: ExportProfile) -> some View {
        if let entry = entryStore.entries.first(where: { $0.profileID == profile.id }) {
            Toggle(isOn: Binding(
                get: { entry.isEnabled },
                set: { setEnabled($0, profileID: profile.id) }
            )) {
                Text(profile.name)
            }
            .toggleStyle(GlassToggleStyle(labelsHidden: true))
            .fixedSize()
            .padding(.top, 10)
            .padding(.trailing, 20)
        }
    }

    private func setEnabled(_ isEnabled: Bool, profileID: UUID) {
        configurationProtection.performConfigurationChange {
            entryStore.update(profileID: profileID) { $0.isEnabled = isEnabled }
            AutomationScheduleSwitch.didSwitch(
                isEnabled: isEnabled,
                entries: entryStore.entries,
                schedulingManager: schedulingManager
            )
            onSchedulesChanged()
        }
    }

    private func card(_ profile: ExportProfile) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(profile.name)
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(palette.text)
                Spacer()
                // Room for the switch overlaid by the list.
                Color.clear.frame(width: GlassMetrics.switchSize.width, height: GlassMetrics.switchSize.height)
            }
            AutomationSentenceView(sentence: facts.sentence(profile), style: .body)
            // The status moves under the recent-days strip when both no longer fit on one line
            // (large Dynamic Type), instead of breaking mid-word beside it.
            ViewThatFits(in: .horizontal) {
                HStack {
                    AutomationRecentStrip(days: facts.recentDays(profile, ledger: ledgerStore.ledger))
                    Spacer(minLength: 8)
                    cardStatus(profile).fixedSize()
                }
                VStack(alignment: .leading, spacing: 8) {
                    AutomationRecentStrip(days: facts.recentDays(profile, ledger: ledgerStore.ledger))
                    cardStatus(profile).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface()
        .contentShape(Rectangle())
    }

    private func cardStatus(_ profile: ExportProfile) -> some View {
        Text(facts.statusLine(profile)).glassFont(.caption).foregroundStyle(palette.muted)
    }

    /// Onboarding v2's no-access state: the daily schedule is off and says why,
    /// with the trial one tap away. Never shows a next run it cannot keep.
    private func accessStrip(_ profile: ExportProfile) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "clock.badge.exclamationmark")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(palette.coral)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(facts.entry(profile).map { $0.frequency == .daily } ?? true
                     ? String(localized: "Daily at \(facts.scheduleTimeDescription(profile)) is off")
                     : String(localized: "Scheduled runs are off"))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(palette.text)
                Text("Automatic notes need a subscription")
                    .font(.system(size: 12.5))
                    .foregroundStyle(palette.sec)
            }
            Spacer(minLength: 8)
            Button(String(localized: "Try free")) { showAccessPaywall = true }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(palette.bg)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .background(Capsule().fill(palette.text))
                .frame(minHeight: GlassMetrics.touchTarget)
                .buttonStyle(.plain)
                .accessibilityIdentifier("glass.automation.tryFree")
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(palette.coral.opacity(0.10)))
    }

    /// iPadAutomationsG's list row: a plain row (no card) with the profile dot, name,
    /// next run, and "when → where"; the open automation is highlighted.
    private func paneRow(_ profile: ExportProfile) -> some View {
        let sentence = facts.sentence(profile)
        let isSelected = paneProfileID == profile.id
        let index = profileStore.profiles.firstIndex { $0.id == profile.id } ?? 0
        var line = AttributedString(sentence.values[.when] ?? "")
        line.foregroundColor = palette.sec
        line.font = .footnote
        var arrow = AttributedString(" → ")
        arrow.foregroundColor = palette.sec
        var destination = AttributedString(sentence.values[.where] ?? "")
        destination.foregroundColor = palette.text
        destination.font = .system(.subheadline, design: .monospaced).weight(.medium)
        line.append(arrow)
        line.append(destination)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle()
                    .fill(palette.profileColor(at: index))
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(profile.name)
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text(facts.shortStatus(profile))
                    .font(.system(size: 12))
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
            }
            Text(line)
                .lineLimit(2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(GlassPaneRowBackground(isSelected: isSelected, cornerRadius: 18))
        .accessibilityElement(children: .combine)
    }
}

/// AutomationDetailG: the hub for one profile.
struct AutomationDetailScreen: View {
    @ObservedObject var coordinator: ExportProfileCoordinator
    @ObservedObject private var profileStore: ExportProfileStore
    @ObservedObject private var entryStore: ScheduledExportEntryStore
    let profileID: UUID
    let onRun: (UUID) -> Void
    let onPreview: (UUID) -> Void
    let onSchedulesChanged: () -> Void
    /// The iPad pane is already the composer, so its pushed detail drops "Edit sentence".
    let showsComposerLink: Bool

    @Environment(\.glassPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @EnvironmentObject private var schedulingManager: SchedulingManager
    @EnvironmentObject private var syncService: SyncService
    @State private var showSchedule = false
    @State private var page: GlassProfilePageKind?
    @State private var idCopied = false
    @State private var showDeleteConfirmation = false
    @State private var showRename = false
    @State private var renameText = ""
    @State private var contextBindingPeer: UUID?
    @State private var pendingContextPeer: UUID?
    @State private var showContextBindingConfirmation = false
    @State private var contextBindingError: String?
    @State private var duplicateConfirmation: AutomationDuplicateConfirmation?
    @State private var openedCopyID: UUID?
    @State private var showMyselfMdSignIn = false

    init(
        coordinator: ExportProfileCoordinator,
        profileID: UUID,
        onRun: @escaping (UUID) -> Void,
        onPreview: @escaping (UUID) -> Void,
        onSchedulesChanged: @escaping () -> Void,
        showsComposerLink: Bool = true
    ) {
        self.coordinator = coordinator
        _profileStore = ObservedObject(wrappedValue: coordinator.profileStore)
        _entryStore = ObservedObject(wrappedValue: coordinator.scheduledEntryStore)
        self.profileID = profileID
        self.onRun = onRun
        self.onPreview = onPreview
        self.onSchedulesChanged = onSchedulesChanged
        self.showsComposerLink = showsComposerLink
    }

    private var facts: AutomationFacts { AutomationFacts(coordinator: coordinator) }

    var body: some View {
        if let profile = profileStore.profile(id: profileID) {
            content(profile)
        }
    }

    private func content(_ profile: ExportProfile) -> some View {
        let entry = entryStore.entries.first { $0.profileID == profile.id }
        return ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                VStack(alignment: .leading, spacing: 10) {
                    GlassSectionLabel(title: String(localized: "Automation"))
                    AutomationSentenceView(sentence: facts.sentence(profile), style: .body)
                    if showsComposerLink {
                        NavigationLink {
                            ComposerScreen(coordinator: coordinator, profileID: profile.id, onPreview: onPreview, onSchedulesChanged: onSchedulesChanged)
                        } label: {
                            Text(verbatim: String(localized: "Edit sentence") + " →")
                                .glassFont(.caption)
                                .foregroundStyle(palette.accent)
                                .frame(minHeight: GlassMetrics.touchTarget)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("glass.automation.editSentence")
                    }
                }
                .padding(GlassMetrics.panelPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassSurface()

                // AutomationDetailG: three equal neutral buttons.
                HStack(spacing: 8) {
                    Button(String(localized: "Run now")) { onRun(profile.id) }
                    Button(String(localized: "Duplicate")) {
                        configurationProtection.performConfigurationChange {
                            if let copy = coordinator.duplicateProfile(id: profile.id) {
                                duplicateConfirmation = AutomationDuplicateConfirmation(copy: copy)
                            }
                        }
                    }
                    .accessibilityIdentifier("glass.automation.duplicate")
                    if let entry {
                        Button(entry.isEnabled ? String(localized: "Pause") : String(localized: "Resume")) {
                            setEnabled(!entry.isEnabled, profileID: profile.id)
                        }
                    }
                }
                .buttonStyle(GlassSecondaryButtonStyle())

                let overlapping = coordinator.overlappingProfileNames(for: profile.id)
                if !overlapping.isEmpty {
                    GlassBanner(
                        title: String(localized: "Overlapping exports", comment: "Card title for the profile output-overlap warning"),
                        message: String(
                            localized: "This profile writes the same files as \(overlapping.joined(separator: ", ")). The later run overwrites the earlier one. Give each profile its own folder or filename template to keep them separate.",
                            comment: "Detail warning that this profile's output files overlap other profiles; the interpolated value is a comma-separated profile name list"
                        ),
                        systemImage: "exclamationmark.triangle",
                        tone: .warning
                    )
                    .accessibilityIdentifier("export.profiles.overlap-warning")
                }

                AutomationRecentRunsSection(
                    profileID: profile.id,
                    runs: AutomationRunStore.shared,
                    onSignIn: { showMyselfMdSignIn = true },
                    onRunNow: { onRun(profile.id) }
                )
                .sheet(isPresented: $showMyselfMdSignIn) {
                    GlassMyselfMdConnectSheet(
                        profileID: profile.id,
                        profileName: profile.name,
                        scheduleDescription: facts.sentence(profile).plainText,
                        historyRange: MyselfMdConnectionStore.shared.record(profileID: profile.id)?.historyRange ?? .none,
                        onConnected: { _ in }
                    )
                }

                section(String(localized: "Settings")) {
                    AutomationSettingsRows(
                        profile: profile,
                        entry: entry,
                        onRename: {
                            renameText = profile.name
                            showRename = true
                        },
                        onPage: { page = $0 },
                        onSchedule: { showSchedule = true }
                    )
                }

                section(String(localized: "Automation & CLI")) {
                    GlassPanel {
                        GlassRow(title: String(localized: "Profile ID"), subtitle: profile.id.uuidString) {
                            Button(idCopied ? String(localized: "Copied") : String(localized: "Copy")) {
                                UIPasteboard.general.string = profile.id.uuidString
                                idCopied = true
                            }
                            .buttonStyle(.plain)
                            .glassFont(.caption)
                            .foregroundStyle(palette.text)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 32)
                            .background(Capsule().fill(palette.surface2))
                            .frame(minHeight: GlassMetrics.touchTarget)
                            .accessibilityLabel(String(localized: "Copy profile ID", comment: "Accessibility label for the copy ID button"))
                        }
                        Button {
                            if let url = URL(string: "shortcuts://") { openURL(url) }
                        } label: {
                            GlassRow(
                                title: String(localized: "Use in Shortcuts"),
                                subtitle: String(localized: "“Export Yesterday's Health Data” → Profile: \(profile.name)")
                            ) {
                                Image(systemName: "chevron.right").foregroundStyle(palette.muted)
                            }
                        }
                        .buttonStyle(.plain)
                        if profile.target == .connectedMac {
                            Button(action: requestContextBinding) {
                                GlassRow(
                                    title: String(localized: "Bind context to this Mac"),
                                    subtitle: String(localized: "Lets refresh shortcuts use the authenticated Mac’s encrypted context")
                                ) {
                                    if contextBindingPeer != nil {
                                        Text(String(localized: "Bound")).glassFont(.rowSubtitle).foregroundStyle(palette.ok)
                                    }
                                    Image(systemName: "chevron.right").foregroundStyle(palette.muted)
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("export.profiles.bind-context")
                        }
                        ProfileRunOverlapRow(profileID: profile.id)
                    }
                    Text(verbatim: "healthmd export --profile \(profile.id.uuidString)")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .textSelection(.enabled)
                        .padding(.horizontal, 20)
                        .padding(.top, 6)
                }

                VStack(alignment: .leading, spacing: 6) {
                    GlassPanel {
                        Button(role: .destructive) {
                            configurationProtection.performConfigurationChange { showDeleteConfirmation = true }
                        } label: {
                            Text(String(localized: "Delete automation"))
                                .glassFont(.body)
                                .foregroundStyle(palette.coral)
                                .frame(maxWidth: .infinity, minHeight: GlassMetrics.rowMinHeight)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        // On the button, so the confirmation points at what was tapped.
                        .confirmationDialog(
                            String(localized: "Delete this automation?", comment: "Confirm deleting an automation"),
                            isPresented: $showDeleteConfirmation,
                            titleVisibility: .visible
                        ) {
                            Button(
                                String(localized: "Delete “\(profile.name)”", comment: "Destructive action deleting the named export profile"),
                                role: .destructive
                            ) {
                                if coordinator.deleteProfile(id: profile.id) {
                                    onSchedulesChanged()
                                    dismiss()
                                }
                            }
                            Button(String(localized: "Cancel", comment: "Dismiss delete"), role: .cancel) {}
                        } message: {
                            Text(String(localized: "Deleting keeps files already written."))
                        }
                        .disabled(profileStore.profiles.count <= 1)
                        .opacity(profileStore.profiles.count <= 1 ? 0.4 : 1)
                    }
                    Text(profileStore.profiles.count <= 1
                         ? String(localized: "Keep at least one automation.")
                         : String(localized: "Deleting keeps files already written."))
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.muted)
                        .padding(.horizontal, 20)
                }
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 12)
            .padding(.bottom, GlassMetrics.scrollBottomInset)
        }
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(profile.name)
        .navigationBarTitleDisplayMode(.inline)
        .overlay(alignment: .top) {
            if let duplicateConfirmation {
                duplicatedNotice(duplicateConfirmation)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.2), value: duplicateConfirmation)
        .sensoryFeedback(.impact(weight: .light), trigger: duplicateConfirmation?.id) { _, new in new != nil }
        .task(id: duplicateConfirmation?.id) {
            guard let confirmation = duplicateConfirmation else { return }
            AccessibilityNotification.Announcement(confirmation.message).post()
            try? await Task.sleep(for: AutomationDuplicateConfirmation.visibleDuration)
            if duplicateConfirmation?.id == confirmation.id { duplicateConfirmation = nil }
        }
        .onAppear {
            contextBindingPeer = AppleContextPhoneClient.shared.boundPeer(profileID: profile.id)
        }
        .navigationDestination(item: $page) { GlassProfilePage(kind: $0, coordinator: coordinator, profile: profile) }
        .navigationDestination(item: $openedCopyID) { copyID in
            AutomationDetailScreen(
                coordinator: coordinator,
                profileID: copyID,
                onRun: onRun,
                onPreview: onPreview,
                onSchedulesChanged: onSchedulesChanged,
                showsComposerLink: showsComposerLink
            )
        }
        .navigationDestination(isPresented: $showSchedule) {
            GlassScheduleSheet(profile: profile, entry: entry, entryStore: entryStore) { updated in
                _ = entryStore.upsert(updated)
                schedulingManager.refreshScheduledAutomation()
                onSchedulesChanged()
            }
            .glassTheme()
        }
        .alert(String(localized: "Name"), isPresented: $showRename) {
            TextField(String(localized: "Name"), text: $renameText)
            Button(String(localized: "Save", comment: "Confirm rename")) {
                _ = coordinator.renameProfile(id: profile.id, to: renameText)
            }
            .disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button(String(localized: "Cancel", comment: "Dismiss rename"), role: .cancel) {}
        }
        .alert("Bind context automation?", isPresented: $showContextBindingConfirmation) {
            Button("Bind to this Mac") { bindContextAutomation() }
            Button("Cancel", role: .cancel) { pendingContextPeer = nil }
        } message: {
            Text("Allow this profile’s refresh shortcuts to use the currently authenticated Mac’s encrypted context. Confirm again to replace an earlier binding. This does not change file exports.")
        }
        .alert("Context automation unavailable", isPresented: Binding(
            get: { contextBindingError != nil },
            set: { if !$0 { contextBindingError = nil } }
        )) {
            Button("OK", role: .cancel) { contextBindingError = nil }
        } message: {
            Text(contextBindingError ?? "")
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            GlassSectionLabel(title: title)
            content()
        }
    }

    /// "Duplicated as “<name>”" with Open, which shows the copy (Android's snackbar action).
    private func duplicatedNotice(_ confirmation: AutomationDuplicateConfirmation) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(palette.ok)
                .accessibilityHidden(true)
            Text(confirmation.message)
                .glassFont(.caption)
                .foregroundStyle(palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("glass.automation.duplicated")
            Button(String(localized: "Open")) {
                self.duplicateConfirmation = nil
                openedCopyID = confirmation.copyID
            }
            .buttonStyle(.plain)
            .glassFont(.caption)
            .foregroundStyle(palette.accent)
            .frame(minHeight: GlassMetrics.touchTarget)
            .accessibilityIdentifier("glass.automation.duplicated.open")
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
    }

    private func requestContextBinding() {
        configurationProtection.performConfigurationChange {
            guard syncService.canUsePhoneContextAutomation,
                  let peer = syncService.authenticatedContextPeerID else {
                contextBindingError = AppleContextPhoneClient.ClientError.unavailable.localizedDescription
                return
            }
            pendingContextPeer = peer
            showContextBindingConfirmation = true
        }
    }

    private func bindContextAutomation() {
        let peer = pendingContextPeer
        pendingContextPeer = nil
        configurationProtection.performConfigurationChange {
            do {
                guard let peer, let profile = profileStore.profile(id: profileID), profile.target == .connectedMac else {
                    throw AppleContextPhoneClient.ClientError.profile
                }
                try AppleContextPhoneClient.shared.bind(profileID: profileID, expectedPeerID: peer)
                contextBindingPeer = peer
            } catch {
                contextBindingError = error.localizedDescription
            }
        }
    }

    private func setEnabled(_ isEnabled: Bool, profileID: UUID) {
        configurationProtection.performConfigurationChange {
            entryStore.update(profileID: profileID) { $0.isEnabled = isEnabled }
            AutomationScheduleSwitch.didSwitch(
                isEnabled: isEnabled,
                entries: entryStore.entries,
                schedulingManager: schedulingManager
            )
            onSchedulesChanged()
        }
    }
}

/// The composer's field list: the profile's fields with their frontmatter keys. Checks
/// are staged until Save; unchecked fields stay listed so the change can be undone.
struct ComposerFieldList: View {
    let settings: ExportSettingsSnapshot
    let pending: [String: Bool]
    let onShowMetrics: () -> Void
    let onToggle: (String) -> Void
    /// Where a selected metric goes once saved (staged choice, else saved fields).
    var placement: (String) -> ComposerPlacement = { _ in .property }
    /// Stages a selected metric's placement: every field a property (true) or text only (false).
    var onSetPlacement: (String, Bool) -> Void = { _, _ in }
    /// Opens the metric's fields page (#546) to choose its fields one by one.
    var onChooseFields: (String) -> Void = { _ in }

    @Environment(\.glassPalette) private var palette

    static let visibleRowCount = 6

    private var totalCount: Int {
        HealthMetrics.availableInCurrentBuild
            .filter { !$0.isPendingAppleApproval && $0.availability.isAvailableOnCurrentPlatform }
            .count
    }

    private var fields: [HealthMetricDefinition] {
        let enabled = settings.metricSelection.enabledMetricIDs
        return Self.visibleFields(
            HealthMetrics.availableInCurrentBuild.filter { enabled.contains($0.id) || pending[$0.id] != nil },
            limit: Self.visibleRowCount
        )
    }

    /// Takes one field per category in turn (#345). In catalog order alone, a full Sleep
    /// category (8 fields) filled every row and hid steps or resting heart rate.
    static func visibleFields(_ listed: [HealthMetricDefinition], limit: Int) -> [HealthMetricDefinition] {
        var queues: [HealthMetricCategory: ArraySlice<HealthMetricDefinition>] = [:]
        var categories: [HealthMetricCategory] = []
        for field in listed {
            if queues[field.category] == nil { categories.append(field.category) }
            queues[field.category, default: []].append(field)
        }
        var picked: [HealthMetricDefinition] = []
        while picked.count < limit {
            var tookAny = false
            for category in categories where picked.count < limit {
                guard let next = queues[category]?.popFirst() else { continue }
                picked.append(next)
                tookAny = true
            }
            if !tookAny { break }
        }
        // Rows keep the catalog order the metric picker uses.
        let rank = Dictionary(listed.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        return picked.sorted { rank[$0.id, default: 0] < rank[$1.id, default: 0] }
    }

    private func isOn(_ field: HealthMetricDefinition) -> Bool {
        // The profile's metric selection alone decides what the note holds (#465).
        pending[field.id] ?? settings.metricSelection.enabledMetricIDs.contains(field.id)
    }

    /// The field's first frontmatter key, renamed if the profile customized it.
    private func key(_ field: HealthMetricDefinition) -> String? {
        guard let canonical = HealthMetricExportMapping.frontmatterKeys(for: field.id).first else { return nil }
        return settings.formatCustomization.frontmatterConfig.fields
            .first { $0.originalKey == canonical }?.outputKey ?? canonical
    }

    /// The trailing slot of a selected metric: where its values go, as a menu. It shows the
    /// property key, "text only", or "2 of 4 properties" when only some fields are on.
    @ViewBuilder
    private func placementMenu(field: HealthMetricDefinition, key: String) -> some View {
        let state = placement(field.id)
        let total = HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: field.id).count
        Menu {
            // Title + subtitle: the key on its own line, so iOS does not hyphenate it
            // inside a long "Property: <key>" title. A metric with several fields names
            // the count instead, since all of them come back.
            Button { onSetPlacement(field.id, true) } label: {
                if state == .property { Image(systemName: "checkmark") }
                Text(total > 1 ? String(localized: "All as properties") : String(localized: "Property"))
                if total > 1 {
                    Text(String(localized: "\(total) properties"))
                } else {
                    Text(verbatim: key)
                }
            }
            Button { onSetPlacement(field.id, false) } label: {
                if state == .textOnly { Image(systemName: "checkmark") }
                Text(String(localized: "Text only"))
            }
            if total > 1 {
                Divider()
                Button { onChooseFields(field.id) } label: {
                    if case .partial = state { Image(systemName: "checkmark") }
                    Text(String(localized: "Choose fields…"))
                }
            }
        } label: {
            HStack(spacing: 4) {
                switch state {
                case .property:
                    // Middle truncation keeps the key's distinctive end ("average_…_rate")
                    // if it still does not fit after the name wraps.
                    Text(verbatim: key)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .truncationMode(.middle)
                case .textOnly:
                    pill(String(localized: "text only"))
                case let .partial(on, total):
                    pill(String(localized: "\(on) of \(total) properties"))
                }
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(palette.muted.opacity(0.7))
            }
            .lineLimit(1)
            .frame(minHeight: 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // The key wins the row's width; the metric name wraps to a second line instead.
        .layoutPriority(1)
        .accessibilityLabel(accessibilityPlacement(field: field, key: key, state: state))
        .accessibilityHint(String(localized: "Choose property or text only"))
        .accessibilityIdentifier("glass.composer.field.\(field.id).placement")
    }

    private func pill(_ text: String) -> some View {
        Text(text)
            .glassFont(.caption)
            .foregroundStyle(palette.muted)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .overlay(Capsule().strokeBorder(palette.track, lineWidth: 1))
    }

    private func accessibilityPlacement(field: HealthMetricDefinition, key: String, state: ComposerPlacement) -> String {
        switch state {
        case .property: String(localized: "\(field.localizedDisplayName) is saved as property \(key)")
        case .textOnly: String(localized: "\(field.localizedDisplayName) is saved as text only")
        case let .partial(on, total):
            String(localized: "\(field.localizedDisplayName) is saved as \(on) of \(total) properties")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                GlassSectionLabel(title: String(localized: "Fields in this note"))
                Spacer()
                Button(String(localized: "All \(totalCount)"), action: onShowMetrics)
                    .buttonStyle(.plain)
                    .glassFont(.caption)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: GlassMetrics.touchTarget)
            }
            ForEach(fields, id: \.id) { field in
                let on = isOn(field)
                Rectangle().fill(palette.line).frame(height: 1)
                // Prototype A (#471 review): one row shape for every metric. The check is the
                // metric selection; the trailing slot says where a selected metric goes (its
                // property key, or "text only") and opens a menu to change it.
                HStack(spacing: 12) {
                    Button { onToggle(field.id) } label: {
                        Text(field.localizedDisplayName)
                            .glassFont(.body)
                            .foregroundStyle(palette.text)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .frame(minHeight: 46)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    // Label the Button itself: wrapping it in a separate accessibility
                    // element made VoiceOver announce each field twice.
                    .accessibilityLabel(field.localizedDisplayName)
                    .accessibilityValue(on ? String(localized: "On") : String(localized: "Off"))
                    .accessibilityIdentifier("glass.composer.field.\(field.id)")
                    if let key = key(field) {
                        if on {
                            placementMenu(field: field, key: key)
                        } else {
                            Text(verbatim: key)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(palette.muted.opacity(0.6))
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .layoutPriority(1)
                        }
                    }
                    Button { onToggle(field.id) } label: {
                        ZStack {
                            Circle()
                                .fill(on ? palette.accent : Color.clear)
                                .overlay { if !on { Circle().strokeBorder(palette.track, lineWidth: 1.5) } }
                            if on {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 11, weight: .bold))
                                    .foregroundStyle(palette.accentInk)
                            }
                        }
                        .frame(width: 24, height: 24)
                        .frame(minWidth: 32, minHeight: 46)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHidden(true)
                }
            }
            // The checks are the profile's metric selection, the one switch per metric (#465).
            Rectangle().fill(palette.line).frame(height: 1)
            Text(String(localized: "Checked metrics go into this note. Each is saved as a property you can search in Obsidian, or as text only. Tap the property name to change it."))
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 10)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 6)
        .glassSurface()
        // Contain keeps each row's own identifier; without it the list's id replaced them.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("glass.composer.preview")
    }
}

/// Composer choices staged until Save: field checks and the daily-note switch.
/// Choices made in their own sheets save there, as before.
extension ExportProfile {
    /// This profile showing staged settings, for rows that summarise a composer's draft.
    func withSettings(_ settings: ExportSettingsSnapshot) -> ExportProfile {
        var copy = self
        copy.settings = settings
        return copy
    }
}

struct ComposerDraft: Equatable {
    /// Field checks keyed by metric ID.
    var fields: [String: Bool] = [:]
    /// Selected metrics placed in the body only whose Format → Custom fields go back into
    /// frontmatter on Save ("Add to frontmatter", the #353 recovery path kept by #465).
    var frontmatter: Set<String> = []
    /// Selected metrics written as properties whose fields go to text only on Save.
    var textOnly: Set<String> = []
    var note: Bool?
    /// Formats picked in the composer's inline editor (#557); nil keeps the saved ones.
    var formats: Set<ExportFormat>?
    /// Metrics whose fields the user chose one by one on their fields page ("Choose fields…").
    /// That page saves the switches itself, so Save keeps them as saved: no staged placement and
    /// no "newly selected metric gets every field" on top of them (#562). On its own it changes
    /// nothing, so it doesn't count toward `isEmpty`.
    var chosenFields: Set<String> = []

    var isEmpty: Bool { fields.isEmpty && frontmatter.isEmpty && textOnly.isEmpty && note == nil && formats == nil }

    func settings(from saved: ExportSettingsSnapshot) -> ExportSettingsSnapshot {
        var settings = saved
        if !fields.isEmpty {
            let state = MetricSelectionState()
            saved.metricSelection.apply(to: state)
            for (metricID, enabled) in fields { state.setMetric(metricID, enabled: enabled) }
            // A newly selected metric also gets its frontmatter fields switched on.
            settings.setMetricSelection(MetricSelectionSnapshot.from(state))
        }
        let restored = frontmatter.intersection(settings.metricSelection.enabledMetricIDs)
        if !restored.isEmpty { settings.enableFrontmatterFields(forMetrics: restored) }
        let demoted = textOnly.intersection(settings.metricSelection.enabledMetricIDs)
        if !demoted.isEmpty { settings.disableFrontmatterFields(forMetrics: demoted) }
        for metricID in chosenFields.intersection(settings.metricSelection.enabledMetricIDs) {
            for key in HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: metricID) {
                settings.setFrontmatterField(key, enabled: saved.isFrontmatterFieldEnabled(key))
            }
        }
        if let note {
            settings.dailyNoteInjection.enabled = note
            // As the daily-note page does when the note is switched off.
            if !note { settings.dailyNoteInjection.dailyNotesOnly = false }
        }
        if let formats { settings.exportFormats = formats }
        return settings
    }

    /// Switches one format in or out. The last format stays, since a run must write
    /// something; returning to the saved set unstages the choice.
    mutating func toggleFormat(_ format: ExportFormat, saved: ExportSettingsSnapshot) {
        var next = formats ?? saved.exportFormats
        if next.contains(format) {
            guard next.count > 1 else { return }
            next.remove(format)
        } else {
            next.insert(format)
        }
        formats = next == saved.exportFormats ? nil : next
    }

    /// A second toggle back to the saved value unstages the choice.
    mutating func toggleField(_ metricID: String, saved: ExportSettingsSnapshot) {
        let wasOn = saved.metricSelection.enabledMetricIDs.contains(metricID)
        let next = !(fields[metricID] ?? wasOn)
        fields[metricID] = next == wasOn ? nil : next
        // An unchecked metric has no fields to restore.
        if !next { frontmatter.remove(metricID); textOnly.remove(metricID) }
    }

    /// Stages switching a selected, body-only metric's fields back on in Format → Custom.
    mutating func addToFrontmatter(_ metricID: String, saved: ExportSettingsSnapshot) {
        setPlacement(metricID, asProperty: true, saved: saved)
    }

    /// Stages where a selected metric goes: every field a property, or note text only.
    /// Choosing what is already saved unstages it. A metric saved with only some fields on
    /// counts as neither, so either choice stages a change.
    mutating func setPlacement(_ metricID: String, asProperty: Bool, saved: ExportSettingsSnapshot) {
        guard fields[metricID] ?? saved.metricSelection.enabledMetricIDs.contains(metricID) else { return }
        let savedPlacement = basePlacement(metricID, saved: saved)
        frontmatter.remove(metricID)
        textOnly.remove(metricID)
        // A placement picked after choosing fields replaces them.
        chosenFields.remove(metricID)
        if asProperty, savedPlacement != .property { frontmatter.insert(metricID) }
        if !asProperty, savedPlacement != .textOnly { textOnly.insert(metricID) }
    }

    /// "Choose fields…" opened the metric's fields page, which saves its switches on the profile.
    /// Its staged Property / Text only is dropped so Save doesn't apply it on top of them (#562).
    mutating func chooseFields(_ metricID: String) {
        frontmatter.remove(metricID)
        textOnly.remove(metricID)
        chosenFields.insert(metricID)
    }

    /// Where the metric goes once saved: the staged choice, else the saved fields.
    func placement(_ metricID: String, saved: ExportSettingsSnapshot) -> ComposerPlacement {
        if frontmatter.contains(metricID) { return .property }
        if textOnly.contains(metricID) { return .textOnly }
        return basePlacement(metricID, saved: saved)
    }

    /// Where the metric goes on Save without a placement choice: the staged checks applied, so
    /// a metric checked here (whose fields Save switches on) reads as a property.
    private func basePlacement(_ metricID: String, saved: ExportSettingsSnapshot) -> ComposerPlacement {
        var checksOnly = self
        checksOnly.frontmatter = []
        checksOnly.textOnly = []
        return ComposerPlacement(counts: checksOnly.settings(from: saved).frontmatterFieldCounts(forMetric: metricID))
    }

    /// Key conflicts that saving the staged choices would add: present with them, absent from
    /// the saved settings. Conflicts the profile already had stay with Format → Custom and the
    /// export preflight, so Save never blocks on something it didn't cause.
    func newKeyConflicts(saved: ExportSettingsSnapshot) -> [FrontmatterKeyConflict] {
        func conflicts(_ settings: ExportSettingsSnapshot) -> [FrontmatterKeyConflict] {
            settings.formatCustomization.frontmatterConfig.keyConflicts(
                exportedMetricIDs: settings.metricSelection.enabledMetricIDs)
        }
        // A conflict is new when its key is new or a source joins a key that already clashed.
        var existing: [String: [FrontmatterConflictSource]] = [:]
        for conflict in conflicts(saved) { existing[conflict.outputKey] = conflict.sources }
        return conflicts(settings(from: saved)).filter { conflict in
            guard let before = existing[conflict.outputKey] else { return true }
            return conflict.sources.contains { !before.contains($0) }
        }
    }

    /// Frontmatter keys (as written) that Save adds to or removes from the note.
    func frontmatterChanges(saved: ExportSettingsSnapshot) -> (added: [String], removed: [String]) {
        guard !isEmpty else { return ([], []) }
        let before = saved.writtenMetricFrontmatterKeys
        let after = settings(from: saved).writtenMetricFrontmatterKeys
        return (after.subtracting(before).sorted(), before.subtracting(after).sorted())
    }

    mutating func toggleNote(saved: ExportSettingsSnapshot) {
        let wasOn = saved.dailyNoteInjection.enabled
        let next = !(note ?? wasOn)
        note = next == wasOn ? nil : next
    }
}

/// Where a selected metric's values go in the note.
enum ComposerPlacement: Equatable {
    /// Every field is a frontmatter property.
    case property
    /// No field is on: the values are in the note body only.
    case textOnly
    /// Some of the metric's fields are on.
    case partial(on: Int, total: Int)

    init(counts: (on: Int, total: Int)) {
        if counts.on == counts.total { self = .property }
        else if counts.on == 0 { self = .textOnly }
        else { self = .partial(on: counts.on, total: counts.total) }
    }

}

/// ComposeGlass, ComposeGermanG, ComposeLargeTextG and DuoInnerComposeG.
struct ComposerScreen: View {
    @ObservedObject var coordinator: ExportProfileCoordinator
    @ObservedObject private var profileStore: ExportProfileStore
    @ObservedObject private var entryStore: ScheduledExportEntryStore
    let profileID: UUID
    let onPreview: (UUID) -> Void
    let onSchedulesChanged: () -> Void
    /// Set when the composer opens on its own (from the Archive) rather than from the
    /// detail: "All settings" then pushes the detail instead of returning to it.
    let onRun: ((UUID) -> Void)?

    @Environment(\.glassPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @EnvironmentObject private var schedulingManager: SchedulingManager
    @State private var showSchedule = false
    @State private var page: GlassProfilePageKind?
    /// The metric whose fields page "Choose fields…" opened (#546).
    @State private var fieldsMetricID: String?
    /// Field checks and the note switch, staged until Save.
    @State private var draft = ComposerDraft()
    /// Key conflicts the staged choices would add; Save and Run now stop and show them.
    @State private var blockingConflicts: [FrontmatterKeyConflict] = []
    /// The choice open in the inline editor under the file (#557), if any.
    @State private var inlineToken: AutomationSentence.Token?
    /// Schedule time and look-back moved in the inline editor, staged until Save.
    @State private var stagedEntry: ScheduledExportEntry?
    /// "Set a schedule" (an on-demand automation) opens the schedule switched on.
    @State private var scheduleTurnsOn = false

    init(
        coordinator: ExportProfileCoordinator,
        profileID: UUID,
        onPreview: @escaping (UUID) -> Void,
        onSchedulesChanged: @escaping () -> Void,
        onRun: ((UUID) -> Void)? = nil
    ) {
        self.coordinator = coordinator
        _profileStore = ObservedObject(wrappedValue: coordinator.profileStore)
        _entryStore = ObservedObject(wrappedValue: coordinator.scheduledEntryStore)
        self.profileID = profileID
        self.onPreview = onPreview
        self.onSchedulesChanged = onSchedulesChanged
        self.onRun = onRun
    }

    var body: some View {
        if let profile = profileStore.profile(id: profileID) {
            content(profile)
        }
    }

    private func content(_ profile: ExportProfile) -> some View {
        let savedEntry = entryStore.entries.first { $0.profileID == profile.id }
        let entry = stagedEntry ?? savedEntry
        let draftSettings = draft.settings(from: profile.settings)
        let sentence = AutomationFacts(coordinator: coordinator).composerSentence(profile, settings: draftSettings, entry: entry)
        return HStack(alignment: .top, spacing: 0) {
            composerColumn(profile: profile, entry: entry, sentence: sentence, draftSettings: draftSettings)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    inlineEditor(profile: profile, entry: entry, draftSettings: draftSettings)
                }
            if horizontalSizeClass == .regular {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        ComposerFilePreview(settings: draftSettings, entry: entry, showsLiveSuffix: true, lineLimit: 18)
                        Text(String(localized: "The preview stays beside the sentence while you edit — no switching screens."))
                            .glassFont(.rowSubtitle)
                            .foregroundStyle(palette.muted)
                            .padding(.horizontal, 4)
                    }
                    .padding(GlassMetrics.screenMargin)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .background(palette.bg.ignoresSafeArea())
        // ComposeLargeTextG keeps the bare name so the title fits at the largest sizes.
        .navigationTitle(dynamicTypeSize.isAccessibilitySize ? profile.name : String(localized: "\(profile.name) automation"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "Save")) { save(profile) }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("glass.composer.save")
            }
        }
        .navigationDestination(item: $page) { GlassProfilePage(kind: $0, coordinator: coordinator, profile: profile) }
        .navigationDestination(item: $fieldsMetricID) {
            GlassMetricFieldsScreen(coordinator: coordinator, profile: profile, metricID: $0).glassTheme()
        }
        .alert(
            String(localized: "Key already in use"),
            isPresented: Binding(get: { !blockingConflicts.isEmpty }, set: { if !$0 { blockingConflicts = [] } })
        ) {
            Button(String(localized: "Open Format")) {
                configurationProtection.performConfigurationChange { page = .formatCustom }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(blockingConflicts.map(\.localDescription).joined(separator: "\n\n")
                + "\n\n" + String(localized: "Rename one of them in Format, or keep the metric as text only. Nothing was saved."))
        }
        .navigationDestination(isPresented: $showSchedule) {
            // Opens on the staged time and look-back; its autosave writes them with its own edits.
            GlassScheduleSheet(profile: profile, entry: entry, entryStore: entryStore,
                               turnsOnWhenOpened: scheduleTurnsOn) { updated in
                _ = entryStore.upsert(updated)
                stagedEntry = nil
                schedulingManager.refreshScheduledAutomation()
                onSchedulesChanged()
            }
            .glassTheme()
        }
        .animation(.snappy(duration: 0.25), value: inlineToken)
    }

    /// The tray under the file for the tapped choice (#557).
    @ViewBuilder private func inlineEditor(
        profile: ExportProfile,
        entry: ScheduledExportEntry?,
        draftSettings: ExportSettingsSnapshot
    ) -> some View {
        if let token = inlineToken {
            ComposerInlineEditor(
                token: token,
                settings: draftSettings,
                entry: entry,
                destination: AutomationFacts(coordinator: coordinator).destination(profile),
                onEntry: { updated in
                    configurationProtection.performConfigurationChange {
                        let saved = entryStore.entries.first { $0.profileID == profile.id }
                        stagedEntry = updated == saved ? nil : updated
                    }
                },
                onToggleFormat: { format in
                    configurationProtection.performConfigurationChange {
                        draft.toggleFormat(format, saved: profile.settings)
                    }
                },
                onSetNote: { isOn in
                    configurationProtection.performConfigurationChange {
                        if draftSettings.dailyNoteInjection.enabled != isOn { draft.toggleNote(saved: profile.settings) }
                    }
                },
                onMore: { openFullPage(token) },
                onClose: { inlineToken = nil }
            )
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.bottom, 8)
            // The rows scrolled under the tray must not show through its glass.
            .background(alignment: .bottom) { palette.bg.ignoresSafeArea(edges: .bottom) }
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// The page or sheet that holds every option of a choice.
    private func openFullPage(_ token: AutomationSentence.Token) {
        configurationProtection.performConfigurationChange {
            switch token {
            case .when, .range:
                // The tray offers "Set a schedule" only while there is no schedule.
                scheduleTurnsOn = stagedEntry == nil
                    && !entryStore.entries.contains { $0.profileID == profileID }
                showSchedule = true
            case .metrics: page = .metrics
            case .where: page = .output
            // The full pages save as they go, so a choice staged here would hide theirs.
            case .formats:
                draft.formats = nil
                page = .formats
            case .note:
                draft.note = nil
                page = .dailyNotes
            }
        }
    }

    private var hasStagedChanges: Bool { !draft.isEmpty || stagedEntry != nil }

    /// Commits the inline editor's staged schedule; the schedule sheet saves its own.
    private func saveStagedEntry() {
        guard let stagedEntry else { return }
        _ = entryStore.upsert(stagedEntry)
        self.stagedEntry = nil
        schedulingManager.refreshScheduledAutomation()
        onSchedulesChanged()
    }

    /// Sheet choices save in their sheets; Save commits the staged field checks and note.
    private func save(_ profile: ExportProfile) {
        guard hasStagedChanges else {
            dismiss()
            return
        }
        configurationProtection.performConfigurationChange {
            guard let current = profileStore.profile(id: profile.id) else { return }
            // A property switched back on may reuse a key another field was renamed to.
            let conflicts = draft.newKeyConflicts(saved: current.settings)
            guard conflicts.isEmpty else {
                blockingConflicts = conflicts
                return
            }
            if !draft.isEmpty { coordinator.saveSettings(draft.settings(from: current.settings), for: current) }
            draft = ComposerDraft()
            saveStagedEntry()
            dismiss()
        }
    }

    private func composerColumn(
        profile: ExportProfile,
        entry: ScheduledExportEntry?,
        sentence: AutomationSentence,
        draftSettings: ExportSettingsSnapshot
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if dynamicTypeSize.isAccessibilitySize {
                    listLayout(sentence)
                } else {
                    AutomationSentenceView(
                        sentence: sentence,
                        onToken: { handle($0, profile: profile) },
                        selectedToken: inlineToken
                    )
                        // DuoInnerComposeG pads its narrower card by 18.
                        .padding(horizontalSizeClass == .regular ? 18 : 20)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .glassSurface()
                }
                if horizontalSizeClass == .regular {
                    // The rows read the staged note, as the sentence does.
                    AutomationSettingsRows(
                        profile: profile.withSettings(draftSettings),
                        entry: entry,
                        includesAllRows: false,
                        onPage: { page = $0 },
                        onSchedule: {
                            scheduleTurnsOn = false
                            showSchedule = true
                        }
                    )
                } else {
                    // The "text" of the editor: it re-renders as the tray below changes a choice.
                    ComposerFilePreview(
                        settings: draftSettings,
                        entry: entry,
                        changes: draft.frontmatterChanges(saved: profile.settings)
                    )
                    ComposerFieldList(
                        settings: profile.settings,
                        pending: draft.fields,
                        onShowMetrics: {
                            configurationProtection.performConfigurationChange { page = .metrics }
                        },
                        onToggle: { metricID in
                            configurationProtection.performConfigurationChange {
                                draft.toggleField(metricID, saved: profile.settings)
                            }
                        },
                        placement: { draft.placement($0, saved: profile.settings) },
                        onSetPlacement: { metricID, asProperty in
                            configurationProtection.performConfigurationChange {
                                draft.setPlacement(metricID, asProperty: asProperty, saved: profile.settings)
                            }
                        },
                        onChooseFields: { metricID in
                            // #546: a metric's fields are chosen beside it in Metrics, not in Format.
                            configurationProtection.performConfigurationChange {
                                // The fields page saves its switches; a staged placement must
                                // not override them on Save (#562).
                                draft.chooseFields(metricID)
                                fieldsMetricID = metricID
                            }
                        }
                    )
                    allSettingsRow(profile)
                }
                if let onRun {
                    Button(String(localized: "Run now")) {
                        configurationProtection.performConfigurationChange {
                            guard let current = profileStore.profile(id: profile.id) else { return }
                            let conflicts = draft.newKeyConflicts(saved: current.settings)
                            guard conflicts.isEmpty else {
                                blockingConflicts = conflicts
                                return
                            }
                            if !draft.isEmpty { coordinator.saveSettings(draft.settings(from: current.settings), for: current) }
                            draft = ComposerDraft()
                            saveStagedEntry()
                            onRun(profile.id)
                        }
                    }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("glass.composer.runNow")
                }
            }
            .padding(GlassMetrics.screenMargin)
            .padding(.bottom, GlassMetrics.scrollBottomInset)
        }
        .frame(maxWidth: .infinity)
    }

    /// "All settings": the detail holds every setting. Pushed from the detail, this returns
    /// to it; opened from the Archive, it pushes the detail.
    @ViewBuilder private func allSettingsRow(_ profile: ExportProfile) -> some View {
        if let onRun {
            NavigationLink {
                AutomationDetailScreen(
                    coordinator: coordinator,
                    profileID: profile.id,
                    onRun: onRun,
                    onPreview: onPreview,
                    onSchedulesChanged: onSchedulesChanged,
                    showsComposerLink: false
                )
            } label: { allSettingsLabel }
            .buttonStyle(.plain)
            .accessibilityIdentifier("glass.automation.allSettings")
        } else {
            Button { dismiss() } label: { allSettingsLabel }
                .buttonStyle(.plain)
                .accessibilityIdentifier("glass.automation.allSettings")
        }
    }

    private var allSettingsLabel: some View {
        HStack {
            Text(String(localized: "All settings")).glassFont(.body).foregroundStyle(palette.text)
            Spacer(minLength: 8)
            Text(verbatim: String(localized: "Output · format · entries · schedule") + " →")
                .font(.system(size: 14))
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                // The button reads as "All settings" once; the list of what it holds
                // is a visual hint only.
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 18)
        .frame(minHeight: 52)
        .glassSurface()
        .contentShape(Rectangle())
        // Glass hosts its content in its own accessibility container, so the label is
        // collapsed here, outside it, to one "All settings" element.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "All settings"))
    }

    private func listLayout(_ sentence: AutomationSentence) -> some View {
        GlassPanel {
            ForEach(AutomationSentence.Token.allCases, id: \.self) { token in
                Button {
                    if let profile = profileStore.profile(id: profileID) { handle(token, profile: profile) }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Self.title(for: token)).glassFont(.caption).foregroundStyle(palette.muted)
                        listValue(token, sentence.listValues[token] ?? sentence.values[token] ?? "")
                    }
                    .padding(GlassMetrics.panelPadding)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private func listValue(_ token: AutomationSentence.Token, _ value: String) -> some View {
        if AutomationSentenceView.isPathLike(token, value) {
            Text(verbatim: value).fontDesign(.monospaced).fontWeight(.semibold).glassFont(.body).foregroundStyle(palette.accent)
        } else {
            Text(value).fontWeight(.semibold).glassFont(.body).foregroundStyle(palette.accent)
        }
    }

    private static func title(for token: AutomationSentence.Token) -> String {
        switch token {
        case .when: return String(localized: "When")
        case .range: return String(localized: "Dates")
        case .metrics: return String(localized: "Metrics")
        case .where: return String(localized: "Where")
        case .formats: return String(localized: "Formats")
        case .note: return String(localized: "Daily note")
        }
    }

    /// Tapping a choice opens its control in the tray under the file (#557) instead of
    /// pushing a page; tapping it again closes the tray. The tray links to the full page.
    private func handle(_ token: AutomationSentence.Token, profile: ExportProfile) {
        configurationProtection.performConfigurationChange {
            inlineToken = inlineToken == token ? nil : token
        }
    }
}
#endif
