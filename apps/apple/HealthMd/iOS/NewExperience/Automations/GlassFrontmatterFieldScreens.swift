#if os(iOS)
import SwiftUI

/// Pushed pages of FormatCustomG's Frontmatter section. They edit the format page's private
/// copy of the configuration, so nothing is written until that page saves.
private struct GlassFieldPage<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content
    @Environment(\.glassPalette) private var palette

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) { content }
                .padding(GlassMetrics.screenMargin)
        }
        .scrollDismissesKeyboard(.interactively)
        .tint(palette.accent)
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// One group of health metric fields: search at the top, a toggle per field, and tap a
/// field's key to rename it.
struct GlassFrontmatterGroupScreen: View {
    @ObservedObject var config: FrontmatterConfiguration
    let group: FrontmatterFieldGroup
    /// The profile's metrics. When set, only their fields are listed and checked for key
    /// conflicts (#465): a field the profile doesn't export is never written, so it can't
    /// clash. nil lists and checks every field.
    var exportedMetricIDs: Set<String>? = nil

    @Environment(\.glassPalette) private var palette
    @State private var query = ""
    @State private var renameKey: String?
    @State private var renameText = ""

    private var fields: [CustomFrontmatterField] {
        config.fields.filter { field in
            FrontmatterFieldGroup.group(for: field.originalKey) == group
                && exportedMetricIDs.map {
                    HealthMetricExportMapping.profileExportsFrontmatterField(field.originalKey, enabledMetricIDs: $0)
                } ?? true
        }
    }

    private var visibleFields: [CustomFrontmatterField] {
        let normalizedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedQuery.isEmpty else { return fields }
        return fields.filter {
            $0.originalKey.localizedCaseInsensitiveContains(normalizedQuery)
                || $0.customKey.localizedCaseInsensitiveContains(normalizedQuery)
        }
    }

    var body: some View {
        GlassFieldPage(title: group.title) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.muted).accessibilityHidden(true)
                TextField(String(localized: "Search Fields"), text: $query)
                    .textFieldStyle(.plain)
                    .glassFont(.body)
                    .foregroundStyle(palette.text)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .frame(minHeight: GlassMetrics.touchTarget)
            .glassSurface(cornerRadius: GlassMetrics.touchTarget / 2)

            if !config.conflictingOutputKeys(exportedMetricIDs: exportedMetricIDs).isEmpty {
                Text("Choose a unique, non-reserved field name.")
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(Color.errorText)
                    .accessibilityIdentifier("frontmatter.keyConflict")
            }
            GlassPanel {
                ForEach(visibleFields) { field in
                    fieldRow(field)
                }
            }
            Text("Tap a field to rename its key.")
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .padding(.horizontal, 20)
            if fields.contains(where: { HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: $0.originalKey) }) {
                Text("Fields without a switch belong to a metric with several fields. Choose which of them are exported in Metrics.")
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.muted)
                    .padding(.horizontal, 20)
                    .accessibilityIdentifier("glass.formatCustom.group.chosenInMetrics")
            }
        }
        .alert(
            String(localized: "Rename Field"),
            isPresented: Binding(get: { renameKey != nil }, set: { if !$0 { renameKey = nil } })
        ) {
            TextField(renameKey ?? "", text: $renameText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(String(localized: "Save Name")) { applyRename(renameText) }
                .disabled(renameKey.map { config.hasConflictingName(renameText, for: $0, exportedMetricIDs: exportedMetricIDs) } ?? false)
            Button(String(localized: "Reset Name")) { applyRename(nil) }
        } message: {
            if let renameKey {
                if config.hasConflictingName(renameText, for: renameKey, exportedMetricIDs: exportedMetricIDs) {
                    Text("Choose a unique, non-reserved field name.")
                } else {
                    Text("Enter a custom name for \(renameKey).")
                }
            }
        }
    }

    private func fieldRow(_ field: CustomFrontmatterField) -> some View {
        HStack(spacing: 12) {
            Button {
                renameText = field.customKey
                renameKey = field.originalKey
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: field.outputKey)
                        .font(.system(size: 15, design: .monospaced))
                        .foregroundStyle(palette.text)
                    if field.outputKey != field.originalKey {
                        Text(verbatim: field.originalKey).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                    }
                    if field.isEnabled && config.hasConflictingName(field.customKey, for: field.originalKey, exportedMetricIDs: exportedMetricIDs) {
                        Text("Choose a unique, non-reserved field name.")
                            .glassFont(.rowSubtitle).foregroundStyle(Color.errorText)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: field.outputKey))
            .accessibilityHint(Text("Rename \(field.originalKey)"))

            if HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: field.originalKey) {
                // #546: a metric with several fields has them switched on and off in Metrics only.
                if !field.isEnabled {
                    Text("Off")
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.muted)
                        .accessibilityIdentifier("glass.formatCustom.field.\(field.originalKey).off")
                }
            } else {
                Toggle(isOn: binding(field)) { EmptyView() }
                    .toggleStyle(GlassToggleStyle(labelsHidden: true))
                    .accessibilityLabel(Text(verbatim: field.outputKey))
            }
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .frame(minHeight: GlassMetrics.rowMinHeight)
    }

    private func binding(_ field: CustomFrontmatterField) -> Binding<Bool> {
        Binding(
            get: { config.fields.first { $0.originalKey == field.originalKey }?.isEnabled ?? false },
            set: { isOn in
                guard let index = config.fields.firstIndex(where: { $0.originalKey == field.originalKey }) else { return }
                config.fields[index].isEnabled = isOn
            }
        )
    }

    private func applyRename(_ newKey: String?) {
        guard let key = renameKey, let index = config.fields.firstIndex(where: { $0.originalKey == key }) else { return }
        let trimmed = newKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        config.fields[index].customKey = trimmed.isEmpty ? key : trimmed
    }
}

/// Core metadata: key style plus the date and type fields.
struct GlassFrontmatterCoreScreen: View {
    @ObservedObject var config: FrontmatterConfiguration

    var body: some View {
        GlassFieldPage(title: String(localized: "Core metadata")) {
            GlassPanel {
                GlassMenuRow(
                    title: String(localized: "Key Style"),
                    selection: Binding(get: { config.keyStyle }, set: { config.applyKeyStyle($0) }),
                    options: FrontmatterKeyStyle.allCases,
                    label: \.displayName
                )
            }
            GlassPanel {
                GlassToggleRow(title: String(localized: "Include Date Field"), isOn: $config.includeDate)
                if config.includeDate {
                    GlassTemplateField(title: String(localized: "Date Field Name"), text: $config.customDateKey)
                }
            }
            GlassPanel {
                GlassToggleRow(title: String(localized: "Include Type Field"), isOn: $config.includeType)
                if config.includeType {
                    GlassTemplateField(title: String(localized: "Type Field Name"), text: $config.customTypeKey)
                    GlassTemplateField(title: String(localized: "Type Field Value"), text: $config.customTypeValue)
                }
            }
        }
    }
}

/// Custom (fixed value) or placeholder (empty) fields, with delete and add.
struct GlassUserFieldsScreen: View {
    enum Kind { case custom, placeholder }

    @ObservedObject var config: FrontmatterConfiguration
    let kind: Kind

    @Environment(\.glassPalette) private var palette
    @State private var showAdd = false

    var body: some View {
        GlassFieldPage(title: kind == .custom ? String(localized: "Custom fields") : String(localized: "Placeholder fields")) {
            Text(kind == .custom
                 ? String(localized: "Same value in every export, e.g. type: health")
                 : String(localized: "Left empty to fill in later, e.g. mood"))
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .padding(.horizontal, 20)
            GlassPanel {
                ForEach(keys, id: \.self) { key in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: key).font(.system(size: 15, design: .monospaced)).foregroundStyle(palette.text)
                            Text(verbatim: value(for: key)).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                        }
                        Spacer(minLength: 8)
                        Button(role: .destructive) { delete(key) } label: {
                            Image(systemName: "trash")
                                .foregroundStyle(palette.coral)
                                .frame(minWidth: GlassMetrics.touchTarget, minHeight: GlassMetrics.touchTarget)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(kind == .custom
                            ? String(localized: "Delete custom field \(key)")
                            : String(localized: "Delete placeholder field \(key)"))
                    }
                    .padding(.horizontal, GlassMetrics.panelPadding)
                    .frame(minHeight: GlassMetrics.rowWithSubtitleMinHeight)
                }
                GlassAddFieldButton { showAdd = true }
            }
        }
        .glassAddFieldAlerts(config: config, kind: showAdd ? kind : nil, onDismiss: { showAdd = false })
    }

    private var keys: [String] {
        kind == .custom ? config.customFields.keys.sorted() : config.placeholderFields.sorted()
    }

    private func value(for key: String) -> String {
        kind == .custom
            ? FrontmatterFieldPresentation.customValue(config.customFields[key] ?? "")
            : String(localized: "Empty on export")
    }

    private func delete(_ key: String) {
        if kind == .custom {
            config.customFields.removeValue(forKey: key)
        } else {
            config.placeholderFields.removeAll { $0 == key }
        }
    }
}

/// "+ Add field" row from FormatCustomG.
struct GlassAddFieldButton: View {
    let action: () -> Void
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Button(action: action) {
            Label(String(localized: "Add field"), systemImage: "plus")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(palette.accent)
                .frame(maxWidth: .infinity, minHeight: GlassMetrics.rowMinHeight, alignment: .leading)
                .padding(.horizontal, GlassMetrics.panelPadding)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The existing editor's add-field dialogs, as glass alerts.
private struct GlassAddFieldAlerts: ViewModifier {
    @ObservedObject var config: FrontmatterConfiguration
    let kind: GlassUserFieldsScreen.Kind?
    let onDismiss: () -> Void

    @State private var key = ""
    @State private var value = ""

    func body(content: Content) -> some View {
        content
            .alert(String(localized: "Add Custom Field"), isPresented: presented(.custom)) {
                TextField(String(localized: "Field name (e.g., tags)"), text: $key)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                TextField(String(localized: "Value (e.g., health, daily)"), text: $value)
                Button(String(localized: "Cancel"), role: .cancel) { clear() }
                Button(String(localized: "Add Field")) {
                    let name = trimmedKey
                    if !name.isEmpty { config.customFields[name] = value }
                    clear()
                }
                .disabled(trimmedKey.isEmpty)
            } message: {
                Text("Add a custom field that will be included in every export.")
            }
            .alert(String(localized: "Add Placeholder Field"), isPresented: presented(.placeholder)) {
                TextField(String(localized: "Field name (e.g., omron_systolic)"), text: $key)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button(String(localized: "Cancel"), role: .cancel) { clear() }
                Button(String(localized: "Add Placeholder")) {
                    let name = trimmedKey
                    if !name.isEmpty && !config.placeholderFields.contains(name) {
                        config.placeholderFields.append(name)
                    }
                    clear()
                }
                .disabled(trimmedKey.isEmpty)
            } message: {
                Text("Add a field that will export with an empty value for manual entry.")
            }
    }

    private var trimmedKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func presented(_ target: GlassUserFieldsScreen.Kind) -> Binding<Bool> {
        Binding(get: { kind == target }, set: { if !$0 { onDismiss() } })
    }

    private func clear() {
        key = ""
        value = ""
        onDismiss()
    }
}

extension View {
    func glassAddFieldAlerts(
        config: FrontmatterConfiguration,
        kind: GlassUserFieldsScreen.Kind?,
        onDismiss: @escaping () -> Void
    ) -> some View {
        modifier(GlassAddFieldAlerts(config: config, kind: kind, onDismiss: onDismiss))
    }
}
/// Opens the failing automation's editor, not whichever automation is active later.
struct GlassFrontmatterConflictReviewSheet: View {
    let coordinator: ExportProfileCoordinator
    let profile: ExportProfile
    let destination: FrontmatterConflictDestination
    @StateObject private var customization: FormatCustomization

    init(coordinator: ExportProfileCoordinator, profile: ExportProfile, destination: FrontmatterConflictDestination) {
        self.coordinator = coordinator
        self.profile = profile
        self.destination = destination
        let customization = FormatCustomization()
        profile.settings.formatCustomization.apply(to: customization)
        customization.frontmatterConfig.migrateMissingDefaultFields()
        _customization = StateObject(wrappedValue: customization)
    }

    var body: some View {
        GlassPageSheet {
            Group {
                switch destination {
                // Export reports only conflicts between fields the profile writes, so those fields are listed.
                case .metrics(let group): GlassFrontmatterGroupScreen(config: customization.frontmatterConfig, group: group,
                    exportedMetricIDs: profile.settings.metricSelection.enabledMetricIDs)
                case .core: GlassFrontmatterCoreScreen(config: customization.frontmatterConfig)
                case .custom: GlassUserFieldsScreen(config: customization.frontmatterConfig, kind: .custom)
                case .placeholders: GlassUserFieldsScreen(config: customization.frontmatterConfig, kind: .placeholder)
                }
            }
            .glassAutosave(FormatCustomizationSnapshot.from(customization),
                revert: { $0.apply(to: customization) },
                save: { value in coordinator.saveSettings(for: profile) { $0.formatCustomization = value } })
        }
        .glassTheme()
    }
}
#endif
