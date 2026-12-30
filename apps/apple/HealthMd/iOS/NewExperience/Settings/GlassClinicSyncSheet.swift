#if os(iOS)
import SwiftUI

/// After the patient taps a clinic refresh request: sending, sent or "Couldn't send yet".
struct GlassClinicSyncSheet: View {
    @ObservedObject private var sync = ClinicSyncDoorbellManager.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.glassPalette) private var palette

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) { content }
                    .padding(.horizontal, GlassMetrics.screenMargin)
                    .padding(.top, 12)
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) { actions }
        }
        .glassTheme()
        .interactiveDismissDisabled(isSending)
    }

    private var isSending: Bool { sync.run?.phase == .sending }

    @ViewBuilder private var content: some View {
        if let run = sync.run {
            switch run.phase {
            case .sending:
                ClinicHeader(eyebrow: run.clinicName, title: String(localized: "Sending your latest data"),
                             id: "clinic.sync.sending")
                VStack(spacing: 16) {
                    ProgressView().controlSize(.large).tint(palette.accent)
                    Text("Sending yesterday and today…").glassFont(.body).foregroundStyle(palette.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 56)
                .accessibilityElement(children: .combine)
            case .sent(let date):
                ClinicStateIcon(systemImage: "checkmark", tone: .good)
                ClinicHeader(title: String(localized: "\(run.clinicName) has your latest data"), id: "clinic.sync.sent")
                ClinicKeyValueGroup(rows: [
                    ClinicKeyValue(key: String(localized: "Sent"), value: date.formatted(date: .omitted, time: .shortened)),
                    ClinicKeyValue(key: String(localized: "Covers"), value: String(localized: "Yesterday and today")),
                ])
            case .failed(let message):
                ClinicStateIcon(systemImage: "wifi.slash", tone: .warn)
                ClinicHeader(title: String(localized: "Couldn’t send yet"), subtitle: message, id: "clinic.sync.failed")
            }
        }
    }

    @ViewBuilder private var actions: some View {
        VStack(spacing: 10) {
            switch sync.run?.phase {
            case .failed:
                Button(String(localized: "Try again")) { Task { await sync.retryRun() } }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.sync.retry")
                Button(String(localized: "Done")) { dismiss() }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .accessibilityIdentifier("clinic.sync.done")
            case .sent:
                Button(String(localized: "Done")) { dismiss() }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .accessibilityIdentifier("clinic.sync.done")
            default:
                EmptyView()
            }
        }
        .padding(.horizontal, GlassMetrics.screenMargin)
        .padding(.vertical, 12)
    }
}

/// Root presentation for clinic links and tapped refresh requests.
struct ClinicRootPresentation: ViewModifier {
    @ObservedObject private var router = ClinicJoinRouter.shared
    @ObservedObject private var sync = ClinicSyncDoorbellManager.shared

    func body(content: Content) -> some View {
        content
            .sheet(item: $router.request) { request in
                // Themed here: each sheet reads `glassPalette` for its own background, which an
                // inner .glassTheme() can't reach (it only themes descendants).
                // A link opened while the last sheet is still closing reuses this view: a new identity
                // per code makes it load the new invitation instead of keeping the old answer.
                GlassClinicJoinFlow(code: request.code).glassTheme().id(request.code)
            }
            .background {
                Color.clear.sheet(item: $sync.run) { _ in GlassClinicSyncSheet().glassTheme() }
            }
            .alert(String(localized: "Clinic connections aren’t available in this version yet."),
                   isPresented: $router.showsUnavailable) {
                Button(String(localized: "OK"), role: .cancel) {}
            }
    }
}
#endif
