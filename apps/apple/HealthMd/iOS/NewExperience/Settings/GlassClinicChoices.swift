#if os(iOS)
import Combine
import SwiftUI

/// Asks Apple Health for the types the patient chose. Medications, vision prescriptions and lab
/// results have Apple's own prompts, shown only when the patient chose them.
@MainActor
enum ClinicHealthAccess {
    static func request(_ types: Set<String>) async {
        guard !TestMode.isUITesting, !types.isEmpty else { return }
        let health = HealthKitManager.shared
        let separate = types.filter { ClinicDataCatalog.metric($0)?.category.requiresSeparateAuthorization == true }
        // Lab results go into the same request: Apple shows its Health Records sheet after the ordinary one.
        // Asked for separately, that sheet opens while the first is closing, is dropped, and never answers.
        var together = types.subtracting(separate)
        if separate.contains(LabResults.metricID), health.canRequestLabResults { together.insert(LabResults.metricID) }
        if !together.isEmpty { _ = try? await health.requestAuthorization(forMetricIDs: together) }
        let categories = Set(separate.compactMap { ClinicDataCatalog.metric($0)?.category })
        if categories.contains(.medications), health.isMedicationAuthorizationSupported,
           !health.isMedicationAuthorizationRequested {
            try? await health.requestMedicationAuthorization()
        }
        if categories.contains(.vision), health.isVisionAuthorizationSupported, !health.isVisionAuthorizationRequested {
            try? await health.requestVisionPrescriptionAuthorization()
        }
    }
}

/// Every type this iPhone can send, by group. Requested types say "Asked for"; private groups are
/// apart and never turned on in bulk.
struct ClinicTypePicker: View {
    @Binding var types: Set<String>
    let requested: Set<String>
    @Environment(\.glassPalette) private var palette
    @State private var expanded: Set<HealthMetricCategory> = []
    @State private var query = ""

    private var search: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var ordinary: [HealthMetricCategory] {
        ClinicDataCatalog.categories.filter { !ClinicDataCatalog.privateCategories.contains($0) }
    }

    var body: some View {
        Text("\(types.count) types on")
            .glassFont(.body).foregroundStyle(palette.sec)
            .accessibilityIdentifier("clinic.types.count")
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.muted).accessibilityHidden(true)
            TextField(String(localized: "Search, e.g. Sleep or Steps"), text: $query)
                .textFieldStyle(.plain).glassFont(.body).foregroundStyle(palette.text)
                .autocorrectionDisabled()
                .accessibilityLabel(String(localized: "Search metrics"))
                .accessibilityIdentifier("clinic.types.search")
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .frame(minHeight: GlassMetrics.touchTarget)
        .glassSurface(cornerRadius: GlassMetrics.touchTarget / 2)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                GlassChip(title: String(localized: "Only what was asked")) {
                    // Private types stay as they are: a shortcut never turns one on.
                    types = requested.filter { !ClinicDataCatalog.isPrivate($0) || types.contains($0) }
                }
                .accessibilityIdentifier("clinic.types.onlyAsked")
                GlassChip(title: String(localized: "Everything except private")) {
                    types.formUnion(ClinicDataCatalog.availableIDs.filter { !ClinicDataCatalog.isPrivate($0) })
                }
                .accessibilityIdentifier("clinic.types.everything")
                GlassChip(title: String(localized: "Select none")) { types = [] }
                    .accessibilityIdentifier("clinic.types.none")
            }
        }
        .contentMargins(.horizontal, GlassMetrics.screenMargin, for: .scrollContent)
        .padding(.horizontal, -GlassMetrics.screenMargin)
        if search.isEmpty {
            GlassPanel { ForEach(ordinary, id: \.self) { group($0) } }
            VStack(alignment: .leading, spacing: 8) {
                GlassSectionLabel(title: String(localized: "More private"))
                GlassPanel {
                    ForEach(ClinicDataCatalog.categories.filter(ClinicDataCatalog.privateCategories.contains), id: \.self) {
                        group($0)
                    }
                }
            }
        } else {
            let found = ClinicDataCatalog.availableMetrics.filter {
                ClinicDataCatalog.name($0.id).localizedCaseInsensitiveContains(search)
            }
            if found.isEmpty {
                ClinicFootnote(text: String(localized: "No type matches that search."))
            } else {
                GlassPanel { ForEach(found, id: \.id) { toggle($0) } }
            }
        }
    }

    @ViewBuilder private func group(_ category: HealthMetricCategory) -> some View {
        let metrics = ClinicDataCatalog.availableMetrics.filter { $0.category == category }
        let on = metrics.count { types.contains($0.id) }
        let isExpanded = expanded.contains(category)
        HStack(spacing: 0) {
            Button {
                let ids = metrics.map(\.id)
                if on == metrics.count { types.subtract(ids) } else { types.formUnion(ids) }
            } label: {
                Image(systemName: on == metrics.count ? "checkmark.square.fill" : on > 0 ? "minus.square.fill" : "square")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(on > 0 ? palette.text : palette.muted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, GlassMetrics.panelPadding - 10)
            .accessibilityLabel(ClinicDataCatalog.groupName(category))
            .accessibilityValue(String(localized: "\(on) of \(metrics.count)"))
            .accessibilityIdentifier("clinic.types.groupToggle.\(category.rawValue)")
            Button {
                if isExpanded { expanded.remove(category) } else { expanded.insert(category) }
            } label: {
                GlassRow(title: ClinicDataCatalog.groupName(category)) {
                    Text(verbatim: String(localized: "\(on) of \(metrics.count)"))
                        .glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .glassScaledFont(13, weight: .semibold, relativeTo: .footnote)
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isExpanded ? .isSelected : [])
            .accessibilityIdentifier("clinic.types.group.\(category.rawValue)")
        }
        if isExpanded { ForEach(metrics, id: \.id) { toggle($0) } }
    }

    private func toggle(_ metric: HealthMetricDefinition) -> some View {
        ClinicTypeToggle(id: metric.id, note: requested.contains(metric.id) ? String(localized: "Asked for") : nil,
                         types: $types)
    }
}

/// One type's switch.
struct ClinicTypeToggle: View {
    let id: String
    var note: String?
    @Binding var types: Set<String>

    var body: some View {
        GlassToggleRow(title: ClinicDataCatalog.name(id), subtitle: note,
            isOn: Binding(get: { types.contains(id) },
                          set: { if $0 { types.insert(id) } else { types.remove(id) } }))
            .accessibilityIdentifier("clinic.type.\(id)")
    }
}

/// The daily time and where the data goes, under the picker.
struct ClinicDeliveryPanel: View {
    @Binding var sendAt: String
    let host: String?
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            GlassSectionLabel(title: String(localized: "Delivery"))
            GlassPanel {
                DatePicker(selection: Binding(get: {
                    Calendar.current.date(bySettingHour: Int(sendAt.prefix(2)) ?? 7, minute: Int(sendAt.suffix(2)) ?? 0,
                                          second: 0, of: Date()) ?? Date()
                }, set: {
                    let parts = Calendar.current.dateComponents([.hour, .minute], from: $0)
                    sendAt = ClinicDataChoice.time(hour: parts.hour ?? 7, minute: parts.minute ?? 0)
                }), displayedComponents: .hourAndMinute) {
                    Text("When").glassFont(.body).foregroundStyle(palette.text)
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .frame(minHeight: GlassMetrics.rowMinHeight)
                .accessibilityIdentifier("clinic.choices.time")
                if let host {
                    Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, GlassMetrics.panelPadding)
                    GlassRow(title: String(localized: "Sent to")) {
                        Text(host).glassFont(.body).foregroundStyle(palette.muted)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("clinic.choices.host")
                }
            }
        }
    }
}

/// Change what is sent, any time. Every switch applies at once, from the next send.
struct GlassClinicChoicesScreen: View {
    let clinicName: String

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var failed = false

    private var choice: ClinicDataChoice? { manager.status.choice }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                if manager.status.policy == nil {
                    GlassBanner(title: String(localized: "\(clinicName) must update its setup. Daily sending is paused."),
                                systemImage: "exclamationmark.triangle", tone: .warning)
                } else {
                    ClinicHeader(eyebrow: clinicName, title: String(localized: "Choose what to send"),
                        subtitle: String(localized: "Changes apply from the next send. \(clinicName) sees which types you send and which you turned off."),
                        id: "clinic.choices")
                    if choice?.types.isEmpty != false {
                        GlassBanner(title: String(localized: "Nothing is on, so nothing is sent to \(clinicName)."),
                                    systemImage: "pause.circle", tone: .warning)
                            .accessibilityIdentifier("clinic.choices.nothing")
                    }
                    if failed {
                        GlassBanner(title: String(localized: "Could not save your sharing choice. Please try again."),
                                    systemImage: "exclamationmark.triangle", tone: .warning)
                    }
                    ClinicTypePicker(types: Binding(get: { choice?.typeSet ?? [] }, set: { save(types: $0) }),
                                     requested: Set(manager.status.request?.types ?? []))
                    ClinicDeliveryPanel(sendAt: Binding(get: { choice?.sendAt ?? manager.status.request?.sendAt ?? "07:00" },
                                                        set: { save(sendAt: $0) }),
                                        host: manager.status.endpointHost)
                }
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 12)
            .padding(.bottom, GlassMetrics.scrollBottomInset)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(clinicName)
        .navigationBarTitleDisplayMode(.inline)
        .glassTheme()
        // Types turned on here are asked for once, when the page closes.
        .onDisappear {
            let types = choice?.typeSet ?? []
            Task { await ClinicHealthAccess.request(types) }
        }
    }

    private func save(types: Set<String>? = nil, sendAt: String? = nil) {
        configurationProtection.performConfigurationChange {
            do {
                try manager.choose(types: types ?? choice?.typeSet ?? [],
                                   sendAt: sendAt ?? choice?.sendAt ?? manager.status.request?.sendAt ?? "07:00")
                failed = false
            } catch { failed = true }
        }
    }
}

/// The clinic asks for more, or for another time. Nothing changes until the patient decides.
struct GlassClinicRequestScreen: View {
    let clinicName: String
    let pending: ClinicPendingRequest

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @Environment(\.glassPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var accepted: Set<String>
    @State private var acceptsTime = true
    @State private var failed = false

    init(clinicName: String, pending: ClinicPendingRequest) {
        self.clinicName = clinicName
        self.pending = pending
        _accepted = State(initialValue: Set(pending.newTypes.filter { !ClinicDataCatalog.isPrivate($0) }))
    }

    var body: some View {
        let sending = manager.status.choice?.typeSet ?? []
        let ordinary = pending.newTypes.filter { !ClinicDataCatalog.isPrivate($0) }
        let personal = pending.newTypes.filter(ClinicDataCatalog.isPrivate)
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                ClinicHeader(eyebrow: clinicName,
                    title: pending.newTypes.isEmpty ? String(localized: "\(clinicName) asks for another time")
                        : String(localized: "\(clinicName) asks for \(pending.newTypes.count) more types"),
                    subtitle: String(localized: "Nothing changes until you approve. Turn off any you don’t want to send."),
                    id: "clinic.request")
                if failed {
                    GlassBanner(title: String(localized: "Could not save your sharing choice. Please try again."),
                                systemImage: "exclamationmark.triangle", tone: .warning)
                }
                if !ordinary.isEmpty {
                    GlassPanel { ForEach(ordinary, id: \.self) { type($0) } }
                }
                if !personal.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        GlassSectionLabel(title: String(localized: "More private"))
                        GlassPanel { ForEach(personal, id: \.self) { type($0) } }
                        ClinicFootnote(text: String(localized: "These stay off unless you turn them on."))
                    }
                }
                if let time = pending.newTime {
                    GlassPanel {
                        GlassToggleRow(title: String(localized: "Send at \(ClinicCopy.time(time))"),
                            subtitle: manager.status.choice.map { String(localized: "Now at \(ClinicCopy.time($0.sendAt))") },
                            isOn: $acceptsTime)
                            .accessibilityIdentifier("clinic.request.time")
                    }
                }
                ClinicFootnote(text: String(localized: "You already send \(sending.count) types. \(clinicName) sees which types you send and which you turned off. You can change this at any time."))
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 12)
            .padding(.bottom, 32)
        }
        .background(palette.bg.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                Button(accepted.isEmpty && !(acceptsTime && pending.newTime != nil)
                       ? String(localized: "Keep what I send now") : String(localized: "Approve")) { decide() }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.request.approve")
                Button(String(localized: "Decide later")) { dismiss() }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .accessibilityIdentifier("clinic.request.later")
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.vertical, 12)
        }
        .glassTheme()
    }

    private func type(_ id: String) -> some View {
        ClinicTypeToggle(id: id, note: ClinicDataCatalog.metric(id).map { ClinicDataCatalog.groupName($0.category) }, types: $accepted)
    }

    private func decide() {
        configurationProtection.performConfigurationChange {
            let current = manager.status.choice
            let time = acceptsTime ? pending.newTime : nil
            do {
                try manager.choose(types: (current?.typeSet ?? []).union(accepted),
                    sendAt: time ?? current?.sendAt ?? pending.request.sendAt, answering: pending.request)
            } catch { failed = true; return }
            let added = accepted
            Task { @MainActor in
                await ClinicHealthAccess.request(added)
                dismiss()
            }
        }
    }
}

// MARK: - Focused mode

/// Someone who set up Health.md from a clinic link sees only the clinic: same app, no exports to
/// other places. People who already used Health.md, or have their own access, never get it.
@MainActor
final class ClinicFocusedMode: ObservableObject {
    static let key = "clinicFocusedMode.v1"
    static let shared = ClinicFocusedMode()
    @Published private(set) var isOn: Bool
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        isOn = defaults.bool(forKey: Self.key)
    }

    /// After joining. Turns on only for someone who has not set Health.md up or bought it.
    func joined(hasCompletedOnboarding: Bool, hasOwnAccess: Bool) {
        guard !hasCompletedOnboarding, !hasOwnAccess else { return }
        set(true)
    }

    /// "Use Health.md for myself": the full app, starting with its normal setup. The clinic stays.
    func leave() { set(false) }

    private func set(_ value: Bool) {
        defaults.set(value, forKey: Self.key)
        isOn = value
    }
}

struct GlassClinicFocusedRoot: View {
    let coordinator: ExportProfileCoordinator?

    var body: some View {
        NavigationStack { GlassClinicAccessScreen(coordinator: coordinator, focused: true) }
            .glassTheme()
            .accessibilityIdentifier("clinic.focused")
    }
}
#endif
