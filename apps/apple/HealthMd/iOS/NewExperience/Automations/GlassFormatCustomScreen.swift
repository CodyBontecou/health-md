#if os(iOS)
import SwiftUI

/// FormatCustomG. Edits a copy of the profile's customization and saves it as it changes.
/// Frontmatter fields are edited on native glass pages; custom templates reuse the existing
/// editor on that copy. Reset is in the header, as on the board.
struct GlassFormatCustomScreen: View {
    private enum Section: Hashable { case frontmatter, body, units }

    let coordinator: ExportProfileCoordinator
    let profile: ExportProfile

    @Environment(\.glassPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var customization: FormatCustomization
    @State private var section = Section.frontmatter
    @State private var addFieldKind: GlassUserFieldsScreen.Kind?
    @State private var showAddFieldChoice = false
    @State private var showResetConfirmation = false

    init(coordinator: ExportProfileCoordinator, profile: ExportProfile) {
        self.coordinator = coordinator
        self.profile = profile
        let customization = FormatCustomization()
        profile.settings.formatCustomization.apply(to: customization)
        customization.frontmatterConfig.migrateMissingDefaultFields()
        _customization = StateObject(wrappedValue: customization)
    }

    var body: some View {
        // FormatCustomG stacks all three sections on one page; the Section control
        // above them scrolls to the one chosen.
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                    VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) { frontmatter }
                        .id(Section.frontmatter)
                    VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                        GlassSectionLabel(title: String(localized: "Markdown body"))
                        markdownBody
                    }
                    .id(Section.body)
                    VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                        GlassSectionLabel(title: String(localized: "Dates & units"))
                        datesAndUnits
                    }
                    .id(Section.units)
                }
                .padding(GlassMetrics.screenMargin)
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                GlassSegmentedControl(
                    segments: [
                        .init(value: .frontmatter, title: String(localized: "Frontmatter")),
                        .init(value: .body, title: String(localized: "Markdown body")),
                        .init(value: .units, title: String(localized: "Dates & units"))
                    ],
                    selection: Binding(
                        get: { section },
                        set: { value in
                            section = value
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                                proxy.scrollTo(value, anchor: .top)
                            }
                        }
                    )
                )
                .padding(.horizontal, GlassMetrics.screenMargin)
                .padding(.vertical, 8)
                .background(palette.bg)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .tint(palette.accent)
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(String(localized: "Customize format"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(String(localized: "Reset")) { showResetConfirmation = true }
                    .accessibilityIdentifier("glass.formatCustom.reset")
            }
        }
        .confirmationDialog(
            String(localized: "Reset format customization?"),
            isPresented: $showResetConfirmation,
            titleVisibility: .visible
        ) {
            Button(String(localized: "Reset"), role: .destructive, action: reset)
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text("Field names, the Markdown body, and date and unit choices return to their defaults for this automation.")
        }
        .glassAutosave(
            FormatCustomizationSnapshot.from(customization),
            revert: { $0.apply(to: customization) },
            save: { value in coordinator.saveSettings(for: profile) { $0.formatCustomization = value } }
        )
    }

    private var config: FrontmatterConfiguration { customization.frontmatterConfig }

    /// Choosing Custom for the first time seeds a working DD-MM-YYYY pattern.
    private var dateFormatSelection: Binding<DateFormatPreference> {
        Binding(
            get: { customization.dateFormat },
            set: { value in
                if value == .custom, customization.customDatePattern.isEmpty {
                    customization.customDatePattern = CustomDatePattern.defaultPattern
                }
                customization.dateFormat = value
            }
        )
    }

    @ViewBuilder private var datesAndUnits: some View {
        GlassPanel {
            GlassMenuRow(
                title: String(localized: "Date format"),
                selection: dateFormatSelection,
                options: DateFormatPreference.allCases,
                label: \.displayName,
                identifier: "glass.formatCustom.dateFormat"
            )
            if customization.dateFormat == .custom {
                GlassTemplateField(
                    title: String(localized: "Date pattern"),
                    text: $customization.customDatePattern,
                    tokens: DatePlaceholderTemplate.tokens,
                    placeholder: CustomDatePattern.defaultPattern,
                    identifier: "glass.formatCustom.customDatePattern"
                )
                if !customization.customDatePattern.isEmpty {
                    Button(String(localized: "Clear pattern")) { customization.customDatePattern = "" }
                        .glassFont(.rowSubtitle)
                        .padding(.horizontal, GlassMetrics.panelPadding)
                        .padding(.bottom, 8)
                        .frame(minHeight: GlassMetrics.touchTarget)
                        .accessibilityIdentifier("glass.formatCustom.clearDatePattern")
                }
            }
            GlassRow(title: String(localized: "Date property preview")) {
                Text(verbatim: customization.formatDate(TestMode.formatPreviewDate ?? Date()))
                    .glassFont(.monoBody)
                    .foregroundStyle(palette.muted)
                    .accessibilityIdentifier("glass.formatCustom.datePreview")
            }
            GlassMenuRow(
                title: String(localized: "Time format"),
                selection: $customization.timeFormat,
                options: TimeFormatPreference.allCases,
                label: \.displayName
            )
        }
        if customization.dateFormat == .custom,
           !CustomDatePattern.isValid(customization.customDatePattern) {
            GlassBanner(
                title: String(localized: "This date pattern can't be used, so exports write ISO 8601 (2026-01-13). Use placeholders such as {day}-{month}-{year} with letters, digits, spaces, or - . / _ , between them."),
                systemImage: "exclamationmark.triangle",
                tone: .warning
            )
            .accessibilityIdentifier("glass.formatCustom.customDatePatternInvalid")
        }
        GlassSectionLabel(title: String(localized: "Units"))
        GlassSegmentedControl(
            segments: UnitPreference.allCases.map { .init(value: $0, title: $0.displayName) },
            selection: $customization.unitPreference
        )
    }

    /// This profile's metrics, the only authority over which metrics a note holds (#465).
    private var exportedMetricIDs: Set<String> { profile.settings.metricSelection.enabledMetricIDs }

    /// Fields of the profile's metrics, plus fields no metric owns. Fields of metrics the
    /// profile does not export are not listed: switching them on could not add a metric.
    private var listedFields: [CustomFrontmatterField] {
        config.fields.filter {
            HealthMetricExportMapping.profileExportsFrontmatterField($0.originalKey, enabledMetricIDs: exportedMetricIDs)
        }
    }

    @ViewBuilder private var frontmatter: some View {
        let fields = listedFields
        let groups = FrontmatterFieldGroup.grouped(fields)
        let coreEnabled = (config.includeDate ? 1 : 0) + (config.includeType ? 1 : 0)
        let enabled = coreEnabled + fields.filter(\.isEnabled).count
        GlassSectionLabel(title: String(localized: "Fields · \(enabled) of \(fields.count + 2)"))
        GlassPanel {
            fieldLink(String(localized: "Core metadata"), value: String(localized: "\(coreEnabled) of \(2)")) {
                GlassFrontmatterCoreScreen(config: config)
            }
            ForEach(groups, id: \.group) { entry in
                let count = entry.fields.filter(\.isEnabled).count
                fieldLink(entry.group.title, value: String(localized: "\(count) of \(entry.fields.count)")) {
                    GlassFrontmatterGroupScreen(config: config, group: entry.group, exportedMetricIDs: exportedMetricIDs)
                }
            }
        }
        Text("Tap a field to rename its key. Search is at the top of each category.")
            .glassFont(.rowSubtitle)
            .foregroundStyle(palette.muted)
            .padding(.horizontal, 20)
        // Metrics are chosen per profile only; these switches place their fields (#465). A
        // metric with several fields has them chosen in Metrics too (#546); here they are renamed.
        Text(String(localized: "Only this automation's metrics are listed; choose metrics in Metrics. A field switched off here stays out of frontmatter, and its data stays in the note body."))
            .glassFont(.rowSubtitle)
            .foregroundStyle(palette.muted)
            .padding(.horizontal, 20)
            .accessibilityIdentifier("glass.formatCustom.frontmatterOwnership")
        Text(String(localized: "A metric with several fields, such as Workouts, has its fields chosen in Metrics. Here you rename them."))
            .glassFont(.rowSubtitle)
            .foregroundStyle(palette.muted)
            .padding(.horizontal, 20)
            .accessibilityIdentifier("glass.formatCustom.fieldsChosenInMetrics")

        // 3.5 parity: bulk field actions from the classic Frontmatter Fields menu.
        GlassPanel {
            fieldAction(String(localized: "Enable All Fields"), systemImage: "checkmark.circle",
                        identifier: "glass.formatCustom.enableAllFields") {
                config.setAllFieldsEnabled(true, skippingFieldsChosenInMetrics: true)
            }
            fieldAction(String(localized: "Disable All Fields"), systemImage: "circle",
                        identifier: "glass.formatCustom.disableAllFields") {
                config.setAllFieldsEnabled(false, skippingFieldsChosenInMetrics: true)
            }
            fieldAction(String(localized: "Reset Names"), systemImage: "arrow.counterclockwise",
                        identifier: "glass.formatCustom.resetFieldNames") { config.resetFieldNames() }
        }

        GlassSectionLabel(title: String(localized: "Your fields"))
        GlassPanel {
            fieldLink(
                String(localized: "Custom fields"),
                subtitle: String(localized: "Same value in every export, e.g. type: health"),
                value: "\(config.customFields.count)"
            ) {
                GlassUserFieldsScreen(config: config, kind: .custom)
            }
            fieldLink(
                String(localized: "Placeholder fields"),
                subtitle: String(localized: "Left empty to fill in later, e.g. mood"),
                value: "\(config.placeholderFields.count)"
            ) {
                GlassUserFieldsScreen(config: config, kind: .placeholder)
            }
            GlassAddFieldButton { showAddFieldChoice = true }
        }
        .confirmationDialog(String(localized: "Add field"), isPresented: $showAddFieldChoice) {
            Button(String(localized: "Add Custom Field")) { addFieldKind = .custom }
            Button(String(localized: "Add Placeholder Field")) { addFieldKind = .placeholder }
        }
        .glassAddFieldAlerts(config: config, kind: addFieldKind, onDismiss: { addFieldKind = nil })
    }

    private func fieldAction(
        _ title: String,
        systemImage: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            GlassRow(title: title) {
                Image(systemName: systemImage)
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }

    private func fieldLink<Destination: View>(
        _ title: String,
        subtitle: String? = nil,
        value: String,
        @ViewBuilder destination: @escaping () -> Destination
    ) -> some View {
        NavigationLink(destination: destination) {
            GlassRow(title: title, subtitle: subtitle) {
                Text(verbatim: value).glassFont(.body).foregroundStyle(palette.muted).lineLimit(1).fixedSize()
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var markdownBody: some View {
        GlassPanel {
            labelledControl(String(localized: "Template")) {
                GlassSegmentedControl(
                    segments: MarkdownTemplateStyle.allCases.map { .init(value: $0, title: $0.displayName) },
                    selection: $customization.markdownTemplate.style
                )
            }
            labelledControl(String(localized: "Bullets")) {
                GlassSegmentedControl(
                    segments: MarkdownTemplateConfig.BulletStyle.allCases.map { .init(value: $0, title: $0.rawValue) },
                    selection: $customization.markdownTemplate.bulletStyle
                )
            }
            labelledControl(String(localized: "Heading level")) {
                GlassSegmentedControl(
                    segments: [1, 2, 3].map { .init(value: $0, title: "H\($0)") },
                    selection: $customization.markdownTemplate.sectionHeaderLevel
                )
            }
            GlassToggleRow(
                title: String(localized: "Summary line"),
                subtitle: String(localized: "Short overview under the title"),
                isOn: $customization.markdownTemplate.includeSummary
            )
            GlassToggleRow(
                title: String(localized: "Category emoji"),
                isOn: $customization.markdownTemplate.useEmoji
            )
            // #167: the classic editor's switch, with its copy, on the 4.0 page too.
            GlassWorkoutTableToggleRow(isOn: $customization.markdownTemplate.includeWorkoutDetailsAndMetadata)
        }
        // Custom template text and the preview; the choices above aren't repeated there.
        GlassPanel {
            NavigationLink {
                GlassMarkdownTemplatePage(config: $customization.markdownTemplate)
            } label: {
                GlassRow(
                    title: String(localized: "Edit template"),
                    subtitle: customization.markdownTemplate.style == .custom
                        ? String(localized: "Your custom template text")
                        : String(localized: "Preview, or write your own")
                ) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
            }
            .buttonStyle(.plain)
        }
    }

    private func labelledControl<Control: View>(_ title: String, @ViewBuilder control: () -> Control) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).glassFont(.body).foregroundStyle(palette.text)
            control()
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 12)
    }

    private func reset() {
        FormatCustomizationSnapshot.from(FormatCustomization()).apply(to: customization)
    }
}

/// The workout Details/Metadata switch in glass style. Copy and accessibility come from the
/// classic row's `WorkoutTableTogglePresentation`, so both screens share one set of strings.
struct GlassWorkoutTableToggleRow: View {
    static let identifier = "glass.formatCustom.workoutDetailsAndMetadata"

    @Binding var isOn: Bool
    @Environment(\.locale) private var locale

    func presentation(bundle: Bundle = .main, locale: Locale = .current) -> WorkoutTableTogglePresentation {
        WorkoutTableTogglePresentation(isOn: isOn, bundle: bundle, locale: locale)
    }

    var body: some View {
        let copy = presentation(locale: locale)
        GlassToggleRow(title: copy.title, subtitle: copy.subtitle, isOn: $isOn)
            .accessibilityLabel(copy.accessibilityLabel)
            .accessibilityHint(copy.accessibilityHint)
            .accessibilityValue(copy.accessibilityValue)
            .accessibilityIdentifier(Self.identifier)
    }
}

/// The Markdown template's own page: custom template text and a preview. Style, bullets,
/// heading level, summary and emoji are set on the page that opens this one, so they aren't
/// repeated here (the classic `MarkdownTemplateView` still shows them for the old flow).
struct GlassMarkdownTemplatePage: View {
    @Binding var config: MarkdownTemplateConfig
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @FocusState private var editorFocused: Bool
    @Environment(\.glassPalette) private var palette

    var body: some View {
        GlassSettingsPage(title: String(localized: "Template")) {
            if config.style == .custom {
                VStack(alignment: .leading, spacing: 8) {
                    GlassSectionLabel(title: String(localized: "Custom template"))
                    TextEditor(text: configurationProtection.protecting($config.customTemplate))
                        .glassFont(.monoBody)
                        .scrollContentBackground(.hidden)
                        .scrollDismissesKeyboard(.interactively)
                        .focused($editorFocused)
                        .frame(minHeight: 220)
                        .glassInputChrome(isFocused: editorFocused)
                        .accessibilityLabel(String(localized: "Custom template"))
                        .accessibilityIdentifier("format.template.editor")
                    Text(String(localized: "Placeholders:") + " ")
                        .foregroundColor(palette.muted)
                        + Text(verbatim: "{{date}}, {{#section}}…{{/section}}, {{metrics}}")
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundColor(palette.sec)
                }
                .glassFont(.rowSubtitle)
            } else {
                GlassPanel {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(String(localized: "This automation uses the \(config.style.displayName) template. Switch to Custom to write your own."))
                            .glassFont(.body)
                            .foregroundStyle(palette.text)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(String(localized: "Write a custom template")) {
                            configurationProtection.performConfigurationChange { config.style = .custom }
                        }
                        .buttonStyle(GlassSecondaryButtonStyle())
                        .accessibilityIdentifier("glass.formatCustom.useCustomTemplate")
                    }
                    .padding(GlassMetrics.panelPadding)
                }
                // A sample note in the chosen style. Custom text is rendered by the export
                // core, so it gets no preview here.
                VStack(alignment: .leading, spacing: 8) {
                    GlassSectionLabel(title: String(localized: "Preview"))
                    GlassPanel {
                        Text(verbatim: config.samplePreviewMarkdown)
                            .glassFont(.monoBody)
                            .foregroundStyle(palette.sec)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                            .padding(GlassMetrics.panelPadding)
                    }
                }
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button { editorFocused = false } label: {
                    Image(systemName: "keyboard.chevron.compact.down")
                }
                .accessibilityLabel(String(localized: "Dismiss keyboard"))
            }
        }
    }
}
#endif
