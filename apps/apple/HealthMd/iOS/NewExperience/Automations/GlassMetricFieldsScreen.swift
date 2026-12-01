#if os(iOS)
import SwiftUI

/// One metric's fields, chosen where the metric is (#546). A metric with several fields
/// (Workouts' count, minutes, calories, heart rate…) is trimmed here, not in Format → Custom,
/// which only renames them. The switches are the same Format → Custom field switches as
/// before, so saved automations export exactly what they did.
struct GlassMetricFieldsScreen: View {
    let coordinator: ExportProfileCoordinator
    let profile: ExportProfile
    let metricID: String

    @Environment(\.glassPalette) private var palette
    @ObservedObject private var profileStore: ExportProfileStore
    /// The switches as shown; saved shortly after each change.
    @State private var enabled: [String: Bool]

    init(coordinator: ExportProfileCoordinator, profile: ExportProfile, metricID: String) {
        self.coordinator = coordinator
        self.profile = profile
        self.metricID = metricID
        _profileStore = ObservedObject(wrappedValue: coordinator.profileStore)
        let settings = (coordinator.profileStore.profile(id: profile.id) ?? profile).settings
        _enabled = State(initialValue: Dictionary(
            uniqueKeysWithValues: HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: metricID)
                .map { ($0, settings.isFrontmatterFieldEnabled($0)) }
        ))
    }

    private var keys: [String] { HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: metricID) }

    private var settings: ExportSettingsSnapshot {
        (profileStore.profile(id: profile.id) ?? profile).settings
    }

    static func title(for metricID: String) -> String {
        let name = HealthMetrics.all.first { $0.id == metricID }?.localizedDisplayName ?? metricID
        return String(localized: "\(name) fields")
    }

    var body: some View {
        GlassSettingsPage(title: Self.title(for: metricID)) {
            let onCount = keys.filter { enabled[$0] ?? true }.count
            GlassSectionLabel(title: String(localized: "Fields · \(onCount) of \(keys.count)"))
            GlassPanel {
                ForEach(keys, id: \.self) { key in fieldRow(key) }
            }
            GlassPanel {
                bulkAction(String(localized: "All fields"), systemImage: "checkmark.circle",
                           identifier: "glass.metricFields.all") { setAll(true) }
                bulkAction(String(localized: "No fields"), systemImage: "circle",
                           identifier: "glass.metricFields.none") { setAll(false) }
            }
            Text("Fields switched off aren't written as properties. Rename fields in Format → Custom.")
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .padding(.horizontal, 20)
                .accessibilityIdentifier("glass.metricFields.note")
        }
        .glassAutosave(
            enabled,
            revert: { enabled = $0 },
            save: { value in
                coordinator.saveSettings(for: profile) { settings in
                    for (key, isOn) in value { settings.setFrontmatterField(key, enabled: isOn) }
                }
            }
        )
        .accessibilityIdentifier("glass.metricFields")
    }

    private func fieldRow(_ key: String) -> some View {
        let output = settings.frontmatterOutputKey(key)
        return Toggle(isOn: Binding(
            get: { enabled[key] ?? true },
            set: { enabled[key] = $0 }
        )) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: output)
                    .font(.system(size: 15, design: .monospaced))
                    .foregroundStyle(palette.text)
                if output != key {
                    Text(verbatim: key).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                }
            }
        }
        .toggleStyle(GlassToggleStyle())
        .accessibilityLabel(Text(verbatim: output))
        .accessibilityIdentifier("glass.metricFields.field.\(key)")
        .padding(.horizontal, GlassMetrics.panelPadding)
        .frame(minHeight: GlassMetrics.rowMinHeight)
    }

    private func bulkAction(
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

    private func setAll(_ isOn: Bool) {
        for key in keys { enabled[key] = isOn }
    }
}
#endif
