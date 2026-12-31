#if os(iOS)
import Combine
import SwiftUI

/// Opens the join flow for an invitation code from a link or the typed field. Opening never
/// redeems: it only fills in the code and shows the preview.
@MainActor
final class ClinicJoinRouter: ObservableObject {
    static let shared = ClinicJoinRouter()

    struct Request: Identifiable, Equatable {
        let id = UUID()
        let code: String
    }

    @Published var request: Request?
    /// A clinic link opened while clinic access is off in this build (S12): a short notice, no flow.
    @Published var showsUnavailable = false
    private let isAvailable: @MainActor () -> Bool

    init(isAvailable: (@MainActor () -> Bool)? = nil) {
        self.isAvailable = isAvailable ?? {
            ClinicAccessFeature.isEnabled && ClinicSponsorshipManager.shared.status.configured
        }
    }

    /// Universal link (`NSUserActivityTypeBrowsingWeb`): `https://healthmd.app/c/#<code>`.
    func handle(userActivity: NSUserActivity) -> Bool {
        guard userActivity.activityType == NSUserActivityTypeBrowsingWeb,
              let url = userActivity.webpageURL else { return false }
        return handle(url: url)
    }

    /// Handles `healthmd://clinic/join?code=` and `https://healthmd.app/c/#<code>`. Returns true
    /// when the URL was a clinic invitation link (handled or ignored because clinic access is off).
    func handle(url: URL) -> Bool {
        guard let code = ClinicInvitationLink.code(from: url) else { return false }
        open(code: code)
        return true
    }

    func open(code: String) {
        guard ClinicInvitationLink.isValidCode(code) else { return }
        guard isAvailable() else {
            showsUnavailable = true
            return
        }
        request = Request(code: code)
    }
}

/// Join a clinic: opening → review (what the clinic asks for; the patient chooses) → agree → Health permission → joined,
/// plus link expired, link already used, offline and almost connected (pending enrollment).
struct GlassClinicJoinFlow: View {
    let code: String

    enum Phase: Equatable {
        case opening
        case review(ClinicJoinPreview)
        /// The clinic changed its policy after the patient saw it (S5): review the new one.
        case reviewAgain(ClinicJoinPreview)
        case connecting(ClinicJoinPreview)
        case permission(ClinicPolicy, ClinicDataChoice, clinicName: String)
        case joined(ClinicPolicy?, ClinicDataChoice?, clinicName: String)
        case requestUnavailable(String)
        case expired, used, offline, pending
        case alreadyConnected(String)
    }

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @AppStorage("hasCompletedOnboarding") private var hasCompletedOnboarding = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.glassPalette) private var palette
    @State private var phase: Phase = .opening
    @State private var busy = false
    /// What the patient chose on the review. Starts with what was asked for, private types off.
    @State private var types: Set<String> = []
    @State private var sendAt = "07:00"
    @State private var chosenFor: ClinicDataRequest?
    @State private var showsAccess = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) { content }
                    .padding(.horizontal, GlassMetrics.screenMargin)
                    .padding(.top, 12)
                    .padding(.bottom, 32)
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle(String(localized: "Join a clinic"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    switch phase {
                    case .review, .reviewAgain:
                        Button(String(localized: "Not now")) { dismiss() }
                            .accessibilityIdentifier("clinic.join.notNow")
                    default:
                        EmptyView()
                    }
                }
            }
            .safeAreaInset(edge: .bottom) { actions }
            .navigationDestination(isPresented: $showsAccess) { GlassClinicAccessScreen(coordinator: nil) }
            .onChange(of: showsAccess) { _, shown in
                // Back from Clinic access after disconnecting there: open this invitation now.
                guard !shown, case .alreadyConnected = phase, !manager.status.hasMembership else { return }
                phase = .opening
                Task { await load() }
            }
        }
        .glassTheme()
        .interactiveDismissDisabled(isWorking)
        .task { await load() }
        .accessibilityIdentifier("clinic.join")
    }

    private var isWorking: Bool {
        switch phase {
        case .opening, .connecting: return true
        default: return busy
        }
    }

    // MARK: - Content

    @ViewBuilder private var content: some View {
        switch phase {
        case .opening:
            spinner(title: String(localized: "Opening your invitation"),
                    status: String(localized: "Checking with your clinic…"), id: "clinic.join.opening")
        case .review(let preview):
            review(preview)
        case .reviewAgain(let preview):
            GlassBanner(title: String(localized: "\(preview.clinicName) changed what it receives. Review it again before you agree."),
                        systemImage: "arrow.triangle.2.circlepath", tone: .warning)
                .accessibilityIdentifier("clinic.join.policyChanged")
            review(preview)
        case .connecting(let preview):
            spinner(title: String(localized: "Connecting to \(preview.clinicName)"),
                    status: String(localized: "Saving your choice securely…"), id: "clinic.join.connecting")
        case .permission(_, let choice, _):
            permission(choice)
        case .joined(_, let choice, let name):
            joined(choice, name: name)
        case .requestUnavailable(let name):
            ClinicStateIcon(systemImage: "wifi.slash", tone: .warn)
            ClinicHeader(title: String(localized: "Can’t read what \(name) asks for right now"),
                subtitle: String(localized: "Check your connection and try again. Nothing was shared."),
                id: "clinic.join.requestUnavailable")
        case .expired:
            ClinicStateIcon(systemImage: "clock", tone: .warn)
            ClinicHeader(title: String(localized: "This invitation has expired"),
                subtitle: String(localized: "Ask your clinic for a new link. Nothing was shared."),
                id: "clinic.join.expired")
        case .used:
            ClinicStateIcon(systemImage: "lock", tone: .plain)
            ClinicHeader(title: String(localized: "This invitation was already used"),
                subtitle: String(localized: "It was accepted on another phone. If that wasn’t you, ask your clinic to cancel it and send a new one."),
                id: "clinic.join.used")
        case .offline:
            ClinicStateIcon(systemImage: "wifi.slash", tone: .warn)
            ClinicHeader(title: String(localized: "Can’t open this invitation right now"),
                subtitle: String(localized: "Check your connection and try again. Nothing was shared."),
                id: "clinic.join.offline")
        case .pending:
            ClinicStateIcon(systemImage: "wifi.slash", tone: .warn)
            ClinicHeader(title: String(localized: "Almost connected"),
                subtitle: String(localized: "Health.md couldn’t reach \(manager.status.clinicName ?? String(localized: "your clinic")) to finish. Your invitation is saved: you don’t need a new one."),
                id: "clinic.join.pending")
        case .alreadyConnected(let name):
            ClinicStateIcon(systemImage: "link", tone: .info)
            ClinicHeader(title: String(localized: "Leave \(name) first"),
                subtitle: String(localized: "Disconnect it in Clinic access before joining another clinic. Nothing was shared."),
                id: "clinic.join.alreadyConnected")
        }
    }

    private func spinner(title: String, status: String, id: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            ClinicHeader(title: title, id: id)
            VStack(spacing: 16) {
                ProgressView().controlSize(.large).tint(palette.accent)
                Text(status).glassFont(.body).foregroundStyle(palette.muted)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 56)
            .accessibilityElement(children: .combine)
        }
    }

    /// Types listed by name on the review; the rest are one tap away in the picker.
    private static let listed = 8

    @ViewBuilder private func review(_ preview: ClinicJoinPreview) -> some View {
        let name = preview.clinicName
        ClinicHeader(eyebrow: name, title: String(localized: "Send your health data to \(name) every day"),
                     id: "clinic.join.review")
        if preview.policy != nil, let request = preview.request {
            let asked = ClinicDataCatalog.available(request.types)
            let personal = asked.filter(ClinicDataCatalog.isPrivate)
            Text("You choose what to send. \(name) asked for these to start with.")
                .glassFont(.body).foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            GlassPanel {
                let on = ClinicDataCatalog.metrics.map(\.id).filter { types.contains($0) && !personal.contains($0) }
                ForEach(on.prefix(Self.listed), id: \.self) { id in
                    GlassRow(title: ClinicDataCatalog.metric(id)?.localizedDisplayName ?? id) {
                        Image(systemName: "checkmark").foregroundStyle(palette.ok).accessibilityHidden(true)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("clinic.join.type.\(id)")
                }
                NavigationLink {
                    ScrollView {
                        VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                            ClinicHeader(title: String(localized: "Choose what to send"),
                                subtitle: String(localized: "You can send more or less than \(name) asked for."),
                                id: "clinic.join.choose")
                            ClinicTypePicker(types: $types, requested: Set(request.types))
                            ClinicDeliveryPanel(sendAt: $sendAt, host: preview.endpointHost)
                        }
                        .padding(GlassMetrics.screenMargin)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .background(palette.bg.ignoresSafeArea())
                    .navigationBarTitleDisplayMode(.inline)
                    .glassTheme()
                } label: {
                    GlassRow(title: String(localized: "Choose what to send"),
                             subtitle: types.isEmpty ? String(localized: "Nothing is on") : ClinicCopy.types(types)) {
                        Image(systemName: "chevron.right")
                            .glassScaledFont(13, weight: .semibold, relativeTo: .footnote)
                            .foregroundStyle(palette.muted).accessibilityHidden(true)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("clinic.join.chooseTypes")
            }
            if asked.count < request.types.count {
                ClinicFootnote(text: String(localized: "\(request.types.count - asked.count) types it asked for aren’t available on this iPhone."))
                    .accessibilityIdentifier("clinic.join.unavailable")
            }
            if !personal.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    GlassSectionLabel(title: String(localized: "More private"))
                    GlassPanel {
                        ForEach(personal, id: \.self) {
                            ClinicTypeToggle(id: $0, note: String(localized: "Asked for"), types: $types)
                        }
                    }
                    ClinicFootnote(text: String(localized: "These stay off unless you turn them on."))
                }
            }
            ClinicKeyValueGroup(rows: [
                ClinicKeyValue(key: String(localized: "When"), value: ClinicCopy.cadence(sendAt)),
                ClinicKeyValue(key: String(localized: "Sent to"), value: preview.endpointHost ?? String(localized: "\(name)’s own server")),
                ClinicKeyValue(key: String(localized: "Cost to you"), value: ClinicCopy.paidBy(name)),
            ] + (preview.requestHost.map { [ClinicKeyValue(key: String(localized: "Your choices go to"), value: $0)] } ?? []),
               id: "clinic.join.review.row")
            ClinicFootnote(text: String(localized: "\(name) sees which types you send and which you turned off, and whether your phone is connected. Health.md never learns your name."))
            ClinicFootnote(text: String(localized: "By agreeing, you consent to \(name) receiving this health data. You can change it or stop any time in Clinic access. What was already sent stays with \(name)."))
                .accessibilityIdentifier("clinic.join.review.consent")
        } else {
            GlassBanner(title: String(localized: "\(name) hasn’t finished setting up what it receives."),
                        message: String(localized: "Ask your clinic to finish its setup, then open the link again."),
                        systemImage: "exclamationmark.triangle", tone: .warning)
                .accessibilityIdentifier("clinic.join.review.noPolicy")
        }
        // Last on the page, after the consent sentence, so nobody agrees without passing it.
        Button(String(localized: "Agree and send these")) { agree(preview) }
            .buttonStyle(GlassPrimaryButtonStyle())
            .disabled(preview.policy == nil || types.isEmpty)
            .accessibilityIdentifier("clinic.join.agree")
    }

    @ViewBuilder private func permission(_ choice: ClinicDataChoice) -> some View {
        ClinicHeader(title: String(localized: "Let Health.md read what you chose"),
            subtitle: String(localized: "Apple Health asks you next. Turn these on, and leave the rest off."),
            id: "clinic.join.permission")
        ClinicKeyValueGroup(rows: ClinicDataCatalog.categories.compactMap { category in
            let count = choice.types.count { ClinicDataCatalog.metric($0)?.category == category }
            return count == 0 ? nil : ClinicKeyValue(key: category.displayName, value: String(localized: "\(count) types"))
        }, id: "clinic.join.permission.row")
        ClinicFootnote(text: String(localized: "Health.md only reads these. It never writes to Apple Health."))
    }

    @ViewBuilder private func joined(_ choice: ClinicDataChoice?, name: String) -> some View {
        ClinicStateIcon(systemImage: "checkmark", tone: .good)
        if let choice {
            ClinicHeader(title: String(localized: "You’re connected to \(name)"),
                subtitle: String(localized: "First send: \(ClinicCopy.dayAndTime(ClinicCopy.nextSend(hour: choice.sendHour, minute: choice.sendMinute)))"),
                id: "clinic.join.joined")
            ClinicKeyValueGroup(rows: [
                ClinicKeyValue(key: String(localized: "Cost to you"), value: ClinicCopy.paidBy(name)),
                ClinicKeyValue(key: String(localized: "Sends"), value: ClinicCopy.cadence(choice.sendAt)),
            ])
        } else {
            ClinicHeader(title: String(localized: "You’re connected to \(name)"),
                subtitle: String(localized: "\(name) still has to finish its setup. Nothing is sent until it does."),
                id: "clinic.join.joined")
        }
    }

    // MARK: - Actions

    @ViewBuilder private var actions: some View {
        VStack(spacing: 10) {
            switch phase {
            case .permission(let policy, let choice, let name):
                Button(String(localized: "Continue to Apple Health")) { requestHealth(policy, choice, name: name) }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(busy)
                    .accessibilityIdentifier("clinic.join.continueHealth")
            case .pending:
                Button(String(localized: "Try again")) { retry() }
                    .buttonStyle(GlassPrimaryButtonStyle()).disabled(busy)
                    .accessibilityIdentifier("clinic.join.retry")
                doneButton(secondary: true)
            case .offline, .requestUnavailable:
                Button(String(localized: "Try again")) { phase = .opening; Task { await load() } }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.join.retry")
                doneButton(secondary: true)
            case .joined(let policy, _, let name):
                // The signed policy's verified https link back to the clinic, opened in the browser.
                if let link = policy?.returnURL, let url = URL(string: link) {
                    Button(String(localized: "Back to \(name)")) {
                        openURL(url)
                        dismiss()
                    }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.join.back")
                } else {
                    doneButton(secondary: false)
                }
            case .alreadyConnected:
                Button(String(localized: "Clinic access")) { openAccess() }
                    .buttonStyle(GlassPrimaryButtonStyle()).disabled(busy)
                    .accessibilityIdentifier("clinic.join.openAccess")
                doneButton(secondary: true)
            case .expired, .used:
                doneButton(secondary: false)
            case .opening, .connecting, .review, .reviewAgain:
                EmptyView()
            }
        }
        .padding(.horizontal, GlassMetrics.screenMargin)
        .padding(.vertical, 12)
    }

    @ViewBuilder private func doneButton(secondary: Bool) -> some View {
        if secondary {
            Button(String(localized: "Done")) { dismiss() }
                .buttonStyle(GlassSecondaryButtonStyle())
                .accessibilityIdentifier("clinic.join.done")
        } else {
            Button(String(localized: "Done")) { dismiss() }
                .buttonStyle(GlassPrimaryButtonStyle())
                .accessibilityIdentifier("clinic.join.done")
        }
    }

    private func load() async {
        guard case .opening = phase else { return }
        // One clinic at a time (S9): a member (even with an expired grant) leaves first.
        if manager.status.hasMembership, let name = manager.status.clinicName {
            phase = .alreadyConnected(name)
            return
        }
        if manager.status.enrollmentPending {
            phase = .pending
            return
        }
        switch await manager.preview(code: code) {
        case .ready(let preview):
            startChoice(preview)
            phase = .review(preview)
        case .requestUnavailable(let name): phase = .requestUnavailable(name)
        case .used: phase = .used
        case .expired: phase = .expired
        case .offline: phase = .offline
        }
    }

    /// Fills in the clinic's request once. Reviewing a changed policy keeps what the patient chose
    /// unless the request itself changed.
    private func startChoice(_ preview: ClinicJoinPreview) {
        guard let request = preview.request, request != chosenFor else { return }
        types = ClinicDataChoice.suggestedTypes(for: request)
        sendAt = request.sendAt
        chosenFor = request
    }

    /// Agree binds to exactly the policy shown. After a redeem whose policy changed, the
    /// membership exists already, so agreeing records consent for the new policy only.
    private func agree(_ preview: ClinicJoinPreview) {
        let choice = ClinicDataChoice(types: types, sendAt: sendAt, request: preview.request)
        if case .reviewAgain = phase, manager.status.hasMembership {
            apply(manager.agreeAgain(preview, choosing: choice), name: preview.clinicName)
            return
        }
        phase = .connecting(preview)
        Task { @MainActor in apply(await manager.join(preview, choosing: choice), name: preview.clinicName) }
    }

    private func retry() {
        busy = true
        Task { @MainActor in
            defer { busy = false }
            apply(await manager.retryPendingEnrollment(), name: manager.status.clinicName ?? "")
        }
    }

    private func apply(_ result: ClinicJoinResult, name: String) {
        let clinic = manager.status.clinicName ?? name
        switch result {
        case .joined:
            focusIfNew()
            if let policy = manager.status.policy, let choice = manager.status.choice {
                phase = .permission(policy, choice, clinicName: clinic)
            } else { phase = .joined(nil, nil, clinicName: clinic) }
        case .joinedWithoutPolicy:
            focusIfNew()
            phase = .joined(nil, nil, clinicName: clinic)
        case .pending, .failed: phase = .pending
        case .used: phase = .used
        case .expired: phase = .expired
        case .alreadyMember(let member): phase = .alreadyConnected(member)
        case .policyChanged(let preview):
            startChoice(preview)
            phase = .reviewAgain(preview)
        }
    }

    /// The connection outlives deleting the app (it is in the Keychain), but setup and Apple Health
    /// permission do not. Someone who reinstalled has no Settings to find Clinic access in, so it
    /// becomes their app again, as after joining; everyone else gets the screen here.
    private func openAccess() {
        focusIfNew()
        guard ClinicFocusedMode.shared.isOn else { showsAccess = true; return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            if manager.status.sharingAuthorized, let choice = manager.status.choice {
                await ClinicHealthAccess.request(choice.typeSet)
            }
            dismiss()
        }
    }

    private func focusIfNew() {
        ClinicFocusedMode.shared.joined(hasCompletedOnboarding: hasCompletedOnboarding,
                                        hasOwnAccess: PurchaseManager.shared.isUnlocked)
    }

    /// Asks Apple Health only for the types the patient chose. UI-test launches skip the system sheet.
    private func requestHealth(_ policy: ClinicPolicy, _ choice: ClinicDataChoice, name: String) {
        busy = true
        Task { @MainActor in
            defer { busy = false }
            await ClinicHealthAccess.request(choice.typeSet)
            phase = .joined(policy, choice, clinicName: name)
        }
    }
}
#endif
