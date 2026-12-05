import HealthMdWatchSync
import SwiftUI

/// Manual Watch → API sync. Captures yesterday and today on this Apple Watch and uploads
/// them straight to the configured endpoint; the iPhone is not needed at sync time.
struct WatchSyncView: View {
    @StateObject private var viewModel = WatchSyncViewModel()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                destinationSection
                syncButton
                statusSection
                pendingSection
                Text("Sends yesterday and today from this Apple Watch: steps, active energy, exercise, stand hours, resting heart rate, HRV and blood oxygen. Sleep, workouts and older history aren't included.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("watch.sync.scope")
            }
            .padding(.horizontal, 4)
        }
        .navigationTitle("API Sync")
        .onAppear { viewModel.reload() }
    }

    @ViewBuilder
    private var destinationSection: some View {
        NavigationLink {
            WatchSyncSetupView(viewModel: viewModel)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text("Endpoint")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(destinationLabel)
                    .lineLimit(2)
            }
        }
        .accessibilityIdentifier("watch.sync.setup")
    }

    private var destinationLabel: String {
        if viewModel.credentialsLocked { return String(localized: "Locked: unlock your Apple Watch") }
        return viewModel.destinationName ?? String(localized: "Not set up")
    }

    private var syncButton: some View {
        Button {
            Task { await viewModel.syncNow() }
        } label: {
            Label("Sync Now", systemImage: "arrow.up.circle")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .disabled(!viewModel.isConfigured || viewModel.isBusy)
        .accessibilityIdentifier("watch.sync.syncNow")
    }

    @ViewBuilder
    private var statusSection: some View {
        if let phaseText = viewModel.phaseText {
            HStack(spacing: 6) {
                ProgressView()
                    .frame(width: 20)
                Text(phaseText)
                    .font(.footnote)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("watch.sync.progress")
        }
        if let banner = viewModel.banner {
            Text(bannerText(banner))
                .font(.footnote)
                .foregroundStyle(bannerColor(banner))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("watch.sync.result")
        }
    }

    @ViewBuilder
    private var pendingSection: some View {
        if let pending = viewModel.pending {
            VStack(alignment: .leading, spacing: 6) {
                Text("Not delivered")
                    .font(.headline)
                Text(pendingDescription(pending))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Retry") {
                    Task { await viewModel.retry() }
                }
                .disabled(viewModel.isBusy)
                .accessibilityIdentifier("watch.sync.retry")
                Button("Discard", role: .destructive) {
                    viewModel.discardPending()
                }
                .disabled(viewModel.isBusy)
                .accessibilityIdentifier("watch.sync.discard")
            }
            .accessibilityIdentifier("watch.sync.pending")
        }
    }

    private func pendingDescription(_ pending: WatchSyncPendingRequest) -> String {
        let range = pending.dateRangeStart == pending.dateRangeEnd
            ? pending.dateRangeStart
            : "\(pending.dateRangeStart) – \(pending.dateRangeEnd)"
        let attempts = pending.attemptCount == 1
            ? String(localized: "1 attempt")
            : String(localized: "\(pending.attemptCount) attempts")
        return "\(range) · \(attempts)\n\(pending.redactedEndpoint)"
    }

    private func bannerText(_ banner: WatchSyncViewModel.Banner) -> String {
        switch banner {
        case .success(let text), .info(let text), .failure(let text): return text
        }
    }

    private func bannerColor(_ banner: WatchSyncViewModel.Banner) -> Color {
        switch banner {
        case .success: return .green
        case .info: return .secondary
        case .failure: return .orange
        }
    }
}

struct WatchSyncSetupView: View {
    @ObservedObject var viewModel: WatchSyncViewModel
    @Environment(\.dismiss) private var dismiss
    @State private var endpoint = ""
    @State private var token = ""
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("Enter the endpoint here, or send it from Health.md on iPhone: API Endpoint › Send to Apple Watch.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                TextField("https://…", text: $endpoint)
                    .textContentType(.URL)
                    .accessibilityIdentifier("watch.sync.setup.endpoint")
                SecureField("Token (optional)", text: $token)
                    .accessibilityIdentifier("watch.sync.setup.token")
                if let error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("watch.sync.setup.error")
                }
                Button("Save") {
                    error = viewModel.saveSetup(endpoint: endpoint, token: token)
                    if error == nil { dismiss() }
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("watch.sync.setup.save")
                if viewModel.isConfigured {
                    Button("Remove Endpoint", role: .destructive) {
                        viewModel.removeSetup()
                        dismiss()
                    }
                    .accessibilityIdentifier("watch.sync.setup.remove")
                }
            }
        }
        .navigationTitle("Endpoint")
        .onAppear {
            endpoint = viewModel.savedEndpoint
            token = viewModel.savedToken
        }
    }
}
