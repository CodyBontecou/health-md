#if os(iOS)
import SwiftUI

/// ClinicAccessG (daily connection, ConnectedApp canvas): status, last sent, the sharing choice,
/// the clinic's managed settings, refresh requests, disconnect, and the end states. Enrollment
/// starts from the preview only; sharing and refresh requests stay explicit patient choices.
struct GlassClinicAccessScreen: View {
    let coordinator: ExportProfileCoordinator?

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @ObservedObject private var syncRequests = ClinicSyncDoorbellManager.shared
    @ObservedObject private var purchaseManager = PurchaseManager.shared
    /// Re-reads the managed profile when returning from its page (types or time changed there).
    @State private var profileRevision = 0
    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var invitation = ""
    @State private var tokenDraft = ""
    @State private var busy = false
    @State private var errorMessage: String?
    @State private var confirmingDisconnect = false
    @State private var confirmingSharing = false
    /// The policy shown in the "Share again?" question; consent binds to exactly it (S5).
    @State private var consentPolicy: ClinicPolicy?
    @State private var disconnected: (name: String, at: Date)?
    @State private var showPlans = false

    private var status: ClinicSponsorshipStatus { manager.status }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                if !status.configured {
                    note(String(localized: "Clinic access is not configured in this version of Health.md."))
                } else if status.storageUnavailable {
                    // A Keychain read or write failure, not a locked phone: the record is
                    // readable after first unlock, so "unlock your phone" was misleading.
                    GlassBanner(title: String(localized: "Clinic access could not be read securely. Try again later."),
                                systemImage: "exclamationmark.triangle", tone: .warning)
                } else if let disconnected, !status.active {
                    disconnectedSection(disconnected)
                } else if status.active, let name = status.clinicName {
                    connectedSection(name)
                } else if status.enrollmentPending {
                    pendingSection
                } else if let ended = status.endedClinicName {
                    endedSection(ended)
                } else {
                    // After the ended notice is closed, the grace (if any) stays visible here.
                    if let end = status.graceEndsAt, let clinic = status.graceClinicName {
                        graceBanner(clinic: clinic, end: end)
                    }
                    invitationSection
                }

                if busy {
                    ProgressView(String(localized: "Updating clinic access…"))
                        .tint(palette.accent)
                        .frame(maxWidth: .infinity)
                }
                if let errorMessage {
                    GlassBanner(title: errorMessage, systemImage: "exclamationmark.triangle", tone: .warning)
                        .accessibilityIdentifier("clinic-access-message")
                }
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 12)
            .padding(.bottom, GlassMetrics.scrollBottomInset)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(String(localized: "Clinic access"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("glass.clinicAccess")
        .onAppear { profileRevision &+= 1 }
        .task { await manager.refresh() }
        .confirmationDialog(
            String(localized: "Disconnect \(status.clinicName ?? String(localized: "your clinic"))?"),
            isPresented: $confirmingDisconnect,
            titleVisibility: .visible
        ) {
            Button(String(localized: "Disconnect"), role: .destructive) { disconnect() }
                .accessibilityIdentifier("clinic.disconnect.confirm")
            Button(String(localized: "Keep"), role: .cancel) {}
        } message: {
            let name = status.clinicName ?? String(localized: "your clinic")
            Text("Nothing more is sent, and the free access from \(name) ends. What \(name) already has stays with them.")
        }
        .alert(String(localized: "Share with \(status.clinicName ?? String(localized: "your clinic")) again?"),
               isPresented: $confirmingSharing) {
            Button(String(localized: "Agree")) { setSharing(true) }
                .accessibilityIdentifier("clinic.sharing.agree")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            let name = status.clinicName ?? String(localized: "your clinic")
            let data = consentPolicy.map { ClinicPolicyDataType.summary($0.data) } ?? ""
            Text(verbatim: [data, String(localized: "By agreeing, you consent to \(name) receiving this health data. You can withdraw any time in Clinic access. What was already sent stays with \(name).")]
                .filter { !$0.isEmpty }.joined(separator: "\n\n"))
        }
        .sheet(isPresented: $showPlans) {
            PaywallView(context: .schedule, profileCoordinator: coordinator)
                .presentationDetents([.large])
        }
    }

    // MARK: - Connected

    @ViewBuilder private func connectedSection(_ name: String) -> some View {
        ClinicHeader(eyebrow: status.endpointHost, title: name, id: "clinic.access.title")
        if status.policy == nil {
            GlassBanner(title: String(localized: "\(name) must update its setup. Daily sending is paused."),
                        systemImage: "exclamationmark.triangle", tone: .warning)
                .accessibilityIdentifier("clinic.access.noPolicy")
        } else if !status.sharingAuthorized {
            GlassBanner(title: String(localized: "Sharing is off. \(name) gets nothing until you turn it back on."),
                        systemImage: "pause.circle", tone: .warning)
                .accessibilityIdentifier("clinic.access.sharingOff")
        }

        ClinicKeyValueGroup(label: String(localized: "Status"), rows: statusRows(name), id: "clinic.access.status")

        VStack(alignment: .leading, spacing: 8) {
            GlassSectionLabel(title: String(localized: "Your choices"))
            GlassPanel {
                GlassToggleRow(
                    title: String(localized: "Share with \(name)"),
                    isOn: Binding(get: { status.sharingAuthorized }, set: { value in
                        configurationProtection.performConfigurationChange {
                            // Turning sharing on again asks for consent again.
                            if value { consentPolicy = status.policy; confirmingSharing = true } else { setSharing(false) }
                        }
                    })
                )
                .disabled(status.policy == nil)
                .accessibilityIdentifier("clinic.sharing.toggle")
                if status.policy?.refreshRequests == true {
                    Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, GlassMetrics.panelPadding)
                    GlassToggleRow(
                        title: String(localized: "Allow refresh requests"),
                        subtitle: String(localized: "\(name) asks; you tap to send"),
                        isOn: Binding(get: { syncRequests.isEnabled }, set: { value in
                            Task { value ? await syncRequests.enable() : await syncRequests.disable() }
                        })
                    )
                    .disabled(syncRequests.state == .updating || (!syncRequests.isEnabled && !syncRequests.canEnable))
                    .accessibilityIdentifier("clinic.refresh.toggle")
                }
            }
            if case .unavailable(let reason) = syncRequests.state {
                GlassBanner(title: reason, systemImage: "bell.slash", tone: .warning)
                    .accessibilityIdentifier("clinic-sync-requests-message")
            }
        }

        if let policy = status.policy {
            VStack(alignment: .leading, spacing: 8) {
                GlassSectionLabel(title: String(localized: "What is sent"))
                GlassPanel {
                    NavigationLink {
                        GlassClinicManagedProfileScreen(coordinator: coordinator, clinicName: name)
                    } label: {
                        GlassRow(title: ClinicPolicyDataType.summary(sentTypes(policy)), subtitle: cadence(policy)) {
                            HStack(spacing: 8) {
                                if !policy.patientMayChange {
                                    Image(systemName: "lock.fill")
                                        .glassScaledFont(12, weight: .semibold, relativeTo: .footnote)
                                        .foregroundStyle(palette.muted)
                                        .accessibilityLabel(String(localized: "Locked"))
                                }
                                Image(systemName: "chevron.right")
                                    .glassScaledFont(13, weight: .semibold, relativeTo: .footnote)
                                    .foregroundStyle(palette.muted)
                                    .accessibilityHidden(true)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("clinic.whatIsSent")
                }
                .id(profileRevision)
            }
        }

        uploadTokenSection

        GlassPanel {
            Button(role: .destructive) {
                configurationProtection.performConfigurationChange { confirmingDisconnect = true }
            } label: {
                Text("Disconnect \(name)")
                    .glassFont(.body)
                    .foregroundStyle(palette.coral)
                    .frame(maxWidth: .infinity, minHeight: GlassMetrics.rowMinHeight, alignment: .leading)
                    .padding(.horizontal, GlassMetrics.panelPadding)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityIdentifier("clinic-disconnect")
        }
        note(String(localized: "Your own purchased access and local data stay available."))
    }

    private func statusRows(_ name: String) -> [ClinicKeyValue] {
        var rows = [ClinicKeyValue(key: String(localized: "Last sent"),
            value: status.lastSentAt.map { ClinicCopy.dayAndTime($0) } ?? String(localized: "Not yet"))]
        if let policy = status.policy {
            let next: String
            if status.sharingAuthorized {
                let time = coordinator.flatMap { ClinicManagedProfile.scheduledTime(coordinator: $0) }
                    ?? (policy.sendHour, policy.sendMinute)
                next = ClinicCopy.dayAndTime(ClinicCopy.nextSend(hour: time.hour, minute: time.minute))
            } else {
                next = String(localized: "Paused")
            }
            rows.append(ClinicKeyValue(key: String(localized: "Next"), value: next))
        }
        rows.append(ClinicKeyValue(key: String(localized: "Access"), value: String(localized: "Paid by \(name)")))
        return rows
    }

    private func sentTypes(_ policy: ClinicPolicy) -> [ClinicPolicyDataType] {
        guard let coordinator, let id = ClinicManagedProfile.profileID(),
              let profile = coordinator.profileStore.profile(id: id) else { return policy.data }
        let types = ClinicManagedProfile.enabledTypes(of: profile, policy: policy)
        return types.isEmpty ? policy.data : types
    }

    private func cadence(_ policy: ClinicPolicy) -> String {
        let time = coordinator.flatMap { ClinicManagedProfile.scheduledTime(coordinator: $0) }
            ?? (policy.sendHour, policy.sendMinute)
        return ClinicCopy.cadence(hour: time.hour, minute: time.minute)
    }

    private var uploadTokenSection: some View {
        GlassPanel {
            VStack(alignment: .leading, spacing: 4) {
                Text("Upload token").glassFont(.caption).foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
                secureField(String(localized: "Only if your clinic gave you one"), text: $tokenDraft, padded: false)
                    .accessibilityLabel(String(localized: "Upload token"))
                    .accessibilityIdentifier("clinic-upload-token")
                    .onSubmit(saveToken)
                Text("Stored securely, used only for this clinic’s endpoint.")
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.muted)
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .padding(.vertical, 10)
            if !tokenDraft.isEmpty {
                Button(String(localized: "Save"), action: saveToken)
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .padding(GlassMetrics.panelPadding)
            }
        }
        .configurationChangesProtected()
    }

    // MARK: - Other states

    private var invitationSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            ClinicHeader(title: String(localized: "No clinic connected"),
                subtitle: String(localized: "Your clinic shares a link or QR code. Open it on this iPhone, or type the code here."),
                id: "clinic.access.none")
            GlassSectionLabel(title: String(localized: "Clinic invitation"))
            GlassPanel {
                secureField(String(localized: "Invitation code"), text: $invitation)
                    .accessibilityIdentifier("clinic-invitation-code")
                Button(String(localized: "Continue")) {
                    // Typing the code opens the same preview a link does; nothing is redeemed here.
                    ClinicJoinRouter.shared.open(code: invitation.trimmingCharacters(in: .whitespacesAndNewlines))
                    invitation = ""
                }
                .buttonStyle(GlassPrimaryButtonStyle())
                .disabled(!ClinicInvitationLink.isValidCode(invitation.trimmingCharacters(in: .whitespacesAndNewlines)))
                .padding(GlassMetrics.panelPadding)
                .accessibilityIdentifier("clinic-accept-invitation")
            }
            note(String(localized: "Your clinic pays for sending a fixed set of data to its own server. You see exactly what before you agree. Other export destinations require your own Health.md access."))
        }
    }

    @ViewBuilder private var pendingSection: some View {
        ClinicStateIcon(systemImage: "wifi.slash", tone: .warn)
        ClinicHeader(title: String(localized: "Almost connected"),
            subtitle: String(localized: "Health.md couldn’t reach your clinic to finish. Your invitation is saved: you don’t need a new one."),
            id: "clinic.access.pending")
        Button(String(localized: "Try again")) {
            run { _ = await manager.retryPendingEnrollment() }
        }
        .buttonStyle(GlassPrimaryButtonStyle())
        .disabled(busy)
        .accessibilityIdentifier("clinic.pending.retry")
        Button(String(localized: "Cancel joining")) {
            run { try await manager.disconnect() }
        }
        .buttonStyle(GlassSecondaryButtonStyle())
        .disabled(busy)
        .accessibilityIdentifier("clinic-disconnect")
    }

    @ViewBuilder private func disconnectedSection(_ value: (name: String, at: Date)) -> some View {
        ClinicStateIcon(systemImage: "pause", tone: .plain)
        ClinicHeader(title: String(localized: "Disconnected from \(value.name)"),
            subtitle: String(localized: "Nothing more is sent. \(value.name) sees that you left on \(value.at.formatted(date: .abbreviated, time: .omitted))."),
            id: "clinic.access.disconnected")
        Button(String(localized: "Done")) { disconnected = nil }
            .buttonStyle(GlassPrimaryButtonStyle())
            .accessibilityIdentifier("clinic.access.done")
    }

    private func graceBanner(clinic: String, end: Date) -> some View {
        GlassBanner(title: ClinicCopy.graceEnds(clinic: clinic, end: end), systemImage: "clock", tone: .info)
            .accessibilityIdentifier("clinic.access.grace")
    }

    @ViewBuilder private func endedSection(_ name: String) -> some View {
        let date = (status.endedAt ?? Date()).formatted(date: .abbreviated, time: .omitted)
        ClinicStateIcon(systemImage: "pause", tone: .warn)
        ClinicHeader(title: String(localized: "\(name) ended your access"),
            subtitle: String(localized: "\(name) stopped sponsoring Health.md on \(date). Nothing more is sent to them."),
            id: "clinic.access.ended")
        if let end = status.graceEndsAt { graceBanner(clinic: name, end: end) }
        ClinicKeyValueGroup(rows: [
            ClinicKeyValue(key: String(localized: "Sending to \(name)"), value: String(localized: "Stopped")),
            ClinicKeyValue(key: String(localized: "Your plan"),
                           value: purchaseManager.isUnlocked ? purchaseManager.activePlanTitle
                               : status.graceEndsAt != nil ? String(localized: "Paid by \(name)") : String(localized: "Free")),
            ClinicKeyValue(key: String(localized: "Your data"), value: String(localized: "Still on this phone")),
        ], id: "clinic.access.ended.row")
        Button(String(localized: "Done")) { manager.dismissEnded() }
            .buttonStyle(GlassPrimaryButtonStyle())
            .accessibilityIdentifier("clinic.access.done")
        if !purchaseManager.isUnlocked {
            Button(String(localized: "See plans")) { showPlans = true }
                .buttonStyle(GlassSecondaryButtonStyle())
                .accessibilityIdentifier("clinic.access.seePlans")
        }
    }

    // MARK: - Actions

    private func setSharing(_ on: Bool) {
        do {
            try manager.setSharingAuthorized(on, agreedPolicyDigest: on ? consentPolicy?.contentDigest : nil)
            errorMessage = nil
        } catch ClinicSponsorshipError.policyChanged {
            // The clinic changed its policy while the question was open: ask about the new one.
            consentPolicy = status.policy
            confirmingSharing = status.policy != nil
            return
        } catch {
            errorMessage = String(localized: "Could not save your sharing choice. Please try again.")
            return
        }
        // S10: agreeing again (for example after the clinic added a type) asks Apple Health for the
        // policy's types; the system only prompts for ones not asked before.
        if on, let policy = status.policy, !TestMode.isUITesting {
            Task { @MainActor in
                _ = try? await HealthKitManager.shared.requestAuthorization(
                    forMetricIDs: ClinicPolicyDataType.appleMetricIDs(for: policy.data))
            }
        }
    }

    private func disconnect() {
        let name = status.clinicName ?? ""
        run {
            try await manager.disconnect()
            disconnected = (name, Date())
        }
    }

    private func saveToken() {
        configurationProtection.performConfigurationChange {
            do {
                let token = tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !token.isEmpty else { return }
                try manager.setUploadAuthorization("Bearer " + token)
                tokenDraft = ""
                errorMessage = nil
            } catch {
                errorMessage = String(localized: "Could not save the upload token. Please try again.")
            }
        }
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        busy = true
        errorMessage = nil
        Task { @MainActor in
            defer { busy = false }
            do { try await action() }
            catch is CancellationError { }
            catch { errorMessage = String(localized: "Could not update clinic access. Check your connection, or retry your saved enrollment.") }
        }
    }

    // MARK: - Pieces

    private func secureField(_ prompt: String, text: Binding<String>, padded: Bool = true) -> some View {
        SecureField(prompt, text: text)
            .textFieldStyle(.plain)
            .glassFont(.body)
            .foregroundStyle(palette.text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .privacySensitive()
            .frame(minHeight: padded ? GlassMetrics.rowMinHeight : 28)
            .padding(.horizontal, padded ? GlassMetrics.panelPadding : 0)
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .glassFont(.rowSubtitle)
            .foregroundStyle(palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 4)
    }
}

/// The managed clinic export: read-only when the clinic fixes it ("Managed by"), otherwise the
/// patient may turn types off and move the time ("Suggested by"). Never adds types or changes
/// the endpoint.
struct GlassClinicManagedProfileScreen: View {
    let coordinator: ExportProfileCoordinator?
    let clinicName: String

    @ObservedObject private var manager = ClinicSponsorshipManager.shared
    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var showsDetails = false
    @State private var revision = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                if let policy = manager.status.policy {
                    if policy.patientMayChange { editable(policy) } else { locked(policy) }
                } else {
                    GlassBanner(title: String(localized: "\(clinicName) must update its setup. Daily sending is paused."),
                                systemImage: "exclamationmark.triangle", tone: .warning)
                }
            }
            .id(revision)
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 12)
            .padding(.bottom, GlassMetrics.scrollBottomInset)
        }
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(clinicName)
        .navigationBarTitleDisplayMode(.inline)
        .glassTheme()
    }

    private var host: String { manager.status.endpointHost ?? "" }

    private var currentTypes: [ClinicPolicyDataType] {
        guard let policy = manager.status.policy else { return [] }
        guard let coordinator, let id = ClinicManagedProfile.profileID(),
              let profile = coordinator.profileStore.profile(id: id) else { return policy.data }
        return ClinicManagedProfile.enabledTypes(of: profile, policy: policy)
    }

    private func time(_ policy: ClinicPolicy) -> (hour: Int, minute: Int) {
        coordinator.flatMap { ClinicManagedProfile.scheduledTime(coordinator: $0) } ?? (policy.sendHour, policy.sendMinute)
    }

    @ViewBuilder private func locked(_ policy: ClinicPolicy) -> some View {
        let when = time(policy)
        ClinicHeader(eyebrow: String(localized: "Managed by \(clinicName)"),
                     title: String(localized: "Daily export to \(clinicName)"), id: "clinic.managed.locked")
        GlassBanner(title: String(localized: "\(clinicName) sets these. To change what is sent, ask the clinic."),
                    systemImage: "lock", tone: .info)
        ClinicKeyValueGroup(label: String(localized: "Set by \(clinicName)"), rows: [
            ClinicKeyValue(key: String(localized: "Sent to"), value: host, locked: true),
            ClinicKeyValue(key: String(localized: "Data"), value: String(localized: "\(policy.data.count) types"), locked: true),
            ClinicKeyValue(key: String(localized: "When"), value: ClinicCopy.cadence(hour: when.hour, minute: when.minute), locked: true),
            ClinicKeyValue(key: String(localized: "Format"), value: "JSON", locked: true),
        ], foot: String(localized: "Your own exports, like your Obsidian vault, stay separate and yours."),
           id: "clinic.managed.row")
        Button(showsDetails ? String(localized: "Hide details") : String(localized: "See exactly what is sent")) {
            showsDetails.toggle()
        }
        .buttonStyle(GlassSecondaryButtonStyle())
        .accessibilityIdentifier("clinic.managed.details")
        if showsDetails {
            ClinicKeyValueGroup(rows: policy.data.map {
                ClinicKeyValue(key: $0.title, value: String(localized: "Yesterday"), locked: true)
            }, id: "clinic.managed.detail")
        }
    }

    @ViewBuilder private func editable(_ policy: ClinicPolicy) -> some View {
        let chosen = currentTypes
        ClinicHeader(eyebrow: String(localized: "Suggested by \(clinicName)"),
                     title: String(localized: "Daily export to \(clinicName)"), id: "clinic.managed.editable")
        GlassBanner(title: String(localized: "\(clinicName) suggested these. You can change them."),
                    systemImage: "slider.horizontal.3", tone: .info)
        VStack(alignment: .leading, spacing: 8) {
            GlassSectionLabel(title: String(localized: "Data"))
            GlassPanel {
                ForEach(Array(policy.data.enumerated()), id: \.element) { index, type in
                    if index > 0 {
                        Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, GlassMetrics.panelPadding)
                    }
                    GlassToggleRow(title: type.title, isOn: Binding(
                        get: { chosen.contains(type) },
                        set: { on in setType(type, on: on, policy: policy, chosen: chosen) }))
                    // The last type stays on: turning everything off is "Share" off in Clinic access.
                    .disabled(chosen == [type])
                    .accessibilityIdentifier("clinic.managed.type.\(type.rawValue)")
                }
            }
            ClinicFootnote(text: String(localized: "Turning a type off means \(clinicName) won’t see it."))
        }
        VStack(alignment: .leading, spacing: 8) {
            GlassSectionLabel(title: String(localized: "Delivery"))
            GlassPanel {
                DatePicker(selection: Binding(get: { timeDate(policy) }, set: { setTime($0, policy: policy) }),
                           displayedComponents: .hourAndMinute) {
                    Text("When").glassFont(.body).foregroundStyle(palette.text)
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .frame(minHeight: GlassMetrics.rowMinHeight)
                .accessibilityIdentifier("clinic.managed.time")
                Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, GlassMetrics.panelPadding)
                GlassRow(title: String(localized: "Sent to")) {
                    HStack(spacing: 6) {
                        Text(host).glassFont(.body).foregroundStyle(palette.muted)
                        Image(systemName: "lock.fill").glassScaledFont(12, weight: .semibold, relativeTo: .footnote)
                            .foregroundStyle(palette.muted).accessibilityLabel(String(localized: "Locked"))
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func setType(_ type: ClinicPolicyDataType, on: Bool, policy: ClinicPolicy, chosen: [ClinicPolicyDataType]) {
        guard let coordinator else { return }
        configurationProtection.performConfigurationChange {
            let next = on ? policy.data.filter { chosen.contains($0) || $0 == type } : chosen.filter { $0 != type }
            ClinicManagedProfile.setTypes(next, policy: policy, coordinator: coordinator)
            revision += 1
        }
    }

    private func timeDate(_ policy: ClinicPolicy) -> Date {
        let when = time(policy)
        return Calendar.current.date(bySettingHour: when.hour, minute: when.minute, second: 0, of: Date()) ?? Date()
    }

    private func setTime(_ date: Date, policy: ClinicPolicy) {
        guard let coordinator else { return }
        configurationProtection.performConfigurationChange {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            ClinicManagedProfile.setTime(hour: parts.hour ?? policy.sendHour, minute: parts.minute ?? policy.sendMinute,
                                         policy: policy, coordinator: coordinator)
            if !TestMode.suppressesRuntimeServices { SchedulingManager.shared.refreshScheduledAutomation() }
            revision += 1
        }
    }
}
#endif
