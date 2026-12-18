#if os(iOS)
import SwiftUI

/// Values the API endpoint editor hands back on Save.
struct APIEndpointDraft: Equatable {
    var name: String
    var endpointURLString: String
    /// Empty removes a stored token.
    var bearerToken: String?
}

/// Onboarding v2's "New API endpoint" sheet (E1), also used to edit a saved
/// endpoint from onboarding and from an automation's Output page. Saving is
/// allowed whether or not the connection test ran or passed; only a valid URL
/// is required. Edits apply to every automation that uses the endpoint.
struct GlassAPIEndpointEditorSheet: View {
    enum Mode: Equatable {
        case create
        case edit(name: String, endpointURLString: String, token: String, usedBy: [String])
    }

    let mode: Mode
    let onSave: (APIEndpointDraft) -> Bool
    var onDelete: (() -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @ScaledMetric(relativeTo: .body) private var introIconSize: CGFloat = 42
    /// Resolved here, not read from the environment: a sheet sits outside the
    /// presenter's `glassTheme()`, and the environment default is the dark palette.
    private var palette: GlassPalette {
        GlassPalette.resolved(colorScheme: colorScheme, reduceTransparency: reduceTransparency)
    }
    @State private var name: String
    @State private var endpoint: String
    @State private var token = ""
    @State private var showsToken = false
    @State private var testState: TestState = .idle
    @State private var saveError: String?
    @State private var confirmDelete = false
    @State private var watchSendState: WatchSendState = .idle
    @ObservedObject private var watchSender = WatchSyncPhoneSender.shared
    @FocusState private var focusedField: Field?

    private enum Field { case name, url, token }
    private enum TestState: Equatable {
        case idle, running
        case finished(Int)
        case failed(String)
    }
    private enum WatchSendState: Equatable {
        case idle, sending
        case finished(WatchSyncPhoneSender.Outcome)
    }

    init(mode: Mode, onSave: @escaping (APIEndpointDraft) -> Bool, onDelete: (() -> Void)? = nil) {
        self.mode = mode
        self.onSave = onSave
        self.onDelete = onDelete
        switch mode {
        case .create:
            _name = State(initialValue: String(localized: "My API"))
            _endpoint = State(initialValue: "")
        case .edit(let name, let url, let token, _):
            _name = State(initialValue: name)
            _endpoint = State(initialValue: url)
            _token = State(initialValue: token)
        }
    }

    private var isEditing: Bool { mode != .create }
    private var draftURL: URL? { APIExportSettings.supportedEndpointURL(from: endpoint) }

    private var urlProblem: String? {
        guard !endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        switch APIExportSettings.endpointProblem(for: endpoint) {
        case nil: return nil
        case .invalid: return String(localized: "Enter a valid HTTP or HTTPS URL")
        case .cleartextToInternetHost: return String(localized: "Use https:// — plain http:// only reaches local network addresses.")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: "chevron.left.forwardslash.chevron.right")
                            .glassScaledFont(17, weight: .semibold, relativeTo: .body)
                            .foregroundStyle(palette.coral)
                            .frame(width: introIconSize, height: introIconSize)
                            .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(palette.coral.opacity(0.12)))
                            .accessibilityHidden(true)
                        Text(introText)
                            .glassScaledFont(14, relativeTo: .subheadline)
                            .foregroundStyle(palette.sec)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    field(String(localized: "Name"), highlighted: focusedField == .name) {
                        TextField("", text: $name, prompt: prompt(String(localized: "My API")))
                            .textInputAutocapitalization(.words)
                            .focused($focusedField, equals: .name)
                            .submitLabel(.next)
                            .onSubmit { focusedField = .url }
                            .accessibilityIdentifier("apiEndpoint.name")
                    }

                    field(String(localized: "Endpoint URL"),
                          hint: urlProblem ?? String(localized: "Health.md sends only to this address. Use https://. Plain http:// works only on your local network."),
                          hintIsError: urlProblem != nil,
                          highlighted: focusedField == .url) {
                        TextField("", text: $endpoint, prompt: prompt("https://api.example.com/health"))
                            .glassScaledFont(14, design: .monospaced, relativeTo: .subheadline)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focusedField, equals: .url)
                            .submitLabel(.next)
                            .onSubmit { focusedField = .token }
                            .onChange(of: endpoint) { _, _ in testState = .idle; saveError = nil }
                            .accessibilityIdentifier("apiEndpoint.url")
                    }

                    field(String(localized: "Bearer token (optional)"),
                          hint: HostDevice.current.pick(
                              iPhone: String(localized: "Stored in the iPhone Keychain, never in your notes."),
                              iPad: String(localized: "Stored in the iPad Keychain, never in your notes.")
                          ),
                          highlighted: focusedField == .token) {
                        HStack(spacing: 0) {
                            Group {
                                if showsToken {
                                    TextField("", text: tokenBinding, prompt: prompt(tokenPlaceholder))
                                } else {
                                    SecureField("", text: tokenBinding, prompt: prompt(tokenPlaceholder))
                                }
                            }
                            .glassScaledFont(14, design: .monospaced, relativeTo: .subheadline)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focusedField, equals: .token)
                            .accessibilityIdentifier("apiEndpoint.token")
                            Button { showsToken.toggle() } label: {
                                Image(systemName: showsToken ? "eye.slash" : "eye")
                                    .foregroundStyle(palette.sec)
                                    .frame(width: GlassMetrics.touchTarget, height: GlassMetrics.touchTarget)
                            }
                            .buttonStyle(.plain)
                            // Full touch target, drawn into the field's own padding so the
                            // token box stays as tall as the other inputs.
                            .padding(.vertical, -10)
                            .padding(.trailing, -10)
                            .accessibilityLabel(showsToken ? String(localized: "Hide token") : String(localized: "Show token"))
                        }
                    }

                    testRow

                    if watchSender.isWatchAppInstalled {
                        watchRow
                    }

                    if isEditing, case .edit(_, _, _, let usedBy) = mode, !usedBy.isEmpty {
                        Text("Changes apply to \(usedBy.joined(separator: ", ")).")
                            .glassScaledFont(13, relativeTo: .footnote)
                            .foregroundStyle(palette.sec)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let saveError {
                        Text(saveError)
                            .glassScaledFont(13, relativeTo: .footnote)
                            .foregroundStyle(palette.coral)
                    }

                    if isEditing, onDelete != nil {
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Text("Delete endpoint")
                                .glassScaledFont(15, weight: .semibold, relativeTo: .subheadline)
                                .foregroundStyle(palette.coral)
                                .frame(maxWidth: .infinity, minHeight: GlassMetrics.touchTarget)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("apiEndpoint.delete")
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 4)
                .padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            // Pinned, so Save stays reachable above the keyboard.
            .safeAreaInset(edge: .bottom, spacing: 0) {
                OnboardingPillButton(
                    title: String(localized: "Save endpoint"),
                    isDisabled: draftURL == nil,
                    action: save
                )
                .accessibilityIdentifier("apiEndpoint.save")
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .background(palette.bg)
            }
            .confirmationDialog(
                String(localized: "Delete this endpoint?"),
                isPresented: $confirmDelete,
                titleVisibility: .visible
            ) {
                Button(String(localized: "Delete endpoint"), role: .destructive) {
                    onDelete?()
                    dismiss()
                }
            } message: {
                Text("Automations that use it stop sending until you choose another endpoint.")
            }
        }
        .background(palette.bg.ignoresSafeArea())
        .glassTheme()
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(GlassMetrics.sheetTopRadius)
        .onAppear {
            if mode == .create { focusedField = .url }
            watchSender.activate()
        }
    }

    /// E1's header: Cancel, then the title centred, both in palette colours so
    /// they read in light and dark (the system bar title did not).
    /// When Cancel and the title no longer fit on one line (large Dynamic Type), the title
    /// moves under Cancel instead of running into it.
    private var header: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                cancelButton
                Spacer(minLength: 0)
                headerTitle.fixedSize()
                Spacer(minLength: 0)
                // Balances Cancel so the title stays centred.
                cancelButton.hidden().accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                cancelButton
                headerTitle.fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 8)
    }

    private var headerTitle: some View {
        Text(isEditing ? String(localized: "Edit API endpoint") : String(localized: "New API endpoint"))
            .glassScaledFont(17, weight: .bold, relativeTo: .headline)
            .foregroundStyle(palette.text)
            .accessibilityAddTraits(.isHeader)
    }

    private var cancelButton: some View {
        Button(String(localized: "Cancel")) { dismiss() }
            .glassScaledFont(16, relativeTo: .callout)
            .foregroundStyle(palette.sec)
            .fixedSize()
            .frame(minWidth: GlassMetrics.touchTarget, minHeight: GlassMetrics.touchTarget)
            .buttonStyle(.plain)
    }

    private func prompt(_ text: String) -> Text {
        Text(verbatim: text).foregroundColor(palette.muted)
    }

    private var introText: String {
        String(localized: "Health.md sends one JSON payload per day with a POST. Saved endpoints can be reused by any automation.")
    }

    private var tokenPlaceholder: String { String(localized: "Optional bearer token") }

    private var tokenBinding: Binding<String> {
        Binding(get: { token }, set: { token = $0; testState = .idle })
    }

    @ViewBuilder private var testRow: some View {
        let (tint, text): (Color, String?) = {
            switch testState {
            case .idle: return (palette.text, nil)
            case .running: return (palette.sec, String(localized: "Testing…"))
            case .finished(let code) where (200..<400).contains(code):
                return (palette.ok, String(localized: "Connected · \(code) OK"))
            case .finished(let code):
                return (palette.coral, String(localized: "Server replied \(code). You can still save it."))
            case .failed(let message):
                return (palette.coral, String(localized: "Couldn’t connect: \(message). You can still save it."))
            }
        }()
        HStack(spacing: 12) {
            if let text {
                Text(verbatim: text)
                    .glassScaledFont(14, weight: .semibold, relativeTo: .subheadline)
                    .foregroundStyle(tint)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("apiEndpoint.testResult")
            } else {
                Text("Send an empty test request to check the URL.")
                    .glassScaledFont(14, relativeTo: .subheadline)
                    .foregroundStyle(palette.sec)
            }
            Spacer(minLength: 8)
            Button(action: testConnection) {
                Text(testState == .idle ? String(localized: "Test connection") : String(localized: "Test again"))
                    .glassScaledFont(14, weight: .semibold, relativeTo: .subheadline)
                    .foregroundStyle(palette.text)
                    .padding(.horizontal, 14)
                    .frame(minHeight: GlassMetrics.touchTarget)
                    .background(Capsule().fill(palette.glassStrong))
                    .overlay(Capsule().strokeBorder(palette.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(draftURL == nil || testState == .running)
            .opacity(draftURL == nil ? 0.45 : 1)
            .accessibilityIdentifier("apiEndpoint.test")
        }
        .padding(.leading, 14)
        .padding(.vertical, 6)
        .padding(.trailing, 6)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(tint == palette.text ? palette.glassStrong : tint.opacity(0.12)))
    }

    /// Gives Health.md on Apple Watch this URL and token for its own API Sync, which then
    /// uploads straight from the Watch without the iPhone.
    @ViewBuilder private var watchRow: some View {
        let (tint, text): (Color, String) = {
            switch watchSendState {
            case .idle:
                return (palette.sec, String(localized: "Let Apple Watch sync to this endpoint on its own. Open Health.md on Apple Watch first."))
            case .sending:
                return (palette.sec, String(localized: "Sending…"))
            case .finished(.sent):
                return (palette.ok, String(localized: "Sent. Use API Sync on Apple Watch to upload."))
            case .finished(.watchUnreachable):
                return (palette.coral, String(localized: "Open Health.md on Apple Watch, keep it nearby, then try again."))
            case .finished(.watchLocked):
                return (palette.coral, String(localized: "Unlock your Apple Watch, then try again."))
            case .finished(.watchAppNotInstalled):
                return (palette.coral, String(localized: "Health.md isn’t installed on a paired Apple Watch."))
            case .finished(.rejected), .finished(.failed):
                return (palette.coral, String(localized: "Apple Watch didn’t accept the endpoint. Try again."))
            }
        }()
        HStack(spacing: 12) {
            Text(verbatim: text)
                .glassScaledFont(14, relativeTo: .subheadline)
                .foregroundStyle(tint)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("apiEndpoint.sendToWatchResult")
            Spacer(minLength: 8)
            Button(action: sendToWatch) {
                Text(String(localized: "Send to Apple Watch"))
                    .glassScaledFont(14, weight: .semibold, relativeTo: .subheadline)
                    .foregroundStyle(palette.text)
                    .padding(.horizontal, 14)
                    .frame(minHeight: GlassMetrics.touchTarget)
                    .background(Capsule().fill(palette.glassStrong))
                    .overlay(Capsule().strokeBorder(palette.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(draftURL == nil || watchSendState == .sending)
            .opacity(draftURL == nil ? 0.45 : 1)
            .accessibilityIdentifier("apiEndpoint.sendToWatch")
        }
        .padding(.leading, 14)
        .padding(.vertical, 6)
        .padding(.trailing, 6)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(palette.glassStrong))
    }

    private func sendToWatch() {
        guard let url = draftURL else { return }
        watchSendState = .sending
        Task { @MainActor in
            watchSendState = .finished(await watchSender.send(endpoint: url.absoluteString, token: token))
        }
    }

    private func field<Content: View>(
        _ label: String,
        hint: String? = nil,
        hintIsError: Bool = false,
        highlighted: Bool = false,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label)
                .glassScaledFont(13, weight: .semibold, relativeTo: .footnote)
                .foregroundStyle(palette.sec)
            content()
                .glassScaledFont(16, relativeTo: .callout)
                .glassInputChrome(isFocused: highlighted)
            if let hint {
                Text(verbatim: hint)
                    .glassScaledFont(12, relativeTo: .caption)
                    .foregroundStyle(hintIsError ? palette.coral : palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func testConnection() {
        guard let url = draftURL else { return }
        let destination = APIExportDestinationSnapshot(
            endpointURL: url,
            authorizationHeaderValue: APIEndpointConnectionTester.authorizationHeaderValue(for: token),
            displayName: url.host ?? url.absoluteString,
            redactedEndpointDescription: APIExportSettings.redactedEndpointDescription(for: url.absoluteString)
        )
        testState = .running
        Task { @MainActor in
            do {
                testState = .finished(try await APIEndpointConnectionTester().statusCode(for: destination))
            } catch {
                testState = .failed(error.localizedDescription)
            }
        }
    }

    private func save() {
        guard let url = draftURL else { return }
        let draft = APIEndpointDraft(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            endpointURLString: url.absoluteString,
            bearerToken: token
        )
        if onSave(draft) {
            dismiss()
        } else {
            saveError = String(localized: "Another saved endpoint already uses this URL.")
        }
    }
}
#endif
