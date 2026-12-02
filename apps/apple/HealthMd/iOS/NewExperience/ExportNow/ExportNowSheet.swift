#if os(iOS)
import SwiftUI

struct ExportNowRequest: Identifiable, Equatable {
    let id = UUID()
    var profileID: UUID?
    var startDate: Date?
    var endDate: Date?
}

enum ExportNowRange: Hashable {
    case yesterday, last7, last30, custom

    var dayCount: Int? {
        switch self {
        case .yesterday: return 1
        case .last7: return 7
        case .last30: return 30
        case .custom: return nil
        }
    }

    /// The completed days a preset covers, ending yesterday. Nil for custom.
    func dates(now: Date, calendar: Calendar) -> (start: Date, end: Date)? {
        guard let days = dayCount else { return nil }
        let today = calendar.startOfDay(for: now)
        guard let end = calendar.date(byAdding: .day, value: -1, to: today),
              let start = calendar.date(byAdding: .day, value: -days, to: today) else { return nil }
        return (start, end)
    }
}

/// ExportNowG's "Will write" line: "About 14 files · 7 days · daily notes updated".
/// Pure. The file count stays "About": no-data days, roll-ups, sidecars and the data
/// dictionary make the real number differ from days × formats.
enum ExportNowWillWrite {
    static func summary(
        dayCount: Int,
        formatCount: Int,
        summaryOnly: Bool,
        dailyNotesOnly: Bool,
        updatesDailyNotes: Bool,
        rangeText: String,
        locale: Locale = .current
    ) -> String {
        if summaryOnly { return String(localized: "1 range summary for \(rangeText)") }
        let days = max(dayCount, 1)
        var parts: [String] = []
        if !dailyNotesOnly {
            let files = days * max(formatCount, 1)
            parts.append(files == 1 ? String(localized: "About 1 file") : String(localized: "About \(files) files"))
        }
        parts.append(ScheduleSheetCopy.count(days, unit: .day, locale: locale))
        if updatesDailyNotes || dailyNotesOnly {
            parts.append(String(localized: "daily notes updated"))
        }
        return parts.joined(separator: " · ")
    }
}

/// ExportNowG's metrics row: "32 metrics: Activity, Heart, Sleep, …". Pure. Counts what the
/// export reads, the same way MetricsG does: selected metrics this build can export.
enum ExportNowMetricsSummary {
    /// Categories named before the list is cut off with "…".
    static let maxCategories = 3

    static func enabledCount(_ selection: MetricSelectionSnapshot) -> Int {
        selection.enabledMetricIDs.intersection(HealthMetrics.availableMetricIDsInCurrentBuild).count
    }

    /// Categories with at least one selected metric, in MetricsG's order.
    static func categories(_ selection: MetricSelectionSnapshot) -> [HealthMetricCategory] {
        let enabled = selection.enabledMetricIDs.intersection(HealthMetrics.availableMetricIDsInCurrentBuild)
        let byCategory = HealthMetrics.byCategory
        return HealthMetricCategory.availableCases.filter { category in
            (byCategory[category] ?? []).contains { enabled.contains($0.id) }
        }
    }

    static func text(_ selection: MetricSelectionSnapshot) -> String {
        let count = enabledCount(selection)
        guard count > 0 else { return String(localized: "No metrics selected") }
        let names = categories(selection).map(\.displayName)
        var list = names.prefix(maxCategories).joined(separator: ", ")
        if names.count > maxCategories { list += ", …" }
        let countText = String(localized: "\(count) metrics")
        return list.isEmpty ? countText : "\(countText): \(list)"
    }
}

/// ExportNowG. Runs through the same `exportData` path as the existing Export tab. It closes
/// before exporting so the paywall and error sheets owned by `ContentView` can present.
struct ExportNowSheet: View {
    let request: ExportNowRequest
    let profiles: [ArchiveProfile]
    @ObservedObject var advancedSettings: AdvancedExportSettings
    @Binding var startDate: Date
    @Binding var endDate: Date
    @Binding var dateRangePreset: ExportDateRangePreset
    let destinationLabel: String
    let activeProfileID: UUID?
    /// Owns the profiles; the metrics row reads and edits the active one's selection.
    let profileCoordinator: ExportProfileCoordinator?
    let onSelectProfile: (UUID) -> Void
    /// ExportPreviewG, pushed inside this sheet. It gets the action its Export runs.
    let preview: (_ onExport: @escaping () -> Void) -> AnyView
    let onExport: () -> Void

    @Environment(\.glassPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @EnvironmentObject private var healthKitManager: HealthKitManager
    @State private var range: ExportNowRange = .yesterday
    @State private var showPreview = false
    /// The profile whose MetricsG is pushed from the metrics row.
    @State private var metricsProfileID: UUID?
    /// Display-only All Time range; the export itself resolves again when it starts.
    @State private var allTimeDisplayRange: NativeExportDateRangeResolver.ResolvedRange?

    private var calendar: Calendar { .current }

    private var allTimeRangeRequest: NativeExportDateRangeResolver.Request? {
        guard dateRangePreset == .allTime else { return nil }
        return .init(preset: .allTime, startDate: startDate, endDate: endDate, settings: advancedSettings)
    }

    /// The dates this sheet describes: the resolved All Time range when known.
    private var shownStartDate: Date {
        allTimeRangeRequest.flatMap { allTimeDisplayRange.range(for: $0)?.startDate } ?? startDate
    }

    private var shownEndDate: Date {
        allTimeRangeRequest.flatMap { allTimeDisplayRange.range(for: $0)?.endDate } ?? endDate
    }

    private var dayCount: Int {
        let start = calendar.startOfDay(for: shownStartDate)
        let end = calendar.startOfDay(for: shownEndDate)
        return (calendar.dateComponents([.day], from: start, to: end).day ?? 0) + 1
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                    if profiles.count > 1 { profileChips }
                    ExportNowMetricsRow(
                        coordinator: profileCoordinator,
                        liveSelection: advancedSettings.metricSelection,
                        onEdit: { metricsProfileID = $0 }
                    )
                    rangeSection
                    summaryToggle
                    willWrite
                    if dayCount >= 30 && !advancedSettings.summaryOnlyExport {
                        GlassBanner(
                            title: String(localized: "Large export."),
                            message: String(localized: "This can take several minutes; keep Health.md open until it finishes."),
                            systemImage: "clock",
                            tone: .warning
                        )
                    }
                }
                .padding(GlassMetrics.screenMargin)
            }
            .modifier(AllTimeDisplayRangeResolution(
                request: allTimeRangeRequest,
                healthKitManager: healthKitManager,
                resolved: $allTimeDisplayRange))
            // ExportNowG: a plain-text Cancel beside the centred title, and the CTA in a
            // glass footer bar separated from the content.
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button(ctaTitle, action: exportTapped)
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("glass.exportNow.confirm")
                    .padding(.horizontal, GlassMetrics.screenMargin)
                    .padding(.top, 12)
                    .padding(.bottom, 8)
                    .frame(maxWidth: .infinity)
                    .background {
                        Color.clear.glassSurface(in: Rectangle())
                            .overlay(alignment: .top) { Rectangle().fill(palette.edge).frame(height: 1) }
                            .ignoresSafeArea(edges: .bottom)
                    }
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle(String(localized: "Export now"))
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(isPresented: $showPreview) {
                // Export from the preview runs the same checks as this sheet's button.
                preview(exportTapped)
            }
            .navigationDestination(item: $metricsProfileID) { profileID in
                // MetricsG saves to the profile and, for the active one, to the live
                // settings the export reads, so the row and the export both follow.
                if let profileCoordinator,
                   let profile = profileCoordinator.profileStore.profiles.first(where: { $0.id == profileID }) {
                    GlassMetricsScreen(coordinator: profileCoordinator, profile: profile)
                        .glassTheme()
                }
            }
        }
        .glassSheet(palette: palette)
        .presentationDragIndicator(.visible)
        .onAppear(perform: applyRequest)
    }

    private var header: some View {
        ZStack {
            Text("Export now")
                .glassFont(.navTitle)
                .foregroundStyle(palette.text)
                .accessibilityAddTraits(.isHeader)
            HStack {
                Button(String(localized: "Cancel")) { dismiss() }
                    .buttonStyle(.plain)
                    .font(.system(size: 16))
                    .foregroundStyle(palette.sec)
                    .frame(minWidth: 70, minHeight: GlassMetrics.touchTarget, alignment: .leading)
                    .contentShape(Rectangle())
                Spacer()
            }
        }
        .padding(.horizontal, GlassMetrics.screenMargin)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity)
        .background(palette.bg)
    }

    private var profileChips: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle(String(localized: "Profile"))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(profiles) { profile in
                        GlassChip(title: profile.name, isSelected: profile.id == activeProfileID) {
                            configurationProtection.performConfigurationChange {
                                onSelectProfile(profile.id)
                            }
                        }
                    }
                }
            }
        }
    }

    private var rangeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle(String(localized: "Dates"))
            GlassSegmentedControl(
                segments: [
                    .init(value: .yesterday, title: ExportDateRangePreset.yesterday.title),
                    .init(value: .last7, title: String(localized: "7 days")),
                    .init(value: .last30, title: String(localized: "30 days")),
                    .init(value: .custom, title: ExportDateRangePreset.custom.title)
                ],
                selection: Binding(get: { range }, set: select),
                accessibilityIdentifierPrefix: "glass.exportNow.range"
            )
            if range == .custom {
                VStack(spacing: 0) {
                    // Each endpoint reaches any past day; moving one past the other carries it (#168).
                    DatePicker(String(localized: "From"), selection: customDate(CustomDateRangeEditing.startBinding(start: $startDate, end: $endDate)), in: ...Date(), displayedComponents: .date)
                    DatePicker(String(localized: "To"), selection: customDate(CustomDateRangeEditing.endBinding(start: $startDate, end: $endDate)), in: ...Date(), displayedComponents: .date)
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .padding(.vertical, 6)
                .foregroundStyle(palette.text)
                .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
                HStack(spacing: 8) {
                    GlassChip(title: ExportDateRangePreset.today.title, isSelected: dateRangePreset == .today) { selectPreset(.today) }
                    GlassChip(title: ExportDateRangePreset.allTime.title, isSelected: dateRangePreset == .allTime) { selectAllTime() }
                }
            }
            // The sleep day setting (FormatsG) decides which date holds last night; the
            // advice to pick that date only shows while the range leaves it out.
            Group {
                switch (healthKitManager.sleepDayAttribution, rangeIncludesLastNight) {
                case (.nightBegins, false):
                    Text("\(rangeText) · sleep counts noon → noon. For last night, choose Yesterday.")
                case (.nightBegins, true):
                    Text("\(rangeText) · sleep counts noon → noon, so last night is included.")
                case (.morningEnds, false):
                    Text("\(rangeText) · sleep counts on the day you wake. For last night, choose Today.")
                case (.morningEnds, true):
                    Text("\(rangeText) · sleep counts on the day you wake, so last night is included.")
                }
            }
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
        }
    }

    private var summaryToggle: some View {
        Toggle(isOn: Binding(
            get: { advancedSettings.summaryOnlyExport },
            set: { value in
                configurationProtection.performConfigurationChange {
                    advancedSettings.summaryOnlyExport = value
                    // "Range summary only" sits under "Range summaries" everywhere else.
                    // On its own it falls back to daily files, contradicting "1 range
                    // summary", so turning it on here turns on the summary it promises.
                    if value { advancedSettings.generateRangeSummary = true }
                }
            }
        )) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Range summary only").glassFont(.body).foregroundStyle(palette.text)
                Text("One roll-up file; skips daily files, notes and entries")
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.muted)
            }
        }
        .toggleStyle(GlassToggleStyle())
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 8)
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
    }

    private var willWrite: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                sectionTitle(String(localized: "Will write"))
                Spacer()
                Button {
                    showPreview = true
                } label: {
                    Text(verbatim: String(localized: "Preview") + " →")
                        .glassFont(.caption)
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: GlassMetrics.touchTarget)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("glass.exportNow.preview")
            }
            Text(destinationLabel).glassFont(.monoBody).foregroundStyle(palette.muted)
            Text(summaryText).glassFont(.body).foregroundStyle(palette.text)
        }
        .padding(GlassMetrics.panelPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title).glassFont(.caption).foregroundStyle(palette.muted)
    }

    /// Whether the selected dates hold last night's sleep: yesterday when sleep counts
    /// noon → noon, today when it counts on the day you wake.
    private var rangeIncludesLastNight: Bool {
        let today = calendar.startOfDay(for: Date())
        let night = healthKitManager.sleepDayAttribution == .nightBegins
            ? calendar.date(byAdding: .day, value: -1, to: today) ?? today
            : today
        return calendar.startOfDay(for: shownStartDate) <= night && night <= calendar.startOfDay(for: shownEndDate)
    }

    private var rangeText: String {
        let start = shownStartDate.formatted(.dateTime.month(.abbreviated).day())
        guard !calendar.isDate(shownStartDate, inSameDayAs: shownEndDate) else {
            return shownStartDate.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
        }
        return "\(start) – \(shownEndDate.formatted(.dateTime.month(.abbreviated).day()))"
    }

    private var summaryText: String {
        ExportNowWillWrite.summary(
            dayCount: dayCount,
            formatCount: advancedSettings.exportFormats.count,
            summaryOnly: advancedSettings.summaryOnlyExport,
            dailyNotesOnly: advancedSettings.dailyNotesOnlyModeEnabled,
            updatesDailyNotes: updatesDailyNotes,
            rangeText: rangeText
        )
    }

    /// Daily notes are files in a folder; an API or gateway profile never touches them.
    private var updatesDailyNotes: Bool {
        guard advancedSettings.dailyNoteInjection.enabled else { return false }
        if let active = profiles.first(where: { $0.id == activeProfileID }),
           case .endpoint = active.outputPath {
            return false
        }
        return true
    }

    private var ctaTitle: String {
        if advancedSettings.summaryOnlyExport { return String(localized: "Write summary") }
        return range == .yesterday
            ? String(localized: "Export yesterday")
            : String(localized: "Export \(dayCount) days")
    }

    private func applyRequest() {
        if let profileID = request.profileID, profileID != activeProfileID {
            onSelectProfile(profileID)
        }
        if let start = request.startDate, let end = request.endDate {
            range = .custom
            dateRangePreset = .custom
            startDate = start
            endDate = end
        } else {
            select(.yesterday)
        }
    }

    /// The sheet's dates are a one-off choice for this run, not saved configuration,
    /// so Lock configuration never blocks them.
    private func select(_ newRange: ExportNowRange) {
        range = newRange
        guard let dates = newRange.dates(now: Date(), calendar: calendar) else {
            dateRangePreset = .custom
            return
        }
        dateRangePreset = newRange == .yesterday ? .yesterday : .custom
        startDate = dates.start
        endDate = dates.end
    }

    private func selectPreset(_ preset: ExportDateRangePreset) {
        dateRangePreset = preset
        guard let resolved = preset.resolvedRange(currentStartDate: startDate, currentEndDate: endDate) else { return }
        startDate = resolved.startDate
        endDate = resolved.endDate
    }

    /// Manual edits end preset semantics, including any pending All Time lookup.
    /// Otherwise foreground restoration can replace the dates the user just chose.
    private func customDate(_ date: Binding<Date>) -> Binding<Date> {
        Binding(get: { date.wrappedValue }, set: { value in
            dateRangePreset = .custom
            date.wrappedValue = value
        })
    }

    private func selectAllTime() {
        // Admission resolves the selected metrics without mutating saved date preferences.
        dateRangePreset = .allTime
    }

    private func exportTapped() {
        // The root owns discovery, resolved scale confirmation and history admission.
        closeAndExport()
    }

    private func closeAndExport() {
        dismiss()
        onExport()
    }
}

/// ExportNowG's metrics row: what the export will contain, for the active profile. It
/// observes the profile store, so switching the profile chip or editing in MetricsG
/// updates it. Without a profile it describes the live selection and offers no Edit.
private struct ExportNowMetricsRow: View {
    let coordinator: ExportProfileCoordinator?
    @ObservedObject var liveSelection: MetricSelectionState
    let onEdit: (UUID) -> Void

    @Environment(\.glassPalette) private var palette

    var body: some View {
        if let coordinator {
            ProfileObserver(store: coordinator.profileStore) { active in
                content(for: active)
            }
        } else {
            content(for: nil)
        }
    }

    private func content(for profile: ExportProfile?) -> some View {
        let selection = profile?.settings.metricSelection ?? MetricSelectionSnapshot.from(liveSelection)
        let summary = ExportNowMetricsSummary.text(selection)
        let isEmpty = ExportNowMetricsSummary.enabledCount(selection) == 0
        let label = VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text("Metrics").glassFont(.caption).foregroundStyle(palette.muted)
                Spacer(minLength: 8)
                if profile != nil {
                    Text(verbatim: String(localized: "Edit") + " →")
                        .glassFont(.caption)
                        .foregroundStyle(palette.accent)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if isEmpty {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(palette.coral)
                        .accessibilityHidden(true)
                }
                Text(summary)
                    .glassFont(.body)
                    .foregroundStyle(isEmpty ? palette.coral : palette.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(GlassMetrics.panelPadding)
        .frame(maxWidth: .infinity, minHeight: GlassMetrics.touchTarget, alignment: .leading)
        .contentShape(Rectangle())
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)

        return Group {
            if let profile {
                Button { onEdit(profile.id) } label: { label }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(String(localized: "Metrics"))
                    .accessibilityValue(summary)
                    .accessibilityAddTraits(.isButton)
            } else {
                label
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(String(localized: "Metrics"))
                    .accessibilityValue(summary)
            }
        }
        .accessibilityIdentifier("glass.exportNow.metrics")
    }

    /// Re-renders on every profile store change and hands over the active profile.
    private struct ProfileObserver<Content: View>: View {
        @ObservedObject var store: ExportProfileStore
        @ViewBuilder let content: (ExportProfile?) -> Content

        var body: some View {
            content(store.profiles.first { $0.id == store.activeProfileID })
        }
    }
}
#endif
