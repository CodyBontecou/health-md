#if os(iOS)
import SwiftUI

/// OutputG: where an automation writes, how files are named, and what happens to a file
/// that already exists. New destinations reuse the profile editor's forms. A pushed page
/// that saves as it changes.
struct GlassOutputScreen: View {
    /// Everything this page saves, compared as one value for autosave.
    private struct Draft: Equatable {
        var target: ExportTargetSelection
        var folderVaultID: UUID?
        var apiEndpointID: UUID?
        var googleDriveDestinationID: UUID?
        // Connection/store changes must also trigger autosave validation.
        var googleDriveBindingIsValid: Bool
        var gatewayID: UUID?
        var settings: ExportSettingsSnapshot
    }

    @ObservedObject var coordinator: ExportProfileCoordinator
    @ObservedObject private var destinationStore: ProfileDestinationStore
    let profile: ExportProfile
    @ObservedObject private var googleDriveDestinationStore: GoogleDriveDestinationStore
    @StateObject private var googleDriveConnectionManager: GoogleDriveConnectionManager

    @Environment(\.glassPalette) private var palette
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var target: ExportTargetSelection
    @State private var folderVaultID: UUID?
    @State private var apiEndpointID: UUID?
    @State private var googleDriveDestinationID: UUID?
    @State private var gatewayID: UUID?
    @State private var draft: ExportSettingsSnapshot
    @State private var showFolderImporter = false
    @State private var endpointEditor: EndpointEditorRequest?
    @State private var showGatewayForm = false
    @State private var showGoogleDrivePrivacyDisclosure = false
    @State private var driveAuthorizationRequestID: UUID?
    @State private var driveConnectionError: String?
    @State private var connectingDrive = false
    @State private var showResetConfiguration = false
    @ObservedObject private var myselfConnections = MyselfMdConnectionStore.shared
    @ObservedObject private var purchaseManager = PurchaseManager.shared
    @Environment(\.openURL) private var openURL
    @State private var showMyselfMdConnect = false
    @State private var showMyselfMdPaywall = false
    /// Where the automation goes if "Stop sending to myself.md" is confirmed.
    @State private var myselfMdStopTarget: ExportTargetSelection?
    /// The destination to return to when the first-time sign-in is cancelled.
    @State private var targetBeforeMyselfMd: ExportTargetSelection = .localIPhoneFolder
    /// Set while the screen itself moves the selection, so onChange ignores it.
    @State private var isRevertingTarget = false

    /// Which endpoint the shared editor sheet is creating or editing.
    private struct EndpointEditorRequest: Identifiable {
        let id = UUID()
        let endpointID: UUID?
    }

    init(coordinator: ExportProfileCoordinator, profile: ExportProfile) {
        self.coordinator = coordinator
        _destinationStore = ObservedObject(wrappedValue: coordinator.destinationStore)
        self.profile = profile
        _googleDriveDestinationStore = ObservedObject(wrappedValue: coordinator.googleDriveDestinationStore)
        _googleDriveConnectionManager = StateObject(wrappedValue: GoogleDriveConnectionManager(
            destinationStore: coordinator.googleDriveDestinationStore
        ))
        _googleDriveDestinationID = State(initialValue: profile.googleDriveDestinationID)
        _target = State(initialValue: profile.target)
        _folderVaultID = State(initialValue: profile.folderVaultID)
        _apiEndpointID = State(initialValue: profile.apiEndpointID)
        _gatewayID = State(initialValue: coordinator.destinationStore.agentDataGatewayBinding(profileID: profile.id))
        _draft = State(initialValue: profile.settings)
    }

    var body: some View {
        attachModifiers(to: page)
    }

    private var page: some View {
        GlassSettingsPage(title: String(localized: "Output")) {
            GlassSectionLabel(title: String(localized: "Where"))
            GlassPanel {
                GlassMenuRow(
                    title: String(localized: "Destination"),
                    selection: $target,
                    options: [.localIPhoneFolder, .connectedMac, .apiEndpoint, .googleDrive, .agentDataGateway, .myselfMd],
                    label: targetLabel,
                    identifier: "glass.output.destination"
                )
                destinationBinding
                if target != .myselfMd {
                    fileRows
                }
            }
            if target == .myselfMd {
                GlassMyselfMdOutputSection(
                    profileID: profile.id,
                    connections: myselfConnections,
                    onSignIn: { showMyselfMdConnect = true },
                    onStopSending: { myselfMdStopTarget = .localIPhoneFolder }
                )
            } else {
                fileSettings
            }
            resetPanel
        }
    }

    @ViewBuilder private var fileRows: some View {
                ForEach(GlassOutputField.allCases) { field in
                    let value = field.value(in: draft)
                    GlassValueLinkRow(
                        title: field.title,
                        value: value ?? field.emptyValue,
                        monospaced: value != nil,
                        isPlaceholder: value == nil,
                        identifier: field.identifier,
                        showsDivider: true
                    ) {
                        GlassOutputFieldPage(field: field, draft: $draft)
                    }
                }
                GlassRowDivider()
                GlassToggleRow(
                    title: String(localized: "Format folders"),
                    isOn: $draft.organizeFormatsIntoFolders
                )
    }

    @ViewBuilder private var fileSettings: some View {
            if let driveBannerReason {
                GlassBanner(title: driveBannerReason, systemImage: "exclamationmark.triangle", tone: .warning)
            }

            GlassPanel {
                VStack(alignment: .leading, spacing: 8) {
                    Text("When a file exists").glassFont(.body).foregroundStyle(palette.text)
                    GlassSegmentedControl(
                        segments: WriteMode.allCases.map { .init(value: $0, title: $0.localizedDisplayName) },
                        selection: $draft.writeMode
                    )
                    Text("Overwrite replaces the file. Append adds to the end. Update merges new values and keeps your edits.")
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .padding(.vertical, 12)
            }

            GlassPanel { GlassPathPreview(paths: draft.glassPreviewPaths) }
            Text("Format folders are off by default so existing plugins and shortcuts keep working.")
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .padding(.horizontal, 4)

            if !overlappingNames.isEmpty {
                let names = overlappingNames.joined(separator: ", ")
                GlassBanner(
                    title: String(localized: "Overlaps \(names): later runs overwrite earlier ones. Choose a different folder or filename template to keep them separate."),
                    systemImage: "exclamationmark.triangle",
                    tone: .warning
                )
            }
            if let invalidReason, driveInvalidReason == nil {
                GlassBanner(title: invalidReason, systemImage: "exclamationmark.triangle", tone: .warning)
            }
    }

    private var resetPanel: some View {
            // 3.5 parity: return this automation's export settings to their defaults.
            GlassPanel {
                Button(role: .destructive) {
                    configurationProtection.performConfigurationChange { showResetConfiguration = true }
                } label: {
                    GlassRow(title: String(localized: "Reset Export Configuration")) {
                        Image(systemName: "arrow.counterclockwise")
                            .foregroundStyle(palette.coral)
                            .accessibilityHidden(true)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("glass.output.resetConfiguration")
            }
    }

    /// The page's sheets, dialogs and autosave, kept apart from its rows.
    @ViewBuilder private func attachModifiers<Content: View>(to content: Content) -> some View {
        content
        .confirmationDialog(
            String(localized: "Reset export configuration?"),
            isPresented: $showResetConfiguration,
            titleVisibility: .visible
        ) {
            Button(String(localized: "Reset to Defaults"), role: .destructive) {
                configurationProtection.performConfigurationChange {
                    draft = draft.resettingExportConfiguration()
                }
            }
            .accessibilityIdentifier("glass.output.resetConfiguration.confirm")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text("Formats, metrics, file names, format customization, entries and daily notes return to their defaults for this automation. Its destination, subfolder and schedule stay the same.")
        }
        .glassAutosave(
            currentDraft,
            isValid: invalidReason == nil,
            invalidReason: invalidReason ?? "",
            revert: restore,
            save: save
        )
        .onAppear { refreshDriveReadiness() }
        .onChange(of: googleDriveDestinationID) { _, _ in refreshDriveReadiness() }
        .onChange(of: googleDriveDestinationStore.destinations) { _, _ in refreshDriveReadiness() }
        .onChange(of: target) { _, _ in
            driveConnectionError = nil
            driveAuthorizationRequestID = nil
        }
        .confirmationDialog(
            GoogleDrivePrivacyDisclosure.title,
            isPresented: $showGoogleDrivePrivacyDisclosure,
            titleVisibility: .visible
        ) {
            Button(GoogleDrivePrivacyDisclosure.confirm) {
                configurationProtection.performConfigurationChange {
                    driveAuthorizationRequestID = UUID()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(GoogleDrivePrivacyDisclosure.message)
        }
        .task(id: driveAuthorizationRequestID) {
            guard driveAuthorizationRequestID != nil else { return }
            await connectGoogleDrive()
        }
        .sheet(isPresented: $showFolderImporter) {
            FolderPicker { url in
                configurationProtection.performConfigurationChange {
                    if let id = coordinator.importFolderSelection(url) { folderVaultID = id }
                }
            }
        }
        .sheet(item: $endpointEditor) { request in
            endpointEditorSheet(for: request.endpointID)
        }
        .sheet(isPresented: $showGatewayForm) {
            ExportProfileGatewayFormSheet { name, url in
                configurationProtection.performConfigurationChange {
                    if let id = coordinator.importAgentDataGatewaySelection(name: name, endpointURLString: url) {
                        gatewayID = id
                    }
                }
            }
        }
        .onChange(of: target) { oldValue, newValue in handleTargetChange(from: oldValue, to: newValue) }
        .sheet(isPresented: $showMyselfMdConnect, onDismiss: {
            // A first-time sign-in that didn't finish leaves the old destination.
            if target == .myselfMd, myselfConnections.record(profileID: profile.id) == nil {
                moveTarget(to: targetBeforeMyselfMd)
            }
        }) {
            GlassMyselfMdConnectSheet(
                profileID: profile.id,
                profileName: coordinator.profileStore.profile(id: profile.id)?.name ?? profile.name,
                scheduleDescription: String(localized: "Health.md automation"),
                historyRange: .none,
                // The destination was held unsaved while it had no connection.
                onConnected: { _ in save(currentDraft) }
            )
        }
        .sheet(isPresented: $showMyselfMdPaywall) {
            PaywallView(context: .schedule, profileCoordinator: coordinator)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .confirmationDialog(
            String(localized: "Stop sending to Health.md Cloud?"),
            isPresented: Binding(
                get: { myselfMdStopTarget != nil },
                set: { if !$0 { myselfMdStopTarget = nil } }
            ),
            titleVisibility: .visible,
            presenting: myselfMdStopTarget
        ) { next in
            Button(String(localized: "Stop sending"), role: .destructive) { stopSendingToMyselfMd(then: next) }
                .accessibilityIdentifier("glass.output.myselfmd.stop.confirm")
            Button(String(localized: "Open Apps and storage")) { openURL(MyselfMdService.appsAndStorageURL) }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { next in
            Text("This automation goes back to \(targetTitle(next)). Your other automations keep running.\n\nData already in Health.md Cloud stays there. To delete it, use Apps and storage on Health.md Cloud.")
        }
    }

    // MARK: myself.md

    private var hasPaidAccess: Bool { purchaseManager.isUnlocked || TestMode.purchaseUnlocked }

    private func targetLabel(_ value: ExportTargetSelection) -> String {
        if value == .myselfMd && !hasPaidAccess && target != .myselfMd {
            return String(localized: "Health.md Cloud · Needs a subscription", comment: "Destination menu item locked for free users")
        }
        return targetTitle(value)
    }

    /// Moves the menu selection without treating it as the person's choice.
    private func moveTarget(to value: ExportTargetSelection) {
        guard target != value else { return }
        isRevertingTarget = true
        target = value
    }

    private func handleTargetChange(from oldValue: ExportTargetSelection, to newValue: ExportTargetSelection) {
        if isRevertingTarget {
            isRevertingTarget = false
            return
        }
        if newValue == .myselfMd {
            guard hasPaidAccess else {
                // Free users: the item is locked and opens today's paywall unchanged.
                moveTarget(to: oldValue)
                showMyselfMdPaywall = true
                return
            }
            targetBeforeMyselfMd = oldValue
            if myselfConnections.record(profileID: profile.id) == nil {
                showMyselfMdConnect = true
            }
        } else if oldValue == .myselfMd, myselfConnections.record(profileID: profile.id) != nil {
            // Leaving myself.md stops its uploads: confirm first.
            moveTarget(to: .myselfMd)
            myselfMdStopTarget = newValue
        }
    }

    private func stopSendingToMyselfMd(then next: ExportTargetSelection) {
        let profileID = profile.id
        let connector = MyselfMdConnector()
        Task { await connector.disconnect(profileID: profileID) }
        moveTarget(to: next)
    }

    @ViewBuilder private var destinationBinding: some View {
        switch target {
        case .localIPhoneFolder:
            GlassMenuRow(
                title: String(localized: "Folder"),
                selection: $folderVaultID,
                options: [nil] + destinationStore.vaults.map { Optional($0.id) },
                label: { id in
                    destinationStore.vaults.first { $0.id == id }?.name
                        ?? String(localized: "Folder from Settings")
                },
                showsDivider: true
            )
            GlassRowDivider()
            addRow(String(localized: "Choose New Folder…")) { showFolderImporter = true }
        case .googleDrive:
            GlassMenuRow(
                title: String(localized: "Drive folder"),
                selection: $googleDriveDestinationID,
                options: [nil] + googleDriveDestinationStore.destinations.map { Optional($0.id) },
                label: { id in
                    googleDriveDestinationStore.destination(id: id)?.folderLabel
                        ?? String(localized: "Not chosen")
                },
                identifier: "glass.output.googleDriveFolder",
                showsDivider: true
            )
            GlassRowDivider()
            VStack(alignment: .leading, spacing: 8) {
                GoogleDriveConnectionButton(
                    title: googleDriveDestinationID == nil ? "Connect & Choose Folder…" : "Reconnect or Change Folder…",
                    isBusy: connectingDrive
                ) {
                    // While Google's sign-in is open the button shows progress, not a greyed copy.
                    guard !connectingDrive else { return }
                    showGoogleDrivePrivacyDisclosure = true
                }
                .disabled(googleDriveConnectionManager.readiness == .configurationMissing)
                .accessibilityIdentifier("glass.output.connectGoogleDrive")
                Text(GoogleDriveConnectionButton.pickerHint)
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.sec)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("glass.output.googleDrivePickerHint")
            }
            .padding(GlassMetrics.panelPadding)
        case .apiEndpoint:
            ForEach(destinationStore.apiEndpoints) { endpoint in
                GlassRowDivider()
                savedEndpointRow(endpoint)
            }
            GlassRowDivider()
            addRow(String(localized: "New endpoint")) { endpointEditor = EndpointEditorRequest(endpointID: nil) }
        case .agentDataGateway:
            GlassMenuRow(
                title: String(localized: "Gateway"),
                selection: $gatewayID,
                options: [nil] + destinationStore.agentDataGateways.map { Optional($0.id) },
                label: { id in
                    destinationStore.agentDataGateways.first { $0.id == id }?.name
                        ?? String(localized: "Gateway from Settings")
                },
                showsDivider: true
            )
            GlassRowDivider()
            addRow(String(localized: "Add Gateway…")) { showGatewayForm = true }
        case .connectedMac, .myselfMd:
            EmptyView()
        }
    }

    /// One saved endpoint: tap to send this automation there; the visible edit
    /// button opens the shared editor, whose changes apply to every automation.
    private func savedEndpointRow(_ endpoint: SavedAPIEndpoint) -> some View {
        let isOn = apiEndpointID == endpoint.id
        let users = coordinator.profileNames(usingAPIEndpoint: endpoint.id)
        return HStack(spacing: 12) {
            Button { apiEndpointID = endpoint.id } label: {
                HStack(spacing: 12) {
                    Image(systemName: isOn ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 22))
                        .foregroundStyle(isOn ? palette.accent : palette.track)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: endpoint.name).glassFont(.body).foregroundStyle(palette.text)
                        Text(verbatim: Self.shortURL(endpoint.endpointURLString))
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(palette.sec)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(users.isEmpty
                             ? String(localized: "Not used yet")
                             : String(localized: "Used by \(users.joined(separator: ", "))"))
                            .glassFont(.rowSubtitle)
                            .foregroundStyle(users.isEmpty ? palette.muted : palette.ok)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 8)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("glass.output.endpoint.\(endpoint.name)")

            Button {
                configurationProtection.performConfigurationChange {
                    endpointEditor = EndpointEditorRequest(endpointID: endpoint.id)
                }
            } label: {
                Image(systemName: "pencil")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(width: GlassMetrics.touchTarget, height: GlassMetrics.touchTarget)
                    .background(Circle().fill(palette.tint))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Edit \(endpoint.name)"))
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 10)
    }

    @ViewBuilder private func endpointEditorSheet(for endpointID: UUID?) -> some View {
        if let endpointID, let endpoint = destinationStore.apiEndpoint(id: endpointID),
           endpointID == ClinicManagedProfile.managedEndpointID(coordinator: coordinator),
           let clinic = ClinicManagedProfile.managingClinic(forEndpoint: endpoint.endpointURLString) {
            // The clinic-managed endpoint is never edited or deleted here.
            ClinicManagedEndpointView(clinicName: clinic, endpoint: endpoint.endpointURLString, presentedAsSheet: true)
        } else if let endpointID, let endpoint = destinationStore.apiEndpoint(id: endpointID) {
            GlassAPIEndpointEditorSheet(
                mode: .edit(
                    name: endpoint.name,
                    endpointURLString: endpoint.endpointURLString,
                    token: destinationStore.token(for: endpoint.id) ?? "",
                    usedBy: coordinator.profileNames(usingAPIEndpoint: endpoint.id)
                ),
                onSave: { draft in
                    coordinator.saveAPIEndpoint(
                        editingID: endpoint.id,
                        name: draft.name,
                        endpointURLString: draft.endpointURLString,
                        bearerToken: draft.bearerToken
                    ) != nil
                },
                onDelete: {
                    coordinator.deleteAPIEndpoint(id: endpoint.id)
                    if apiEndpointID == endpoint.id { apiEndpointID = nil }
                }
            )
        } else {
            GlassAPIEndpointEditorSheet(mode: .create) { draft in
                guard let id = coordinator.saveAPIEndpoint(
                    editingID: nil,
                    name: draft.name,
                    endpointURLString: draft.endpointURLString,
                    bearerToken: draft.bearerToken
                ) else { return false }
                apiEndpointID = id
                return true
            }
        }
    }

    static func shortURL(_ urlString: String) -> String {
        guard let url = URL(string: urlString), let host = url.host else { return urlString }
        let path = url.path == "/" ? "" : url.path
        return host + path
    }

        private func addRow(_ title: String, systemImage: String = "plus", action: @escaping () -> Void) -> some View {
        Button {
            configurationProtection.performConfigurationChange(action)
        } label: {
            GlassRow(title: title) { Image(systemName: systemImage).foregroundStyle(palette.accent) }
        }
        .buttonStyle(.plain)
    }

    private func targetTitle(_ target: ExportTargetSelection) -> String {
        switch target {
        case .localIPhoneFolder: return HostDevice.current.vaultTitle
        case .connectedMac: return String(localized: "Connected Mac")
        case .googleDrive: return "Google Drive"
        case .apiEndpoint: return String(localized: "API Endpoint")
        case .agentDataGateway: return String(localized: "Agent Data gateway")
        case .myselfMd: return ExportTargetSelection.myselfMd.title
        }
    }

    /// A Drive problem worth a banner under the panel. A folder not chosen yet is not one:
    /// the Drive folder row already says so.
    private var driveBannerReason: String? {
        if let driveConnectionError { return driveConnectionError }
        guard target == .googleDrive else { return nil }
        let configurationMissing = googleDriveConnectionManager.readiness == .configurationMissing
        guard googleDriveDestinationID != nil || configurationMissing else { return nil }
        return driveInvalidReason
    }

    private var driveInvalidReason: String? {
        guard target == .googleDrive else { return nil }
        return GoogleDriveProfileBindingValidation.invalidReason(
            destination: googleDriveDestinationStore.destination(id: googleDriveDestinationID),
            readiness: googleDriveConnectionManager.readiness
        )
    }

    private var invalidReason: String? {
        if target == .myselfMd {
            return myselfConnections.record(profileID: profile.id) == nil
                ? String(localized: "Connect to Health.md Cloud to send this automation there.")
                : nil
        }
        return driveInvalidReason ?? AutomationOutputPathValidation.invalidReason(
            folders: [draft.healthSubfolder ?? "", draft.folderStructure],
            filename: draft.filenamePrefix + draft.filenameFormat
        )
    }

    private func refreshDriveReadiness() {
        googleDriveConnectionManager.refreshReadiness(destinationID: googleDriveDestinationID)
    }

    @MainActor private func connectGoogleDrive() async {
        guard configurationProtection.performConfigurationChange({}) else { return }
        connectingDrive = true
        defer { connectingDrive = false }
        do {
            let destination = try await googleDriveConnectionManager.connect(
                replacing: googleDriveDestinationID,
                commitAllowed: { configurationProtection.performConfigurationChange({}) }
            )
            try Task.checkCancellation()
            configurationProtection.performConfigurationChange {
                googleDriveDestinationID = destination.id
                driveConnectionError = nil
            }
        } catch is CancellationError {
            driveConnectionError = nil
        } catch {
            driveConnectionError = (error as? GoogleDriveError)?.errorDescription
                ?? GoogleDriveError(.reauthorizationRequired).errorDescription
        }
    }

    private var overlappingNames: [String] {
        coordinator.overlapPreviewNames(
            target: target,
            folderVaultID: folderVaultID,
            googleDriveDestinationID: googleDriveDestinationID,
            settings: draft,
            editingProfileID: profile.id
        )
    }

    private var currentDraft: Draft {
        Draft(
            target: target,
            folderVaultID: folderVaultID,
            apiEndpointID: apiEndpointID,
            googleDriveDestinationID: googleDriveDestinationID,
            googleDriveBindingIsValid: target != .googleDrive || driveInvalidReason == nil,
            gatewayID: gatewayID,
            settings: draft
        )
    }

    private func restore(_ saved: Draft) {
        target = saved.target
        folderVaultID = saved.folderVaultID
        apiEndpointID = saved.apiEndpointID
        googleDriveDestinationID = saved.googleDriveDestinationID
        gatewayID = saved.gatewayID
        draft = saved.settings
    }

    private func save(_ value: Draft) {
        if value.target == .googleDrive {
            googleDriveConnectionManager.refreshReadiness(destinationID: value.googleDriveDestinationID)
            guard GoogleDriveProfileBindingValidation.invalidReason(
                destination: googleDriveDestinationStore.destination(id: value.googleDriveDestinationID),
                readiness: googleDriveConnectionManager.readiness
            ) == nil else { return }
        }
        let name = coordinator.profileStore.profile(id: profile.id)?.name ?? profile.name
        _ = coordinator.updateProfile(
            id: profile.id,
            name: name,
            target: value.target,
            folderVaultID: value.target == .localIPhoneFolder ? value.folderVaultID : nil,
            apiEndpointID: value.target == .apiEndpoint ? value.apiEndpointID : nil,
            googleDriveDestinationID: value.target == .googleDrive ? value.googleDriveDestinationID : nil,
            agentDataGatewayID: value.target == .agentDataGateway ? value.gatewayID : nil,
            settings: value.settings
        )
    }
}
/// The path settings OutputG lists as rows; each opens its own edit page.
enum GlassOutputField: String, CaseIterable, Identifiable {
    case subfolder, folderStructure, filename, filenamePrefix

    var id: String { rawValue }

    static let dateTokens = ["{date}", "{year}", "{month}", "{day}", "{weekday}", "{monthName}", "{quarter}", "{week}", "{weekYear}"]

    var title: String {
        switch self {
        case .subfolder: return String(localized: "Subfolder")
        case .folderStructure: return String(localized: "Folder organization")
        case .filename: return String(localized: "Filename")
        case .filenamePrefix: return String(localized: "Filename prefix")
        }
    }

    /// What the row shows when the setting is empty, and the field's placeholder.
    var emptyValue: String {
        switch self {
        case .folderStructure: return String(localized: "Flat")
        case .subfolder, .filename, .filenamePrefix: return String(localized: "None")
        }
    }

    var footer: String {
        switch self {
        case .subfolder:
            return String(localized: "A folder inside the destination for this automation's files. Leave it empty to write at the top level.")
        case .folderStructure:
            return String(localized: "Date folders inside the subfolder. Leave it empty to keep every file in one folder.")
        case .filename:
            return String(localized: "Each file's name, without its extension. Tokens become the export's date.")
        case .filenamePrefix:
            return String(localized: "Added to the start of every filename.")
        }
    }

    var tokens: [String] {
        switch self {
        case .folderStructure, .filename: return Self.dateTokens
        case .subfolder, .filenamePrefix: return []
        }
    }

    var identifier: String { "glass.output.\(rawValue)" }

    /// The stored text, or nil when empty.
    func value(in settings: ExportSettingsSnapshot) -> String? {
        let text: String
        switch self {
        case .subfolder: text = settings.healthSubfolder ?? ""
        case .folderStructure: text = settings.folderStructure
        case .filename: text = settings.filenameFormat
        case .filenamePrefix: text = settings.filenamePrefix
        }
        return text.isEmpty ? nil : text
    }

    /// Writes the field the way the exporter reads it: an empty subfolder is none, and the
    /// prefix goes through the exporter's sanitiser so invalid characters never get stored.
    func set(_ text: String, in settings: inout ExportSettingsSnapshot) {
        switch self {
        case .subfolder: settings.healthSubfolder = text.isEmpty ? nil : text
        case .folderStructure: settings.folderStructure = text
        case .filename: settings.filenameFormat = text
        case .filenamePrefix: settings.filenamePrefix = AdvancedExportSettings.sanitizedFilenamePrefix(text)
        }
    }
}

/// Edits one Output path setting: a real input, its tokens, presets where they exist, and
/// the paths it produces. It edits the Output page's draft, whose autosave stores the change
/// (and refuses an invalid one) when this page goes away.
struct GlassOutputFieldPage: View {
    let field: GlassOutputField
    @Binding var draft: ExportSettingsSnapshot
    @Environment(\.glassPalette) private var palette

    var body: some View {
        GlassSettingsPage(title: field.title) {
            VStack(alignment: .leading, spacing: 8) {
                GlassPanel {
                    GlassTemplateField(
                        title: field.title,
                        text: text,
                        tokens: field.tokens,
                        placeholder: field.emptyValue,
                        identifier: "glass.output.field",
                        showsTitle: false
                    )
                }
                Text(field.footer)
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.sec)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }

            if field == .folderStructure {
                GlassSectionLabel(title: String(localized: "Presets"))
                GlassPanel {
                    presetRow(String(localized: "Flat"), template: "")
                    GlassRowDivider()
                    presetRow(String(localized: "By Year and Week"), template: ISOWeekDateTokens.folderTemplate)
                }
            }

            if let reason = AutomationOutputPathValidation.invalidReason(
                folders: [draft.healthSubfolder ?? "", draft.folderStructure],
                filename: draft.filenamePrefix + draft.filenameFormat
            ) {
                GlassBanner(title: reason, systemImage: "exclamationmark.triangle", tone: .warning)
            }

            GlassPanel { GlassPathPreview(paths: draft.glassPreviewPaths) }
        }
    }

    private var text: Binding<String> {
        Binding(
            get: { field.value(in: draft) ?? "" },
            set: { field.set($0, in: &draft) }
        )
    }

    private func presetRow(_ title: String, template: String) -> some View {
        let isOn = draft.folderStructure == template
        return Button { draft.folderStructure = template } label: {
            GlassRow(title: title) {
                if isOn {
                    Image(systemName: "checkmark")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
    }
}
#endif
