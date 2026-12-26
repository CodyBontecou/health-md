#if os(iOS)
import OSLog
import SwiftUI

/// "Connect to myself.md": the first-time sign-in sheet for one automation,
/// laid out like the New API endpoint sheet. Health.md canvas board 2.
struct GlassMyselfMdConnectSheet: View {
    let profileID: UUID
    let profileName: String
    let scheduleDescription: String
    let historyRange: MyselfMdHistoryRange
    /// Called once the connection is saved.
    let onConnected: (MyselfMdConnection) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.glassPalette) private var palette
    @Environment(\.openURL) private var openURL
    @State private var busyProvider: String?
    @State private var errorText: String?
    @State private var needsGuardian = false

    static let privacyURL = URL(string: "https://healthmd.app/privacy-policy.html")!
    private static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "MyselfMd")

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text("Health.md sends records to your own Health.md Cloud account after each run. Explore your history on the web, next to your screen time and places.")
                        .glassScaledFont(15, relativeTo: .subheadline)
                        .foregroundStyle(palette.sec)
                        .fixedSize(horizontal: false, vertical: true)

                    GlassPanel {
                        point("lock.fill",
                              String(localized: "Encrypted at rest"),
                              String(localized: "Health.md Cloud can read your data so it can run your agents and weekly insights."))
                        GlassRowDivider()
                        point("person.crop.circle.badge.checkmark",
                              String(localized: "Shared with nobody"),
                              String(localized: "until you choose who on Health.md Cloud: a person, or your whole family."))
                        GlassRowDivider()
                        point("eye.slash.fill",
                              String(localized: "Sensitive data stays private"),
                              String(localized: "even when you share everything. Reproductive and mental health, symptoms, clinical records and medications each need their own switch."))
                    }

                    VStack(spacing: 10) {
                        providerButton(String(localized: "Continue with Apple"), systemImage: "apple.logo", hint: "apple",
                                       identifier: "myselfmd.connect.apple", filled: true)
                        providerButton(String(localized: "Continue with Google"), systemImage: "globe", hint: "google",
                                       identifier: "myselfmd.connect.google", filled: false)
                    }

                    if let errorText {
                        GlassBanner(title: errorText, systemImage: "exclamationmark.triangle", tone: .warning)
                            .accessibilityIdentifier("myselfmd.connect.error")
                        if needsGuardian {
                            Button(String(localized: "How a parent approves")) { openURL(MyselfMdService.familyURL) }
                                .glassFont(.rowSubtitle)
                                .foregroundStyle(palette.accent)
                                .buttonStyle(.plain)
                                .frame(minHeight: GlassMetrics.touchTarget)
                                .accessibilityIdentifier("myselfmd.connect.guardian")
                        }
                    }

                    Text("Included with your Health.md subscription or Lifetime purchase. The sign-in is stored in the iPhone Keychain, never in your notes.")
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)

                    Button(String(localized: "How Health.md Cloud handles your data")) { openURL(Self.privacyURL) }
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.accent)
                        .buttonStyle(.plain)
                        .frame(minHeight: GlassMetrics.touchTarget)
                        .accessibilityIdentifier("myselfmd.connect.privacy")
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
        }
        .background(palette.bg.ignoresSafeArea())
        .presentationDetents([.large])
        .interactiveDismissDisabled(busyProvider != nil)
    }

    private var header: some View {
        HStack(spacing: 8) {
            cancelButton
            Spacer(minLength: 0)
            Text("Connect to Health.md Cloud")
                .glassScaledFont(17, weight: .bold, relativeTo: .headline)
                .foregroundStyle(palette.text)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("myselfmd.connect.title")
                .fixedSize()
            Spacer(minLength: 0)
            cancelButton.hidden().accessibilityHidden(true)
        }
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 8)
    }

    private var cancelButton: some View {
        Button(String(localized: "Cancel")) { dismiss() }
            .glassScaledFont(16, relativeTo: .callout)
            .foregroundStyle(palette.sec)
            .fixedSize()
            .frame(minWidth: GlassMetrics.touchTarget, minHeight: GlassMetrics.touchTarget)
            .buttonStyle(.plain)
            .disabled(busyProvider != nil)
            .accessibilityIdentifier("myselfmd.connect.cancel")
    }

    private func point(_ systemImage: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: systemImage)
                .glassScaledFont(15, weight: .semibold, relativeTo: .body)
                .foregroundStyle(palette.accent)
                .frame(width: 28)
                .accessibilityHidden(true)
            (Text(title).bold().foregroundColor(palette.text) + Text(verbatim: " ") + Text(detail).foregroundColor(palette.sec))
                .glassScaledFont(14, relativeTo: .subheadline)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(GlassMetrics.panelPadding)
        .accessibilityElement(children: .combine)
    }

    private func providerButton(_ title: String, systemImage: String, hint: String, identifier: String, filled: Bool) -> some View {
        Button {
            Task { await connect(providerHint: hint) }
        } label: {
            HStack(spacing: 8) {
                if busyProvider == hint {
                    ProgressView().tint(filled ? palette.bg : palette.text)
                } else {
                    Image(systemName: systemImage).accessibilityHidden(true)
                }
                Text(title)
            }
            .glassScaledFont(16, weight: .semibold, relativeTo: .body)
            .foregroundStyle(filled ? palette.bg : palette.text)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Capsule().fill(filled ? palette.text : palette.glassStrong))
            .overlay(Capsule().stroke(palette.line, lineWidth: filled ? 0 : 1))
        }
        .buttonStyle(.plain)
        .disabled(busyProvider != nil)
        .accessibilityIdentifier(identifier)
    }

    @MainActor private func connect(providerHint: String) async {
        busyProvider = providerHint
        errorText = nil
        needsGuardian = false
        defer { busyProvider = nil }
        do {
            let connection = try await MyselfMdConnector().connect(
                profileID: profileID,
                profileName: profileName,
                scheduleDescription: scheduleDescription,
                historyRange: historyRange,
                providerHint: providerHint
            )
            onConnected(connection)
            dismiss()
        } catch MyselfMdAPIError.cancelled {
            // The person closed the sign-in page; stay on the sheet.
        } catch {
            // The error's type and code only: never tokens, credentials or account details.
            let kind: String = (error as? MyselfMdAPIError).map { String(describing: $0) }
                ?? "\(type(of: error)) \((error as NSError).code)"
            Self.logger.error("Health.md Cloud connect failed: \(kind, privacy: .public)")
            needsGuardian = (error as? MyselfMdAPIError) == .guardianConsentRequired
            errorText = (error as? MyselfMdAPIError)?.errorDescription
                ?? MyselfMdAPIError.signInFailed.errorDescription
        }
    }
}
#endif
