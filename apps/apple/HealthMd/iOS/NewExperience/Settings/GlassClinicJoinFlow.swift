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

/// Join a clinic: opening → preview ("What <clinic> gets") → agree → Health permission → joined,
/// plus link expired, link already used, offline and almost connected (pending enrollment).
struct GlassClinicJoinFlow: View {
    let code: String

    enum Phase: Equatable {
        case opening
        case review(ClinicJoinPreview)
        /// The clinic changed its policy after the patient saw it (S5): review the new one.
        case reviewAgain(ClinicJoinPreview)
        case connecting(ClinicJoinPreview)
        case permission(ClinicPolicy, clinicName: String)
        case joined(ClinicPolicy?, clinicName: String)
        case expired, used, offline, pending
        case alreadyConnected(String)
    }

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.glassPalette) private var palette
    @State private var phase: Phase = .opening
    @State private var busy = false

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
        case .permission(let policy, _):
            permission(policy)
        case .joined(let policy, let name):
            joined(policy, name: name)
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

    @ViewBuilder private func review(_ preview: ClinicJoinPreview) -> some View {
        let name = preview.clinicName
        ClinicHeader(eyebrow: name, title: String(localized: "Send your health data to \(name) every day"),
                     id: "clinic.join.review")
        if let policy = preview.policy {
            ClinicKeyValueGroup(label: String(localized: "What \(name) gets"), rows: [
                ClinicKeyValue(key: String(localized: "Data"), value: ClinicPolicyDataType.summary(policy.data)),
                ClinicKeyValue(key: String(localized: "When"), value: ClinicCopy.cadence(hour: policy.sendHour, minute: policy.sendMinute)),
                ClinicKeyValue(key: String(localized: "Sent to"), value: preview.endpointHost ?? String(localized: "\(name)’s own server")),
                ClinicKeyValue(key: String(localized: "Cost to you"), value: ClinicCopy.paidBy(name)),
            ], foot: String(localized: "Nothing else from Apple Health is sent: no other data, notes or location."),
               id: "clinic.join.review.row")
            ClinicFootnote(text: String(localized: "By agreeing, you consent to \(name) receiving this health data. You can withdraw any time in Clinic access. What was already sent stays with \(name)."))
                .accessibilityIdentifier("clinic.join.review.consent")
        } else {
            GlassBanner(title: String(localized: "\(name) hasn’t finished setting up what it receives."),
                        message: String(localized: "Ask your clinic to finish its setup, then open the link again."),
                        systemImage: "exclamationmark.triangle", tone: .warning)
                .accessibilityIdentifier("clinic.join.review.noPolicy")
        }
    }

    @ViewBuilder private func permission(_ policy: ClinicPolicy) -> some View {
        ClinicHeader(title: String(localized: "Let Health.md read these \(policy.data.count) types"),
            subtitle: String(localized: "Apple Health asks you next. Turn these on, and leave the rest off."),
            id: "clinic.join.permission")
        GlassPanel {
            ForEach(Array(policy.data.enumerated()), id: \.element) { index, type in
                GlassRow(title: type.title) {
                    GlassSettingsBadge(title: String(localized: "Asked"), tone: .ok)
                }
                .accessibilityElement(children: .combine)
                .overlay(alignment: .top) {
                    if index > 0 {
                        Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, GlassMetrics.panelPadding)
                    }
                }
            }
        }
        ClinicFootnote(text: String(localized: "Health.md only reads these. It never writes to Apple Health."))
    }

    @ViewBuilder private func joined(_ policy: ClinicPolicy?, name: String) -> some View {
        ClinicStateIcon(systemImage: "checkmark", tone: .good)
        if let policy {
            ClinicHeader(title: String(localized: "You’re connected to \(name)"),
                subtitle: String(localized: "First send: \(ClinicCopy.dayAndTime(ClinicCopy.nextSend(hour: policy.sendHour, minute: policy.sendMinute)))"),
                id: "clinic.join.joined")
            ClinicKeyValueGroup(rows: [
                ClinicKeyValue(key: String(localized: "Cost to you"), value: ClinicCopy.paidBy(name)),
                ClinicKeyValue(key: String(localized: "Sends"), value: ClinicCopy.cadence(hour: policy.sendHour, minute: policy.sendMinute)),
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
            case .review(let preview), .reviewAgain(let preview):
                Button(String(localized: "Agree and continue")) { agree(preview) }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(preview.policy == nil)
                    .accessibilityIdentifier("clinic.join.agree")
            case .permission(let policy, let name):
                Button(String(localized: "Continue to Apple Health")) { requestHealth(policy, name: name) }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(busy)
                    .accessibilityIdentifier("clinic.join.continueHealth")
            case .pending:
                Button(String(localized: "Try again")) { retry() }
                    .buttonStyle(GlassPrimaryButtonStyle()).disabled(busy)
                    .accessibilityIdentifier("clinic.join.retry")
                doneButton(secondary: true)
            case .offline:
                Button(String(localized: "Try again")) { phase = .opening; Task { await load() } }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.join.retry")
                doneButton(secondary: true)
            case .joined(let policy, let name):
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
            case .expired, .used, .alreadyConnected:
                doneButton(secondary: false)
            case .opening, .connecting:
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
        case .ready(let preview): phase = .review(preview)
        case .used: phase = .used
        case .expired: phase = .expired
        case .offline: phase = .offline
        }
    }

    /// Agree binds to exactly the policy shown. After a redeem whose policy changed, the
    /// membership exists already, so agreeing records consent for the new policy only.
    private func agree(_ preview: ClinicJoinPreview) {
        if case .reviewAgain = phase, manager.status.hasMembership {
            apply(manager.agreeAgain(preview), name: preview.clinicName)
            return
        }
        phase = .connecting(preview)
        Task { @MainActor in apply(await manager.join(preview), name: preview.clinicName) }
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
            if let policy = manager.status.policy { phase = .permission(policy, clinicName: clinic) }
            else { phase = .joined(nil, clinicName: clinic) }
        case .joinedWithoutPolicy: phase = .joined(nil, clinicName: clinic)
        case .pending, .failed: phase = .pending
        case .used: phase = .used
        case .expired: phase = .expired
        case .alreadyMember(let member): phase = .alreadyConnected(member)
        case .policyChanged(let preview): phase = .reviewAgain(preview)
        }
    }

    /// Asks Apple Health only for the policy's types. UI-test launches skip the system sheet.
    private func requestHealth(_ policy: ClinicPolicy, name: String) {
        busy = true
        Task { @MainActor in
            defer { busy = false }
            if !TestMode.isUITesting {
                _ = try? await HealthKitManager.shared.requestAuthorization(
                    forMetricIDs: ClinicPolicyDataType.appleMetricIDs(for: policy.data))
            }
            phase = .joined(policy, clinicName: name)
        }
    }
}
#endif
