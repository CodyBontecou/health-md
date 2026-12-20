#if os(iOS)
import SwiftUI

extension ExportProfileCoordinator {
    /// Replaces a profile's settings through the same path as the profile editor. Name,
    /// destination and bindings come from the stored profile, so an earlier page's save
    /// is never undone by a stale copy.
    func saveSettings(_ settings: ExportSettingsSnapshot, for profile: ExportProfile) {
        let current = profileStore.profile(id: profile.id) ?? profile
        _ = updateProfile(
            id: current.id,
            name: current.name,
            target: current.target,
            folderVaultID: current.folderVaultID,
            apiEndpointID: current.apiEndpointID,
            agentDataGatewayID: destinationStore.agentDataGatewayBinding(profileID: current.id),
            settings: settings
        )
    }

    /// Changes one part of the stored profile's settings and saves the result.
    func saveSettings(for profile: ExportProfile, _ change: (inout ExportSettingsSnapshot) -> Void) {
        var settings = (profileStore.profile(id: profile.id) ?? profile).settings
        change(&settings)
        saveSettings(settings, for: profile)
    }
}

extension ExportSettingsSnapshot {
    /// Yesterday's output paths, from the exporter's own formatter on a throwaway object.
    var glassPreviewPaths: [String] {
        guard let defaults = UserDefaults(suiteName: "com.healthmd.glass.output-preview") else { return [] }
        let settings = AdvancedExportSettings(snapshot: self, userDefaults: defaults)
        let date = Calendar.current.date(byAdding: .day, value: -1, to: Date()) ?? Date()
        return ExportProfileCardSummary.sortedFormats(exportFormats).map { format in
            let components = [
                healthSubfolder,
                settings.formatFolderPath(for: date, format: format),
                settings.filename(for: date, format: format)
            ]
            return components.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "/")
        }
    }
}

/// The settings pages of one automation, pushed from its detail or composer.
enum GlassProfilePageKind: String, Identifiable, Hashable {
    case metrics, formats, output, dailyNotes, entries, formatCustom
    var id: String { rawValue }
}

struct GlassProfilePage: View {
    let kind: GlassProfilePageKind
    let coordinator: ExportProfileCoordinator
    let profile: ExportProfile

    var body: some View {
        Group {
            switch kind {
            case .metrics: GlassMetricsScreen(coordinator: coordinator, profile: profile)
            case .formats: GlassFormatsScreen(coordinator: coordinator, profile: profile)
            case .output: GlassOutputScreen(coordinator: coordinator, profile: profile)
            case .dailyNotes: GlassDailyNoteScreen(coordinator: coordinator, profile: profile)
            case .entries: GlassEntriesScreen(coordinator: coordinator, profile: profile)
            case .formatCustom: GlassFormatCustomScreen(coordinator: coordinator, profile: profile)
            }
        }
        .glassTheme()
    }
}

/// A pushed settings page: inline title and the stack's Back. Pages save as they change
/// (`glassAutosave`), so there is no Cancel or Save.
struct GlassSettingsPage<Content: View>: View {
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

/// Hosts a pushed page where the caller can only present a sheet: its own stack, an
/// optional Done, and the lock's toast above the sheet.
struct GlassPageSheet<Content: View>: View {
    var showsDone = true
    @ViewBuilder let content: Content

    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager

    var body: some View {
        NavigationStack {
            content.toolbar {
                if showsDone {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(String(localized: "Done")) { dismiss() }
                            .accessibilityIdentifier("glass.page.done")
                    }
                }
            }
        }
        .overlay(alignment: .top) {
            ConfigurationProtectionToast(configurationProtection: configurationProtection)
        }
        .onChange(of: configurationProtection.settingsNavigationRequestID) { _, requestID in
            if requestID != nil { dismiss() }
        }
    }
}

extension View {
    /// Saves a page's edits as they happen: shortly after the last change, and at once
    /// when the page goes away. A change made while settings are locked is undone and the
    /// lock's toast explains why. An invalid value is never saved; leaving with one asks
    /// before discarding it, so Back never drops a change without saying so.
    func glassAutosave<Value: Equatable>(
        _ value: Value,
        isValid: Bool = true,
        invalidReason: String = "",
        revert: @escaping (Value) -> Void,
        save: @escaping (Value) -> Void
    ) -> some View {
        modifier(GlassAutosaveModifier(
            value: value,
            isValid: isValid,
            invalidReason: invalidReason,
            revert: revert,
            save: save
        ))
    }
}

private struct GlassAutosaveModifier<Value: Equatable>: ViewModifier {
    let value: Value
    let isValid: Bool
    let invalidReason: String
    let revert: (Value) -> Void
    let save: (Value) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    /// The value last written. Nil until the page first appears.
    @State private var saved: Value?
    @State private var pending: Task<Void, Never>?
    @State private var showDiscard = false

    private var holdsInvalidChange: Bool {
        guard let saved else { return false }
        return !isValid && value != saved
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                // Returning from a pushed sub-page may bring edits made there.
                if saved == nil { saved = value } else { changed(value) }
            }
            .onChange(of: value) { _, newValue in changed(newValue) }
            .onDisappear(perform: flush)
            .navigationBarBackButtonHidden(holdsInvalidChange)
            .toolbar {
                if holdsInvalidChange {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            showDiscard = true
                        } label: {
                            Image(systemName: "chevron.backward")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(palette.text)
                        }
                        .accessibilityLabel(String(localized: "Back"))
                        .accessibilityIdentifier("glass.page.back")
                        // On the back button, so the confirmation points at what was tapped.
                        .confirmationDialog(
                            String(localized: "Discard this change?"),
                            isPresented: $showDiscard,
                            titleVisibility: .visible
                        ) {
                            Button(String(localized: "Discard Change"), role: .destructive) {
                                if let saved { revert(saved) }
                                dismiss()
                            }
                            Button(String(localized: "Keep Editing"), role: .cancel) {}
                        } message: {
                            Text(invalidReason)
                        }
                    }
                }
            }
    }

    private func changed(_ newValue: Value) {
        pending?.cancel()
        pending = nil
        guard let saved, newValue != saved else { return }
        guard !configurationProtection.isEnabled else {
            configurationProtection.presentBlockedChangeToast()
            revert(saved)
            return
        }
        guard isValid else { return }
        pending = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            commit(newValue)
        }
    }

    private func commit(_ newValue: Value) {
        pending = nil
        guard configurationProtection.performConfigurationChange({ save(newValue) }) else {
            if let saved { revert(saved) }
            return
        }
        saved = newValue
    }

    private func flush() {
        guard let task = pending else { return }
        task.cancel()
        commit(value)
    }
}

struct GlassSectionLabel: View {
    let title: String
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Text(title).glassFont(.caption).foregroundStyle(palette.muted)
    }
}

struct GlassToggleRow: View {
    let title: String
    var subtitle: String?
    @Binding var isOn: Bool
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Toggle(isOn: $isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).glassFont(.body).foregroundStyle(palette.text)
                if let subtitle {
                    Text(subtitle).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                }
            }
        }
        .toggleStyle(GlassToggleStyle())
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 8)
    }
}

/// A labelled template field: an input with a visible field, and its insertable tokens as
/// chips that wrap onto new lines. Tokens insert a placeholder at the end of the text.
struct GlassTemplateField: View {
    let title: String
    @Binding var text: String
    var tokens: [String] = []
    /// Shown when the field is empty, for templates whose empty value has a meaning.
    var placeholder: String?
    /// The text field's accessibility identifier, for UI automation.
    var identifier: String?
    /// False when the page already names the field (a pushed edit page titled after it).
    var showsTitle = true
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showsTitle {
                Text(title).glassFont(.caption).foregroundStyle(palette.sec)
            }
            GlassTextInput(title: title, text: $text, placeholder: placeholder, identifier: identifier)
            if !tokens.isEmpty {
                // Chips keep a 44pt touch target around 34pt capsules, which already spaces the lines.
                GlassFlowLayout(spacing: 8, lineSpacing: 0) {
                    ForEach(tokens, id: \.self) { token in
                        GlassChip(title: token) { text += token }
                            .accessibilityLabel(Text("Insert \(token)"))
                    }
                }
            }
        }
        .padding(GlassMetrics.panelPadding)
    }
}

/// A single-line text input with a visible field: filled, bordered and rounded (DESIGN.md
/// `input`), so it reads as editable, and a placeholder distinct from a typed value.
struct GlassTextInput: View {
    let title: String
    @Binding var text: String
    var placeholder: String?
    var identifier: String?
    @FocusState private var isFocused: Bool
    @Environment(\.glassPalette) private var palette

    var body: some View {
        TextField(
            title,
            text: $text,
            prompt: Text(placeholder ?? title).foregroundColor(palette.muted)
        )
        .textFieldStyle(.plain)
        .glassFont(.monoBody)
        .foregroundStyle(palette.text)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .focused($isFocused)
        .glassInputChrome(isFocused: isFocused)
        .onTapGesture { isFocused = true }
        .accessibilityIdentifier(identifier ?? "")
    }
}

/// DESIGN.md's input: a filled, bordered box at least one touch target tall, with the
/// accent border while it has focus. Apply it to the TextField or SecureField itself.
private struct GlassInputChrome: ViewModifier {
    let isFocused: Bool
    @Environment(\.glassPalette) private var palette

    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .foregroundStyle(palette.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: GlassMetrics.touchTarget, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: GlassMetrics.inputRadius).fill(palette.surface))
            .overlay(
                RoundedRectangle(cornerRadius: GlassMetrics.inputRadius)
                    .strokeBorder(isFocused ? palette.accent : palette.line, lineWidth: isFocused ? 1.5 : 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: GlassMetrics.inputRadius))
    }
}

extension View {
    func glassInputChrome(isFocused: Bool) -> some View {
        modifier(GlassInputChrome(isFocused: isFocused))
    }
}

/// A labelled input row inside a panel: caption above, a bordered field below and optional
/// helper or error text underneath. Used by the destination screens (API, gateway, Mac, CLI).
struct GlassLabeledField<Field: View>: View {
    let label: String
    var helper: String?
    var helperIsError = false
    var showsDivider = false
    @ViewBuilder let field: Field

    @FocusState private var isFocused: Bool
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).glassFont(.caption).foregroundStyle(palette.muted)
                .accessibilityHidden(true)
            field
                .focused($isFocused)
                .glassInputChrome(isFocused: isFocused)
                .onTapGesture { isFocused = true }
            if let helper {
                Text(helper)
                    .glassScaledFont(12, relativeTo: .caption)
                    .foregroundStyle(helperIsError ? palette.coral : palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) {
            if showsDivider {
                Rectangle().fill(palette.line).frame(height: 1)
                    .padding(.horizontal, GlassMetrics.panelPadding)
            }
        }
    }
}

/// Mono "Writes to" path preview.
struct GlassPathPreview: View {
    let paths: [String]
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(String(localized: "Writes to")).glassFont(.caption).foregroundStyle(palette.muted)
            ForEach(paths, id: \.self) { path in
                styled(path).glassFont(.monoBody)
            }
        }
        .padding(GlassMetrics.panelPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    /// Folders in the secondary colour and the file's name in the accent, as on OutputG.
    private func styled(_ path: String) -> Text {
        let slash = path.lastIndex(of: "/")
        let folder = slash.map { String(path[...$0]) } ?? ""
        let file = slash.map { String(path[path.index(after: $0)...]) } ?? path
        let dot = file.lastIndex(of: ".")
        let stem = dot.map { String(file[..<$0]) } ?? file
        let ext = dot.map { String(file[$0...]) } ?? ""
        return Text(verbatim: folder).foregroundColor(palette.sec)
            + Text(verbatim: stem).foregroundColor(palette.accent)
            + Text(verbatim: ext).foregroundColor(palette.sec)
    }
}

/// A row that picks from a menu, for choices too long for a segmented control. The selected
/// value stays on one line beside the title; when the two do not fit side by side (long names,
/// large text), the value moves under the title and wraps there instead of breaking beside it.
struct GlassMenuRow<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let options: [Value]
    let label: (Value) -> String
    /// The menu's accessibility identifier, for UI automation.
    var identifier: String?
    var showsDivider = false
    @Environment(\.glassPalette) private var palette

    var body: some View {
        GlassLabeledValueRow(title: title, showsDivider: showsDivider) { lineLimit in
            Menu {
                Picker(title, selection: $selection) {
                    ForEach(options, id: \.self) { Text(label($0)).tag($0) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } label: {
                HStack(spacing: 6) {
                    Text(label(selection))
                        .lineLimit(lineLimit)
                        .multilineTextAlignment(.leading)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .glassFont(.body)
                .foregroundStyle(palette.accent)
                .frame(minHeight: GlassMetrics.touchTarget)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(Text(title))
            .accessibilityValue(Text(label(selection)))
            .accessibilityIdentifier(identifier ?? "")
        }
    }
}

/// A row that opens a pushed page for one value: title, the current value on one line and a
/// chevron, as on OutputG. Like `GlassMenuRow`, a value too long to sit beside the title
/// moves under it and wraps.
struct GlassValueLinkRow<Destination: View>: View {
    let title: String
    let value: String
    /// Template and path values use the mono face, as on OutputG.
    var monospaced = false
    /// True when `value` is a stand-in for an empty setting ("None", "Flat").
    var isPlaceholder = false
    var identifier: String?
    var showsDivider = false
    @ViewBuilder let destination: () -> Destination
    @Environment(\.glassPalette) private var palette

    var body: some View {
        NavigationLink(destination: destination) {
            GlassLabeledValueRow(title: title, showsDivider: showsDivider) { lineLimit in
                HStack(spacing: 8) {
                    Text(verbatim: value)
                        .glassFont(monospaced ? .monoBody : .body)
                        .foregroundStyle(isPlaceholder ? palette.muted : palette.sec)
                        .lineLimit(lineLimit)
                    if lineLimit == nil { Spacer(minLength: 0) }
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier ?? "")
    }
}

/// Title and value on one line when both fit, otherwise the value under the title. The value
/// builder gets the line limit to use: 1 beside the title, nil (wrap) under it.
struct GlassLabeledValueRow<Value: View>: View {
    let title: String
    var showsDivider = false
    @ViewBuilder let value: (_ lineLimit: Int?) -> Value
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(spacing: 0) {
            if showsDivider { GlassRowDivider() }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    titleText.fixedSize()
                    Spacer(minLength: 12)
                    value(1).fixedSize()
                }
                .frame(minHeight: GlassMetrics.rowMinHeight)
                VStack(alignment: .leading, spacing: 2) {
                    titleText.fixedSize(horizontal: false, vertical: true)
                    value(nil).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 8)
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .contentShape(Rectangle())
        }
    }

    private var titleText: some View {
        Text(title).glassFont(.body).foregroundStyle(palette.text)
    }
}

/// A hairline between rows of one panel, inset to the panel's content edge (OutputG).
struct GlassRowDivider: View {
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Rectangle().fill(palette.line).frame(height: 1)
            .padding(.horizontal, GlassMetrics.panelPadding)
    }
}
#endif
