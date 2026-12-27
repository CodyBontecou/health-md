import SwiftUI
import UIKit
import Combine
import os.log

// MARK: - Export Tab View
// Single scrollable home for all iOS export configuration plus the export action.

private struct ExportSizeEstimateConfiguration: Equatable {
    let startDate: Date
    let endDate: Date
    let target: ExportTargetSelection
    let formats: Set<ExportFormat>
    let metricIDs: Set<String>
    let formatCustomization: FormatCustomizationSnapshot
    let includesLosslessRecords: Bool
    let includesIndividualEntries: Bool
    let updatesDailyNotes: Bool
    let dailyNotesOnly: Bool
    let summaryOnly: Bool
    let archiveMode: Bool
    let includesDataDictionary: Bool
    let rollupPeriods: [HealthRollupPeriod]
}

struct ExportTabView: View {
    private static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "ExportPreview")

    @ObservedObject var healthKitManager: HealthKitManager
    @ObservedObject var vaultManager: VaultManager
    @ObservedObject var syncService: SyncService
    @ObservedObject var advancedSettings: AdvancedExportSettings
    @ObservedObject var apiExportSettings: APIExportSettings
    @ObservedObject var agentDataGatewaySettings: AgentDataGatewaySettings
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    let externalIntegrations: ExternalIntegrationDailyRecordProviding?
    @Binding var exportTargetSelection: ExportTargetSelection
    @Binding var startDate: Date
    @Binding var endDate: Date
    @Binding var dateRangePreset: ExportDateRangePreset
    @Binding var isExporting: Bool
    @Binding var exportStatusMessage: String
    @Binding var showFolderPicker: Bool
    @Binding var presentFirstExportPreview: Bool
    /// Fired whenever the export-preview sheet closes. ContentView uses this
    /// to surface the one-time post-onboarding paywall after the first real
    /// export preview — the value moment — instead of blocking onboarding.
    var onFirstExportPreviewDismissed: (() -> Void)? = nil
    let canExport: Bool
    let onExportTapped: () -> Void
    let historyProfileStore: ExportProfileStore?
    let executionHistoryAssessment: HealthHistoryAssessment?
    let isAssessingHistory: Bool
    /// All Time is still finding its readable range; the history check hasn't begun.
    var isDiscoveringExportRange: Bool = false
    /// The scope the execution assessment was captured for (resolved All Time dates).
    var executionHistoryScope: HealthHistoryScope? = nil
    let onContinueWithoutHistoryVerification: () -> Void
    let onCancelHistoryVerification: () -> Void

    @State private var historyAssessment: HealthHistoryAssessment?
    @State private var historyRefreshID = UUID()
    @State private var historyProfileID: UUID?
    @State private var historyCoordinator = HealthHistoryAssessmentCoordinator()
    @State private var historyPreviewWorker = HealthHistoryAssessmentWorker()
    @Environment(\.scenePhase) private var scenePhase

    @ObservedObject private var purchaseManager = PurchaseManager.shared
    @ObservedObject private var clinicSponsorship = ClinicSponsorshipManager.shared
    @State private var showHealthPermissionsGuide = false
    @State private var showPreviewRequirementsPrompt = false
    @State private var showFilenameEditor = false
    @State private var showFolderStructureEditor = false
    @State private var showSubfolderEditor = false
    @State private var showPreview = false
    @State private var showRollupHelp = false
    @State private var showFormatHelp = false
    @State private var showAPIEndpointSettings = false
    @State private var showAgentDataGatewaySettings = false
    @State private var previewSizeEstimate: ExportPreviewSizeEstimate?
    @State private var previewSizeEstimateConfiguration: ExportSizeEstimateConfiguration?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var usesAccessibilityLayout: Bool {
        dynamicTypeSize.isAccessibilitySize
    }

    private var previewExternalRecordFetcher: APIEndpointExportRunner.ExternalDailyRecordFetcher? {
        guard ConnectedAppsFeature.isEnabled,
              let externalIntegrations,
              externalIntegrations.connectedProviderCount > 0 else {
            return nil
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = advancedSettings.exportTimeZoneOverride ?? .current
        return { date in
            await externalIntegrations.fetchDailyRecords(for: date, calendar: calendar)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            GeometryReader { viewport in
            SchedulingExportScroll(showsFooter: !isExporting) {
                VStack(spacing: Spacing.md) {
                    heroHeader(availableWidth: viewport.size.width)
                    #if DEBUG
                    if TestMode.isUITesting {
                        // Synthetic journey diagnostics only, not a production
                        // permission/capture status or bypass of any export guard.
                        Text(exportStatusMessage)
                            .font(.caption)
                            .accessibilityIdentifier("export.synthetic.statusMessage")
                    }
                    #endif
                    exportSections(availableWidth: viewport.size.width)
                    resetButton
                        .configurationChangesProtected()
                }
                .padding(.horizontal, Spacing.md)
                .padding(.top, Spacing.md)
                .padding(.bottom, Spacing.lg)
            } footer: {
                floatingExportBar
                    .zIndex(1)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
            .toolbar(.hidden, for: .navigationBar)
            .onChange(of: exportStatusMessage) { oldValue, newValue in
                if !newValue.isEmpty && newValue != oldValue {
                    UIAccessibility.post(notification: .announcement, argument: newValue)
                }
            }
            #if DEBUG
            .onAppear {
                guard MarketingCapture.pendingAdvancedSubscreen == .exportPreview else { return }
                MarketingCapture.pendingAdvancedSubscreen = nil
                showPreview = true
            }
            .onReceive(NotificationCenter.default.publisher(for: MarketingCapture.dismissSheetNotification)) { _ in
                showPreview = false
            }
            .onReceive(NotificationCenter.default.publisher(for: MarketingCapture.scrollExportNotification)) { notification in
                guard let anchor = notification.object as? String else { return }
                proxy.scrollTo(anchor, anchor: .top)
            }
            #endif
            }
            }
        }
        // SwiftUI owns the logical waiter; the parent-owned worker retains the
        // physical provider slot through cancellation until the provider returns.
        .alert("Preview range unavailable", isPresented: Binding(
            get: { previewRangeError != nil }, set: { if !$0 { previewRangeError = nil } }
        )) { Button("OK", role: .cancel) { previewRangeError = nil } } message: {
            Text(previewRangeError ?? "")
        }
        .onDisappear {
            previewActionRevision = UUID()
            isResolvingPreviewRange = false
        }
        .modifier(AllTimeDisplayRangeResolution(
            request: dateRangePreset == .allTime ? previewRangeRequest : nil,
            healthKitManager: healthKitManager,
            resolved: $allTimeDisplayRange))
        .task(id: historyPreviewRequest) { await refreshHistoryAssessment() }
        .onChange(of: dateRangePreset) { _, _ in invalidateHistoryPreview() }
        .onChange(of: startDate) { _, _ in invalidateHistoryPreview() }
        .onChange(of: endDate) { _, _ in invalidateHistoryPreview() }
        .onReceive(advancedSettings.objectWillChange) { _ in invalidateHistoryPreview() }
        .onReceive(healthKitManager.objectWillChange) { _ in invalidateHistoryPreview() }
        .onReceive(historyProfileStore?.$activeProfileID.eraseToAnyPublisher() ?? Just<UUID?>(nil).eraseToAnyPublisher()) { id in
            guard historyProfileID != id else { return }
            historyProfileID = id
            invalidateHistoryPreview()
        }
        .onChange(of: scenePhase) { _, _ in invalidateHistoryPreview() }
        .onDisappear {
            historyCoordinator.invalidate()
            historyPreviewWorker.cancelLogicalWaiter()
        }
        .geistDialog(
            isPresented: $showHealthPermissionsGuide,
            title: Text("Adjust Health Permissions"),
            message: Text("To change which health data Health.md can access:\n\n1. Tap \"Open Health App\"\n2. Tap your profile icon (top right)\n3. Tap \"Apps\"\n4. Select \"Health.md\"\n5. Toggle permissions on or off"),
            actions: [
                .cancel(),
                .action("Open Health App") {
                    if let healthURL = URL(string: "x-apple-health://") {
                        UIApplication.shared.open(healthURL)
                    }
                }
            ]
        )
        .geistDialog(
            isPresented: $showPreviewRequirementsPrompt,
            title: Text("Finish Preview Setup"),
            message: Text(previewRequirementsMessage),
            actions: previewNeedsHealthPermission
                ? [
                    .cancel(),
                    .action("Connect Apple Health") {
                        Task {
                            _ = try? await healthKitManager.requestAuthorization()
                            if healthKitManager.isAuthorized {
                                await Task.yield()
                                handlePreviewTapped()
                            }
                        }
                    }
                ]
                : [.cancel()]
        )
        .geistDialog(
            isPresented: $showRollupHelp,
            title: Text("Roll-Up Summaries"),
            message: Text(ExportRolloutCopy.rollupSummariesHelp),
            actions: [.action("Done", role: .secondary)]
        )
        .sheet(isPresented: $showFilenameEditor) {
            FilenameFormatEditor(filenameFormat: $advancedSettings.filenameFormat, filenamePrefix: $advancedSettings.filenamePrefix)
        }
        .sheet(isPresented: $showFolderStructureEditor) {
            FolderStructureEditor(
                folderStructure: $advancedSettings.folderStructure,
                organizeFormatsIntoFolders: $advancedSettings.organizeFormatsIntoFolders
            )
        }
        .sheet(isPresented: $showSubfolderEditor) {
            SubfolderEditor(
                subfolder: $vaultManager.healthSubfolder,
                onSave: { vaultManager.saveSubfolderSetting() }
            )
        }
        .sheet(isPresented: $showFormatHelp) {
            ExportFormatHelpSheet(showJSONTip: !advancedSettings.exportFormats.contains(.json))
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showAPIEndpointSettings) {
            APIExportSettingsSheet(settings: apiExportSettings)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showAgentDataGatewaySettings) {
            AgentDataGatewaySettingsSheet(settings: agentDataGatewaySettings)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showPreview, onDismiss: {
            presentedPreviewRange = nil
            onFirstExportPreviewDismissed?()
        }) {
            ExportPreviewView(
                startDate: previewDateRange.startDate,
                endDate: previewDateRange.endDate,
                vaultManager: vaultManager,
                settings: advancedSettings,
                destinationLabel: previewDestinationLabel,
                destinationRootName: previewDestinationRootName,
                dateRangePreset: dateRangePreset,
                targetType: previewExportTargetType,
                apiDestination: exportTargetSelection == .apiEndpoint
                    ? apiExportSettings.destinationSnapshot
                    : nil,
                connectedAppsEnabled: ConnectedAppsFeature.isEnabled,
                externalIntegrations: externalIntegrations,
                fetchHealthData: { date, snapshot in
                    let capturedSettings = snapshot.makeAdvancedExportSettings()
                    #if DEBUG
                    if TestMode.useHealthKitExportPreviewFixtures || MarketingCapture.isActive {
                        return UITestHealthKitFixtures.exportPreviewHealthData(
                            for: date,
                            includeGranularData: capturedSettings.effectiveDetailPolicy
                                .includesSelectedTimeSeries,
                            includeLargeSourceArchive: TestMode.healthKitExportPreviewLargeArchive
                                && capturedSettings.effectiveDetailPolicy.includesCanonicalArchive,
                            includePartialFailures: TestMode.healthKitExportPreviewPartialCapture
                        )
                    }
                    #endif

                    do {
                        return try await healthKitManager.fetchHealthData(
                            for: date,
                            detailPolicy: capturedSettings.effectiveDetailPolicy,
                            metricSelection: capturedSettings.metricSelection,
                            timeZone: capturedSettings.exportTimeZoneOverride ?? .current
                        )
                    } catch {
                        let descriptor = HealthKitSafeLogging.failureDescriptor(
                            operation: "exportPreviewFetch",
                            error: error as NSError
                        )
                        Self.logger.warning("Export preview HealthKit fetch failed: \(descriptor, privacy: .public)")
                        return nil
                    }
                },
                fetchExternalDailyRecords: previewExternalRecordFetcher,
                requestHealthAuthorization: {
                    try await healthKitManager.requestAuthorization()
                },
                onExport: onExportTapped,
                onSizeEstimateUpdated: { estimate in
                    previewSizeEstimate = estimate
                    previewSizeEstimateConfiguration = exportSizeEstimateConfiguration
                }
            )
        }
        .onAppear {
            consumeFirstExportPreviewRequestIfNeeded()
        }
        .onChange(of: presentFirstExportPreview) { _, requested in
            if requested {
                consumeFirstExportPreviewRequestIfNeeded()
            }
        }
    }

    // MARK: - Adaptive Sections

    private func exportSections(availableWidth: CGFloat) -> some View {
        AdaptivePageColumns(availableWidth: availableWidth) {
            VStack(spacing: Spacing.md) {
                exportTargetSection
                    .configurationChangesProtected()
                dateRangeSection
                historyWarningSection
                healthDataSection
                    .id("marketing-export-health-data")
                formatsSection
            }
        } secondary: {
            VStack(spacing: Spacing.md) {
                automationSection
                formatOptionsSection
                outputSection
                pathPreviewSection
            }
        }
    }

    // MARK: - Header

    private func heroHeader(availableWidth: CGFloat) -> some View {
        AdaptivePageHeader(
            availableWidth: availableWidth,
            title: "Export",
            subtitle: "Choose what Health.md writes from Apple Health"
        ) {
            statusBadges
                .configurationChangesProtected()
        }
    }

    // MARK: - Status Badges

    private var statusBadges: some View {
        let badges = Group {
            CompactStatusBadge(
                icon: "heart.fill",
                title: "Health",
                statusText: healthKitManager.isAuthorized ? "Connected" : "Connect",
                isConnected: healthKitManager.isAuthorized,
                action: {
                    Task {
                        let outcome = try? await healthKitManager.requestAuthorization()
                        if outcome == .unnecessary {
                            showHealthPermissionsGuide = true
                        }
                    }
                }
            )
            .accessibilityIdentifier(AccessibilityID.Export.healthBadge)

            CompactStatusBadge(
                icon: "folder.fill",
                title: vaultManager.isVaultConfigured ? vaultManager.vaultName : String(localized: "Folder"),
                statusText: vaultBadgeStatusText,
                isConnected: vaultManager.destinationState == .available,
                action: {
                    exportTargetSelection = .localIPhoneFolder
                    showFolderPicker = true
                }
            )
            .accessibilityIdentifier(AccessibilityID.Export.vaultBadge)
        }

        return Group {
            if usesAccessibilityLayout {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    badges
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Spacing.md) {
                        badges
                    }
                    .fixedSize(horizontal: true, vertical: false)

                    VStack(alignment: .leading, spacing: Spacing.md) {
                        badges
                    }
                }
            }
        }
    }

    private var vaultBadgeStatusText: String {
        if vaultManager.requiresVaultReselection { return "Needs Review" }
        if vaultManager.destinationState == .available { return "Selected" }
        if vaultManager.hasSavedVaultFolder { return "Reconnect" }
        return "Choose Folder"
    }

    // MARK: - Export Target

    private var exportTargetSection: some View {
        ExportTargetSectionView(
            selection: $exportTargetSelection,
            localSubtitle: localTargetSubtitle,
            macSubtitle: macTargetSubtitle,
            apiSubtitle: apiTargetSubtitle,
            gatewaySubtitle: agentDataGatewayTargetSubtitle,
            canExportToConnectedMac: canExportToConnectedMacWithCurrentSettings,
            // Prompt on any state where the retained selection cannot be used
            // right now (including temporary unavailability and the reselection/
            // review states), not merely when no selection metadata is retained.
            shouldPromptForLocalFolder: !vaultManager.isVaultDestinationUsable,
            onRequestFolderPicker: { showFolderPicker = true },
            onOpenAPISettings: { showAPIEndpointSettings = true },
            onOpenGatewaySettings: { showAgentDataGatewaySettings = true }
        )
    }

    private var localTargetSubtitle: String {
        if vaultManager.requiresVaultReselection {
            return String(localized: "Saved folder changed. Review it in Files, then re-select the intended folder.")
        }
        if vaultManager.vaultURL != nil {
            return String(localized: "Exports to \(vaultManager.vaultName) on this iPhone.")
        }
        if vaultManager.hasSavedVaultFolder {
            return String(localized: "Saved folder unavailable. Reconnect it in Files or tap to re-select.")
        }
        return String(localized: "Local iPhone folder. Tap to choose a folder.")
    }

    private var macTargetSubtitle: String {
        if canExportToConnectedMacWithCurrentSettings {
            if let path = syncService.macDestinationStatus?.destinationPathForDisplay {
                return String(localized: "Ready on Mac: \(path)")
            }
            if let name = syncService.macDestinationStatus?.destinationDisplayName {
                return String(localized: "Ready on Mac: \(name)")
            }
            return macReadinessDisplayText
        }
        return macTargetUnavailableMessage
    }

    private var apiTargetSubtitle: String {
        if apiExportSettings.isConfigured {
            return String(localized: "POSTs JSON exports to \(apiExportSettings.displayName). Tap to edit.")
        }
        return String(localized: "Send JSON directly to your HTTP(S) endpoint. Tap to configure.")
    }

    private var agentDataGatewayTargetSubtitle: String {
        if agentDataGatewaySettings.isConfigured {
            return String(localized: "Uploads export artifacts to \(agentDataGatewaySettings.displayName). Tap to edit.")
        }
        return String(localized: "Upload exact export artifacts to your Agent Data gateway. Tap to configure.")
    }

    private var canExportToConnectedMacWithCurrentSettings: Bool {
        syncService.canExportToConnectedMac(requiring: advancedSettings)
    }

    private var macTargetUnavailableMessage: String {
        guard syncService.connectionState == .connected else {
            return String(localized: "No Mac connected. Open Health.md on your Mac to connect.")
        }
        guard let capabilities = syncService.remoteCapabilities else {
            return String(localized: "Waiting for Mac destination status")
        }
        guard capabilities.platform == .macOS,
              capabilities.isCompatibleWithMacExportJobs else {
            return String(localized: "Incompatible Mac. Update Health.md on Mac.")
        }
        if syncService.canExportToConnectedMac,
           !syncService.canExportToConnectedMac(requiring: advancedSettings) {
            return macReadinessDisplayText
        }
        guard let status = syncService.macDestinationStatus else {
            return String(localized: "Waiting for Mac destination status")
        }
        if status.activeJobID != nil {
            return String(localized: "Mac busy. Wait for the current export to finish.")
        }
        if !status.destinationFolderSelected {
            return String(localized: "No folder selected. Choose a folder on Mac.")
        }
        if !status.folderAccessHealthy {
            let destination = status.destinationPathForDisplay
                ?? status.destinationDisplayName
                ?? String(localized: "the saved Mac folder")
            return String(localized: "Saved Mac destination \(destination) needs access. Re-select it on Mac.")
        }
        return macReadinessDisplayText
    }

    private var macReadinessDisplayText: String {
        let message = syncService.macExportReadinessMessage(requiring: advancedSettings)
        // Only the locally generated ready/feature-compatibility copy is known
        // here. Unavailable destination reasons may contain remote error prose.
        guard syncService.canExportToConnectedMac else { return message }
        switch message {
        case "Ready to export to Mac":
            return String(localized: "Ready to export to Mac")
        case "Update Health.md on Mac to omit the data dictionary":
            return String(localized: "Update Health.md on Mac to omit the data dictionary")
        case "Update Health.md on Mac to use Daily Notes Only":
            return String(localized: "Update Health.md on Mac to use Daily Notes Only")
        case "Update Health.md on Mac to export summary-only roll-ups":
            return String(localized: "Update Health.md on Mac to export summary-only roll-ups")
        case "Update Health.md on Mac to export range summaries":
            return String(localized: "Update Health.md on Mac to export range summaries")
        case "Update Health.md on Mac to use this data detail setting":
            return String(localized: "Update Health.md on Mac to use this data detail setting")
        case "Update Health.md on Mac to export Lossless Health Records":
            return String(localized: "Update Health.md on Mac to export Lossless Health Records")
        case "Update Health.md on Mac":
            return String(localized: "Update Health.md on Mac")
        default:
            return message
        }
    }

    // MARK: - History evidence (outside exported records)

    private var historyScope: HealthHistoryScope {
        HealthHistoryScope(
            metricIDs: advancedSettings.metricSelection.enabledMetrics,
            startDate: startDate, endDate: endDate,
            timeZoneIdentifier: (advancedSettings.exportTimeZoneOverride ?? .current).identifier,
            allAvailable: dateRangePreset == .allTime, profileID: historyProfileID, rangeSemantics: .ownerDates
        )
    }

    private var historyPreviewRequest: HealthHistoryPreviewRequest {
        HealthHistoryPreviewRequest(scope: historyScope, refreshID: historyRefreshID)
    }

    private func invalidateHistoryPreview() {
        // An in-flight Preview range check is not revoked here: it is checked
        // against the live range request when it returns, so unrelated
        // settings or authorization updates don't silently drop it.
        historyCoordinator.invalidate()
        historyPreviewWorker.cancelLogicalWaiter()
        historyRefreshID = UUID()
        historyAssessment = nil
    }

    private func refreshHistoryAssessment() async {
        guard scenePhase == .active else { return }
        let request = historyPreviewRequest
        let result = await historyCoordinator.assessPreview(
            worker: historyPreviewWorker,
            notCompleted: healthKitManager.historyAssessmentNotCompleted(scope: request.scope),
            scope: request.scope, isCurrent: {
            request == historyPreviewRequest && scenePhase == .active
        }, operation: {
            await healthKitManager.assessHistoryAccess(scope: request.scope)
        })
        guard let result else { return }
        historyAssessment = result
    }

    @ViewBuilder private var historyWarningSection: some View {
        if isAssessingHistory {
            sectionCard(title: "Checking history access") {
                if isDiscoveringExportRange {
                    HealthHistoryRangeDiscoveryContent(cancel: onCancelHistoryVerification)
                } else {
                    HealthHistoryPendingContent(continueUnverified: onContinueWithoutHistoryVerification,
                                                cancel: onCancelHistoryVerification)
                }
            }
        }
        if let assessment = HealthHistoryAssessment.displayed(preview: historyAssessment,
            execution: executionHistoryAssessment, scope: historyScope,
            executionScope: executionHistoryScope), assessment.needsWarning {
            sectionCard(title: assessment.warningTitle) {
                HealthHistoryDisclosureContent(assessment: assessment,
                    isExecution: assessment.id == executionHistoryAssessment?.id,
                    reviewAccess: { showHealthPermissionsGuide = true })
            }
            .modifier(HealthHistoryWarningAccessibilityContainer())
        }
    }

    // MARK: - Date Range

    private var sleepDateGuidance: LocalizedStringKey {
        switch healthKitManager.sleepDayAttribution {
        case .nightBegins:
            "Sleep covers noon on each selected date through noon the next day. For last night's sleep, choose Yesterday."
        case .morningEnds:
            "Whole sleep sessions belong to the date they end in the export's time zone. For last night's sleep, choose Today."
        }
    }

    private var dateRangeSection: some View {
        sectionCard(title: "Date Range") {
            VStack(spacing: Spacing.md) {
                SchedulingDatePresets(
                    options: ExportDateRangePreset.allCases.map {
                        SchedulingDatePreset(value: $0, title: $0.title, hint: $0.accessibilityHint,
                                             identifier: accessibilityIdentifier(for: $0))
                    },
                    selection: dateRangePreset
                ) { preset in
                    configurationProtection.performConfigurationChange {
                        selectDateRangePreset(preset)
                    }
                }

                if advancedSettings.metricSelection.enabledMetricCount(for: .sleep) > 0 {
                    Text(sleepDateGuidance)
                        .font(.footnote)
                        .foregroundStyle(Color.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier(AccessibilityID.Export.sleepDateGuidance)
                }

                if dateRangePreset == .custom {
                    Divider().background(Color.borderSubtle)

                    VStack(spacing: Spacing.md) {
                        SchedulingLabeledControl(title: "Start Date", value: Text(startDate, style: .date)) {
                            DatePicker(
                                "Start Date",
                                selection: configurationProtection.protecting(
                                    CustomDateRangeEditing.startBinding(start: $startDate, end: $endDate)
                                ),
                                in: ...Date(),
                                displayedComponents: .date
                            )
                            .tint(Color.accent)
                            .accessibilityIdentifier(AccessibilityID.Export.customStartDatePicker)
                            .accessibilityHint("Select the start date for your export range")
                        }

                        Divider().background(Color.borderSubtle)

                        SchedulingLabeledControl(title: "End Date", value: Text(endDate, style: .date)) {
                            DatePicker(
                                "End Date",
                                selection: configurationProtection.protecting(
                                    CustomDateRangeEditing.endBinding(start: $startDate, end: $endDate)
                                ),
                                in: ...Date(),
                                displayedComponents: .date
                            )
                            .tint(Color.accent)
                            .accessibilityIdentifier(AccessibilityID.Export.customEndDatePicker)
                            .accessibilityHint("Select the end date for your export range")
                        }
                    }
                }
            }
        }
    }

    @State private var previewActionRevision = UUID()
    @State private var previewRangeError: String?
    @State private var isResolvingPreviewRange = false
    /// The range the open Preview sheet was admitted for; set only when it opens.
    @State private var presentedPreviewRange: ExportDateRange?
    /// Display-only All Time range for counts, estimates and the path preview.
    @State private var allTimeDisplayRange: NativeExportDateRangeResolver.ResolvedRange?

    private var previewDateRange: (startDate: Date, endDate: Date) {
        let range = presentedPreviewRange ?? displayRange
        return (range.startDate, range.endDate)
    }

    /// The dates the tab describes: the resolved All Time range when known,
    /// otherwise the stored selection. Never used to admit an export.
    private var displayRange: ExportDateRange {
        if dateRangePreset == .allTime, let range = allTimeDisplayRange.range(for: previewRangeRequest) {
            return range
        }
        return ExportDateRange(startDate: min(startDate, endDate), endDate: max(startDate, endDate))
    }

    private var previewRangeRequest: NativeExportDateRangeResolver.Request {
        .init(preset: dateRangePreset, startDate: startDate, endDate: endDate, settings: advancedSettings)
    }

    private func selectDateRangePreset(_ preset: ExportDateRangePreset) {
        dateRangePreset = preset

        switch preset {
        case .custom:
            return
        case .allTime:
            return // The action owner resolves fresh selected-metric coverage.
        case .today, .yesterday:
            applyResolvedDateRange(for: preset)
        }
    }

    private func applyResolvedDateRange(
        for preset: ExportDateRangePreset,
        allTimeStartDate: Date? = nil,
        allTimeEndDate: Date? = nil
    ) {
        let range = preset.resolvedRange(
            currentStartDate: startDate,
            currentEndDate: endDate,
            allTimeStartDate: allTimeStartDate,
            allTimeEndDate: allTimeEndDate
        ) ?? ExportDateRangePreset.today.resolvedRange(
            currentStartDate: startDate,
            currentEndDate: endDate
        )

        guard let range else { return }
        startDate = range.startDate
        endDate = range.endDate
    }

    private func accessibilityIdentifier(for preset: ExportDateRangePreset) -> String {
        switch preset {
        case .today:
            return AccessibilityID.Export.datePresetTodayButton
        case .yesterday:
            return AccessibilityID.Export.datePresetYesterdayButton
        case .allTime:
            return AccessibilityID.Export.datePresetAllTimeButton
        case .custom:
            return AccessibilityID.Export.datePresetCustomButton
        }
    }

    // MARK: - Health Data

    private var healthDataSection: some View {
        sectionCard(title: "Health Data") {
            VStack(spacing: 0) {
                inlineNavigationRow(
                    icon: "list.bullet.rectangle",
                    title: "Health Metrics",
                    subtitle: String(localized: "\(advancedSettings.metricSelection.totalEnabledCount) of \(advancedSettings.metricSelection.totalMetricCount) metrics enabled"),
                    destination: {
                        MetricSelectionView(
                            selectionState: advancedSettings.metricSelection,
                            healthKitManager: healthKitManager
                        )
                    }
                )

                rowDivider()

                dataDetailInlineRow
                    .configurationChangesProtected()

                rowDivider()

                ExportDetailOverridesSection(policy: $advancedSettings.detailPolicy)
                    .configurationChangesProtected()

                rowDivider()

                sleepDayAttributionInlineRow
                    .configurationChangesProtected()
            }
        }
    }

    /// Issue #104: chooses which daily note owns a midnight-spanning sleep
    /// session. Stored on the capturing device and applied to every capture
    /// path (manual, scheduled, connected, direct, and App Intents).
    private var sleepDayAttributionInlineRow: some View {
        HStack(alignment: .top, spacing: Spacing.s3) {
            inlineIcon("moon.zzz", isActive: healthKitManager.sleepDayAttribution == .morningEnds)

            VStack(alignment: .leading, spacing: Spacing.s2) {
                Picker("Sleep Day Attribution", selection: Binding(
                    get: { healthKitManager.sleepDayAttribution },
                    set: { mode in
                        if mode.isAvailableForShippedProfiles { healthKitManager.setSleepDayAttribution(mode) }
                    }
                )) {
                    ForEach(SleepDayAttribution.allCases, id: \.rawValue) { mode in
                        Text(mode.localizedDisplayName).tag(mode)
                            .disabled(!mode.isAvailableForShippedProfiles)
                    }
                }
                .pickerStyle(.menu)
                .font(.body.weight(.semibold))
                .accessibilityIdentifier(AccessibilityID.Export.sleepDayAttributionPicker)
                .accessibilityHint(healthKitManager.sleepDayAttribution.localizedDescription)

                Text(healthKitManager.sleepDayAttribution.localizedDescription)
                    .font(.footnote)
                    .foregroundStyle(Color.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, Spacing.s3)
    }

    private var dataDetailInlineRow: some View {
        let selectedPreset = AppleExportDetailPreset(policy: advancedSettings.detailPolicy)
        let presets: [AppleExportDetailPreset] = [
            .summary,
            .detailedTimeSeries,
            .losslessHealthRecords
        ] + (selectedPreset == .archiveOnly ? [.archiveOnly] : [])

        return HStack(alignment: .top, spacing: Spacing.s3) {
            inlineIcon(
                "waveform.path.ecg",
                isActive: advancedSettings.detailPolicy.hasAnyDetail
            )

            VStack(alignment: .leading, spacing: Spacing.s2) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Spacing.s2) {
                        Text("Data Detail")
                            .font(.body.weight(.semibold))
                        Spacer()
                        dataDetailPicker(presets: presets)
                    }
                    VStack(alignment: .leading, spacing: Spacing.s1) {
                        Text("Data Detail")
                            .font(.body.weight(.semibold))
                        dataDetailPicker(presets: presets)
                    }
                }

                Text(selectedPreset.localizedDescription)
                    .font(.footnote)
                    .foregroundStyle(Color.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)

                if let longRangeNote = selectedPreset.localizedLongRangeNote {
                    Label(longRangeNote, systemImage: "lightbulb")
                        .font(.footnote)
                        .foregroundStyle(Color.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.vertical, Spacing.s3)
        .accessibilityElement(children: .contain)
        .accessibilityHint(selectedPreset.localizedDescription)
    }

    private func dataDetailPicker(
        presets: [AppleExportDetailPreset]
    ) -> some View {
        Picker(
            "Data Detail",
            selection: Binding(
                get: { AppleExportDetailPreset(policy: advancedSettings.detailPolicy) },
                set: { advancedSettings.detailPolicy = advancedSettings.detailPolicy.replacingBase(with: $0.policy) }
            )
        ) {
            ForEach(presets) { preset in
                Text(preset.localizedTitle).tag(preset)
            }
        }
        .labelsHidden()
        .pickerStyle(.menu)
        .tint(Color.accent)
    }

    // MARK: - Export Formats

    private var formatsSection: some View {
        sectionCard(title: "Export Formats") {
            VStack(spacing: 0) {
                HStack(spacing: Spacing.s2) {
                    Text("Formats")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color.textSecondary)
                    Spacer()
                    Button { showFormatHelp = true } label: {
                        Image(systemName: "info.circle")
                            .font(.body.weight(.medium))
                            .foregroundStyle(Color.textMuted)
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("How export formats work")
                }
                .padding(.bottom, Spacing.s1)

                VStack(spacing: 0) {
                ForEach(ExportFormat.allCases, id: \.self) { format in
                    Toggle(format.localizedDisplayName, isOn: Binding(
                        get: { advancedSettings.exportFormats.contains(format) },
                        set: { isOn in
                            if isOn { advancedSettings.exportFormats.insert(format) }
                            else { advancedSettings.exportFormats.remove(format) }
                        }
                    ))
                    .tint(Color.accent)
                    .font(.body.weight(.semibold))
                    .padding(.vertical, Spacing.s2)
                    .accessibilityLabel(format.localizedDisplayName)
                    .accessibilityValue(advancedSettings.exportFormats.contains(format) ? "Enabled" : "Disabled")

                    if format != ExportFormat.allCases.last {
                        rowDivider(leading: 0)
                    }
                }

                if !advancedSettings.exportFormats.isEmpty {
                    rowDivider(leading: 0)

                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        Toggle("Zip Export Files", isOn: $advancedSettings.archiveExportFiles)
                            .tint(Color.accent)
                            .disabled(advancedSettings.dailyNotesOnlyModeEnabled)
                            .accessibilityHint("Writes selected export formats into one ZIP archive instead of loose files")
                    }
                    .padding(.vertical, Spacing.s2)

                    rowDivider(leading: 0)

                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        Toggle("Write Data Dictionary", isOn: $advancedSettings.includeDataDictionary)
                            .tint(Color.accent)
                            .disabled(advancedSettings.dailyNotesOnlyModeEnabled)
                            .accessibilityHint("Writes the machine-readable key and unit legend alongside exports or inside ZIP archives")

                        Text("Turn off to keep generated output free of \(HealthMdExportSchema.dataDictionaryFilename).")
                            .font(.caption)
                            .foregroundStyle(Color.textMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, Spacing.s2)
                }

                if advancedSettings.exportFormats.contains(.markdown) {
                    rowDivider(leading: 0)

                    Toggle("Include Frontmatter Metadata", isOn: $advancedSettings.includeMetadata)
                        .tint(Color.accent)
                        .padding(.vertical, Spacing.s2)
                        .accessibilityHint("Adds YAML metadata at the top of markdown files")

                    rowDivider(leading: 0)

                    Toggle("Group by Category", isOn: $advancedSettings.groupByCategory)
                        .tint(Color.accent)
                        .padding(.vertical, Spacing.s2)
                        .accessibilityHint("Organizes health data under category headings")
                }

                if advancedSettings.dailyNotesOnlyModeEnabled {
                    HStack(alignment: .top, spacing: Spacing.xs) {
                        Image(systemName: "note.text.badge.checkmark")
                            .font(.caption)
                        Text("Daily Notes Only is active. Format choices are preserved but no aggregate files will be generated.")
                            .font(.footnote.weight(.medium))
                    }
                    .foregroundStyle(Color.accent)
                    .padding(.top, Spacing.s2)
                } else if advancedSettings.exportFormats.isEmpty {
                    HStack(spacing: Spacing.xs) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                        Text("Select at least one export format, or enable Daily Notes Only.")
                            .font(.footnote.weight(.medium))
                    }
                    .foregroundStyle(Color.error)
                    .padding(.top, Spacing.s2)
                }
                }
                .configurationChangesProtected()
            }
        }
    }

    // MARK: - Automation

    private var automationSection: some View {
        sectionCard(title: "Automation") {
            VStack(spacing: 0) {
                rollupInlineControls

                rowDivider()

                NavigationLink {
                    DailyNoteInjectionView(
                        settings: advancedSettings.dailyNoteInjection,
                        metricSelection: advancedSettings.metricSelection,
                        healthSubfolder: vaultManager.healthSubfolder
                    )
                } label: {
                    inlineNavigationRowLabel(
                        icon: "note.text",
                        title: "Daily Note Injection",
                        subtitle: dailyNoteInjectionSummary,
                        isActive: advancedSettings.dailyNoteInjection.enabled,
                        badgeCount: nil
                    )
                }
                .buttonStyle(.plain)

                rowDivider()

                NavigationLink {
                    IndividualTrackingView(
                        settings: advancedSettings.individualTracking,
                        metricSelection: advancedSettings.metricSelection,
                        setIndividuallyTracked: { metricID, enabled in
                            advancedSettings.setIndividuallyTracked(metricID, enabled: enabled)
                        }
                    )
                } label: {
                    inlineNavigationRowLabel(
                        icon: "doc.on.doc",
                        title: "Individual Entry Tracking",
                        subtitle: individualTrackingSummary,
                        isActive: advancedSettings.individualTracking.globalEnabled,
                        badgeCount: nil
                    )
                }
                .buttonStyle(.plain)
                .disabled(advancedSettings.dailyNotesOnlyModeEnabled)
            }
        }
    }

    private var rollupInlineControls: some View {
        VStack(alignment: .leading, spacing: Spacing.s3) {
            HStack(alignment: .top, spacing: Spacing.s3) {
                inlineIcon("calendar.badge.clock", isActive: advancedSettings.rollupSummariesEnabled)

                VStack(alignment: .leading, spacing: 3) {
                    Text("Range Summary")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.textPrimary)

                    Text(rollupDescription)
                        .font(.footnote)
                        .foregroundStyle(Color.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Spacer()

                Button { showRollupHelp = true } label: {
                    Image(systemName: "info.circle")
                        .font(.body.weight(.medium))
                        .foregroundStyle(Color.textMuted)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("How roll-up summaries work")
            }

            VStack(spacing: 0) {
                Toggle("Range summary", isOn: $advancedSettings.generateRangeSummary)
                    .tint(Color.accent)
                    .disabled(advancedSettings.dailyNotesOnlyModeEnabled)
                    .padding(.vertical, Spacing.s1)
                    .accessibilityHint("Generates one range summary for every selected export format")

                Toggle("Range summary only", isOn: $advancedSettings.summaryOnlyExport)
                    .tint(Color.accent)
                    .padding(.vertical, Spacing.s1)
                    .disabled(!advancedSettings.rollupSummariesEnabled || advancedSettings.dailyNotesOnlyModeEnabled)
                    .accessibilityHint("Skips daily export files and writes only the enabled roll-up summaries")

                Text("When enabled, Health.md summarizes the full requested range but skips daily files, daily-note injection, and individual entries.")
                    .font(.caption)
                    .foregroundStyle(Color.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.s1)
            }
            .padding(.leading, 40)
            .configurationChangesProtected()
        }
        .padding(.vertical, Spacing.s3)
    }

    // MARK: - Format Options

    private var formatOptionsSection: some View {
        sectionCard(title: "Format Options") {
            VStack(spacing: 0) {
                inlineNavigationRow(
                    icon: "slider.horizontal.3",
                    title: "Format Customization",
                    subtitle: formatCustomizationSummary,
                    destination: { FormatCustomizationView(customization: advancedSettings.formatCustomization) }
                )

                rowDivider()

                writeModeInlineRow
                    .configurationChangesProtected()
            }
        }
    }

    private var writeModeInlineRow: some View {
        VStack(alignment: .leading, spacing: Spacing.s3) {
            HStack(alignment: .top, spacing: Spacing.s3) {
                inlineIcon("arrow.triangle.2.circlepath")

                VStack(alignment: .leading, spacing: 3) {
                    Text("When File Exists")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.textPrimary)

                    Text(advancedSettings.writeMode.description)
                        .font(.footnote)
                        .foregroundStyle(Color.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Picker("Write Mode", selection: $advancedSettings.writeMode) {
                ForEach(WriteMode.allCases, id: \.self) { mode in
                    Text(mode.rawValue).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .tint(Color.accent)
            .padding(.leading, 40)
            .accessibilityLabel("File handling mode")
            .accessibilityValue(advancedSettings.writeMode.rawValue)
        }
        .padding(.vertical, Spacing.s3)
    }

    // MARK: - Output Settings

    private var outputSection: some View {
        sectionCard(title: "Output") {
            VStack(spacing: 0) {
                Button { showSubfolderEditor = true } label: {
                    inlineEditorRowLabel(
                        icon: "folder",
                        title: "Subfolder",
                        value: vaultManager.healthSubfolder.isEmpty ? String(localized: "Selected folder") : vaultManager.healthSubfolder
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Subfolder: \(vaultManager.healthSubfolder.isEmpty ? String(localized: "Selected folder") : vaultManager.healthSubfolder)")
                .accessibilityHint("Double tap to change subfolder name")

                rowDivider()

                Button { showFolderStructureEditor = true } label: {
                    inlineEditorRowLabel(
                        icon: "folder.badge.gearshape",
                        title: "Folder Organization",
                        value: folderStructureDisplayText
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Folder organization: \(folderStructureDisplayText)")
                .accessibilityHint("Double tap to change folder structure")

                Text("Format folders are off by default for compatibility with existing plugins and shortcuts.")
                    .font(.footnote)
                    .foregroundStyle(Color.textSecondary)
                    .padding(.leading, 40)
                    .padding(.bottom, Spacing.s3)
                    .frame(maxWidth: .infinity, alignment: .leading)

                rowDivider()

                Button { showFilenameEditor = true } label: {
                    inlineEditorRowLabel(
                        icon: "doc.text",
                        title: "Filename Format",
                        value: advancedSettings.effectiveFilenameTemplate
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(AccessibilityID.Export.filenameEditorButton)
                .accessibilityLabel("Filename format: \(advancedSettings.effectiveFilenameTemplate)")
                .accessibilityHint("Double tap to customize filename format")
            }
        }
    }

    // MARK: - Path Preview

    private var pathPreviewSection: some View {
        sectionCard(title: "Export Path Preview") {
            HStack(spacing: Spacing.s3) {
                inlineIcon("arrow.right")
                    .accessibilityHidden(true)

                Text(exportPath)
                    .font(Typography.monoEmphasis())
                    .foregroundStyle(Color.textPrimary)
                    .multilineTextAlignment(.leading)
                    .lineLimit(3)
                    .truncationMode(.middle)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(AccessibilityID.Export.pathPreview)
            .accessibilityLabel("Export destination")
            .accessibilityValue(exportPath)
            .accessibilityHint("Updates based on the selected export target and file naming settings")
        }
    }

    // MARK: - Floating Export Bar

    private var floatingExportBar: some View {
        let clinicCovered = exportTargetSelection == .apiEndpoint && clinicSponsorship.status.active &&
            clinicSponsorship.status.sharingAuthorized &&
            ClinicExportAuthorization.canonicalClinicEndpoint(apiExportSettings.endpointURLString) ==
            clinicSponsorship.status.endpoint.flatMap(ClinicExportAuthorization.canonicalClinicEndpoint)
        return SchedulingExportFooter(
            freeExportsRemaining: !purchaseManager.isUnlocked && !clinicCovered && canExport ? purchaseManager.freeExportsRemaining : nil,
            freeExportsIdentifier: AccessibilityID.Export.freeExportsLabel
        ) {
            SchedulingExportActions(
                previewIdentifier: AccessibilityID.Export.previewButton,
                exportIdentifier: AccessibilityID.Export.exportButton,
                previewHint: healthKitManager.isAuthorized
                    ? "Shows the files and contents that will be exported"
                    : "Prompts to connect Apple Health before showing preview",
                exportHint: canExport
                    ? "Exports the selected health data"
                    : "Opens the setup step required before exporting",
                isPreviewBusy: isResolvingPreviewRange,
                onPreview: handlePreviewTapped,
                onExport: handleExportButtonTapped
            )
        }
        .animation(reduceMotion ? nil : AnimationTimings.standard, value: isExporting)
    }

    private var exportDateCount: Int {
        let calendar = Calendar.current
        let start = calendar.startOfDay(for: displayRange.startDate)
        let end = calendar.startOfDay(for: displayRange.endDate)
        return max((calendar.dateComponents([.day], from: start, to: end).day ?? 0) + 1, 1)
    }

    private var exportDates: [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = advancedSettings.exportTimeZoneOverride ?? .current
        return ExportOrchestrator.dateRange(
            from: displayRange.startDate,
            to: displayRange.endDate,
            calendar: calendar
        )
    }

    private var exportSizeEstimateConfiguration: ExportSizeEstimateConfiguration {
        let calendar = Calendar.current
        return ExportSizeEstimateConfiguration(
            startDate: calendar.startOfDay(for: displayRange.startDate),
            endDate: calendar.startOfDay(for: displayRange.endDate),
            target: exportTargetSelection,
            formats: advancedSettings.exportFormats,
            metricIDs: advancedSettings.metricSelection.enabledMetrics,
            formatCustomization: FormatCustomizationSnapshot.from(
                advancedSettings.formatCustomization
            ),
            includesLosslessRecords: advancedSettings.effectiveDetailPolicy
                .includesCanonicalArchive,
            includesIndividualEntries: advancedSettings.writesIndividualEntryFiles,
            updatesDailyNotes: advancedSettings.dailyNoteInjection.enabled,
            dailyNotesOnly: advancedSettings.dailyNotesOnlyModeEnabled,
            summaryOnly: advancedSettings.summaryOnlyModeEnabled,
            archiveMode: advancedSettings.archiveModeEnabled,
            includesDataDictionary: advancedSettings.writesDataDictionary,
            rollupPeriods: advancedSettings.enabledRollupPeriods
        )
    }

    private var sampledExportSizeEstimate: ExportPreviewSizeEstimate? {
        guard previewSizeEstimateConfiguration == exportSizeEstimateConfiguration else { return nil }
        return previewSizeEstimate
    }

    private var projectedRollupOutputProjection: ExportRollupOutputProjection {
        guard exportTargetSelection != .apiEndpoint,
              exportTargetSelection != .agentDataGateway,
              !advancedSettings.dailyNotesOnlyModeEnabled else {
            return ExportRollupOutputProjection(byteCount: 0, fileCount: 0, sourceDateCount: 0)
        }

        return ExportRollupOutputSizeEstimator.estimate(
            selectedDates: exportDates,
            periods: advancedSettings.enabledRollupPeriods,
            formats: advancedSettings.exportFormats,
            metricSelection: advancedSettings.metricSelection,
            customization: advancedSettings.formatCustomization
        )
    }

    private var projectedRollupFileCount: Int {
        projectedRollupOutputProjection.fileCount
    }

    private var projectedRollupSourceDateCount: Int {
        guard exportTargetSelection != .apiEndpoint,
              exportTargetSelection != .agentDataGateway,
              !advancedSettings.dailyNotesOnlyModeEnabled,
              !advancedSettings.enabledRollupPeriods.isEmpty else {
            return exportDateCount
        }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = advancedSettings.exportTimeZoneOverride ?? .current
        return max(
            exportDateCount,
            ExportOrchestrator.rollupSourceDates(
                for: exportDates,
                periods: advancedSettings.enabledRollupPeriods,
                calendar: calendar
            ).count
        )
    }

    private var previewNeedsHealthPermission: Bool {
        !healthKitManager.isAuthorized
    }

    // MARK: - Large Export Confirmation

    private func handleExportButtonTapped() {
        onExportTapped()
    }

    private var previewRequirementsMessage: String {
        String(localized: "To preview your export, connect Apple Health so Health.md can read your data.")
    }

    private func handlePreviewTapped() {
        if previewNeedsHealthPermission {
            guard !configurationProtection.isEnabled else {
                configurationProtection.presentBlockedChangeToast()
                return
            }
            showPreviewRequirementsPrompt = true
        } else {
            // One range check per Preview tap; repeated taps don't stack discoveries.
            guard !isResolvingPreviewRange else { return }
            let revision = UUID()
            previewActionRevision = revision
            previewRangeError = nil
            let request = previewRangeRequest
            isResolvingPreviewRange = request.selection.preset == .allTime
            Task { @MainActor in
                defer { if previewActionRevision == revision { isResolvingPreviewRange = false } }
                do {
                    let range = try await NativeExportDateRangeResolver.resolve(request,
                        using: healthKitManager, currentRequest: { previewRangeRequest })
                    guard previewActionRevision == revision, request == previewRangeRequest else { return }
                    if request.selection.preset == .allTime {
                        allTimeDisplayRange = .init(request: request, range: range)
                    }
                    presentedPreviewRange = range
                    showPreview = true
                } catch is CancellationError {
                    return
                } catch {
                    guard previewActionRevision == revision, request == previewRangeRequest else { return }
                    previewRangeError = error.localizedDescription
                }
            }
        }
    }

    private func consumeFirstExportPreviewRequestIfNeeded() {
        guard presentFirstExportPreview else { return }
        presentFirstExportPreview = false
        Task { @MainActor in
            await Task.yield()
            handlePreviewTapped()
        }
    }

    private var previewDestinationLabel: String {
        switch exportTargetSelection {
        case .localIPhoneFolder:
            return vaultManager.hasVaultSelection ? String(localized: "iPhone: \(vaultManager.vaultName)") : String(localized: "iPhone folder")
        case .connectedMac:
            if let path = syncService.macDestinationStatus?.destinationPathForDisplay {
                return "Mac: \(path)"
            }
            if let name = syncService.macDestinationStatus?.destinationDisplayName {
                return "Mac: \(name)"
            }
            return "Connected Mac"
        case .apiEndpoint:
            return "API: \(apiExportSettings.displayName)"
        case .googleDrive:
            return "Google Drive: active profile folder"
        case .agentDataGateway:
            return "Gateway: \(agentDataGatewaySettings.displayName)"
        case .myselfMd:
            return ExportTargetSelection.myselfMd.title
        }
    }

    private var previewDestinationRootName: String? {
        switch exportTargetSelection {
        case .localIPhoneFolder:
            return nil
        case .connectedMac, .apiEndpoint, .googleDrive, .agentDataGateway, .myselfMd:
            return previewDestinationLabel
        }
    }

    private var previewExportTargetType: ExportPreviewTargetType {
        switch exportTargetSelection {
        case .localIPhoneFolder:
            return .localFile
        case .connectedMac:
            return .connectedMac
        case .apiEndpoint:
            return .apiEndpoint
        case .googleDrive:
            return .googleDrive
        case .agentDataGateway, .myselfMd:
            return .agentDataGateway
        }
    }

    // MARK: - Reset

    private var resetButton: some View {
        Button {
            advancedSettings.reset()
        } label: {
            Text("Reset to Defaults")
                .font(.footnote.weight(.medium))
                .foregroundStyle(Color.error)
                .padding(.horizontal, Spacing.md)
                .padding(.vertical, Spacing.sm + 2)
                .background(
                    Capsule()
                        .fill(Color.bgPrimary)
                )
                .overlay(
                    Capsule()
                        .strokeBorder(Color.error.opacity(0.3), lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
        .padding(.top, Spacing.md)
        .accessibilityLabel("Reset to defaults")
        .accessibilityHint("Double tap to reset all export settings to default values")
    }

    // MARK: - Reusable section helpers

    @ViewBuilder
    private func sectionCard<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Spacing.s2) {
            sectionLabel(title)
            VStack(spacing: 0) {
                content()
            }
            .padding(Spacing.s4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: GeistRadius.md, style: .continuous)
                    .fill(Color.bgPrimary)
            )
            .overlay(
                RoundedRectangle(cornerRadius: GeistRadius.md, style: .continuous)
                    .strokeBorder(Color.borderSubtle, lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.025), radius: 2, x: 0, y: 1)
        }
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(LocalizedStringKey(text))
            .font(Typography.labelUppercase())
            .foregroundStyle(Color.textMuted)
            .tracking(0.6)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func rowDivider(leading: CGFloat = 40) -> some View {
        Divider()
            .background(Color.borderSubtle)
            .padding(.leading, leading)
    }

    private func inlineIcon(_ systemName: String, isActive: Bool = false) -> some View {
        Image(systemName: systemName)
            .font(.body.weight(.medium))
            .foregroundStyle(Color.primary)
            .frame(width: 28, height: 28)
    }

    @ViewBuilder
    private func inlineNavigationRow<Destination: View>(
        icon: String,
        title: String,
        subtitle: String,
        isActive: Bool = false,
        badgeCount: Int? = nil,
        @ViewBuilder destination: () -> Destination
    ) -> some View {
        NavigationLink(destination: destination) {
            inlineNavigationRowLabel(
                icon: icon,
                title: title,
                subtitle: subtitle,
                isActive: isActive,
                badgeCount: badgeCount
            )
        }
        .buttonStyle(.plain)
    }

    private func inlineNavigationRowLabel(
        icon: String,
        title: String,
        subtitle: String,
        isActive: Bool,
        badgeCount: Int?
    ) -> some View {
        HStack(spacing: Spacing.s3) {
            inlineIcon(icon, isActive: isActive)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: Spacing.s2) {
                    Text(LocalizedStringKey(title))
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.textPrimary)

                    if let badgeCount {
                        Text("\(badgeCount)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Color.bgPrimary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Color.accent))
                    }
                }

                Text(subtitle)
                    .font(.footnote)
                    .foregroundStyle(Color.textSecondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }

            Spacer()

            if isActive {
                Text("On")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Color.accent)
                    .padding(.horizontal, Spacing.s2)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(Color.selectedBackground))
            }

            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.textMuted)
        }
        .padding(.vertical, Spacing.s3)
        .contentShape(Rectangle())
    }

    private func inlineEditorRowLabel(icon: String, title: String, value: String) -> some View {
        HStack(spacing: Spacing.s3) {
            inlineIcon(icon)

            VStack(alignment: .leading, spacing: 3) {
                Text(LocalizedStringKey(title))
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.textPrimary)

                Text(value)
                    .font(.footnote.monospaced())
                    .foregroundStyle(Color.textSecondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }

            Spacer()

            Image(systemName: "pencil")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.textMuted)
        }
        .padding(.vertical, Spacing.s3)
        .contentShape(Rectangle())
    }

    // MARK: - Computed summaries

    private var rollupDescription: String {
        if advancedSettings.dailyNotesOnlyModeEnabled {
            return "Paused · Daily Notes Only skips roll-up files."
        }
        guard advancedSettings.rollupSummariesEnabled else {
            return String(localized: "Off · Enable the range summary to write one summary per format.")
        }
        let periods = advancedSettings.enabledRollupPeriods.map { $0.localizedDisplayName }.joined(separator: " · ")
        let formatCount = advancedSettings.exportFormats.count
        if formatCount == 0 {
            return "\(periods) · Select an export format first."
        }
        let formatLabel = formatCount == 1 ? "1 format" : "\(formatCount) formats"
        let modeLabel = advancedSettings.summaryOnlyModeEnabled ? "Summary-only" : "With daily files"
        let scopeLabel = projectedRollupSourceDateCount > exportDateCount
            ? " · \(projectedRollupSourceDateCount) source days"
            : ""
        return "\(periods) · \(formatLabel) · \(modeLabel)\(scopeLabel)"
    }

    private var formatCustomizationSummary: String {
        let fc = advancedSettings.formatCustomization
        var parts: [String] = []
        parts.append(fc.formatDate(Date()))
        parts.append(fc.unitPreference.rawValue)
        parts.append(fc.timeFormat == .hour12 || fc.timeFormat == .hour12WithSeconds ? "12h" : "24h")
        return parts.joined(separator: " · ")
    }

    private var dailyNoteInjectionSummary: String {
        let dni = advancedSettings.dailyNoteInjection
        guard dni.enabled else { return "Disabled" }
        let path = dni.previewPath(for: Date())
        let count = advancedSettings.metricSelection.totalEnabledCount
        if count == 0 { return "Enabled · No metrics selected" }
        let mode = dni.dailyNotesOnly ? "Daily Notes Only" : "Enabled"
        return "\(mode) · \(count) metrics · \(path)"
    }

    private var individualTrackingSummary: String {
        if advancedSettings.dailyNotesOnlyModeEnabled {
            return "Inactive while Daily Notes Only is on"
        }
        let it = advancedSettings.individualTracking
        if !it.globalEnabled { return "Disabled" }
        let count = it.totalEnabledCount
        if count == 0 {
            return String(localized: "Enabled · No metrics selected", comment: "Individual tracking with no metrics")
        }
        return String(localized: "Enabled · \(count) metrics", comment: "Individual tracking metric count")
    }

    private var folderStructureDisplayText: String {
        let dateFolders = advancedSettings.folderStructure.isEmpty ? String(localized: "Flat (no date subfolders)") : advancedSettings.folderStructure
        if advancedSettings.organizeFormatsIntoFolders {
            return String(localized: "File type folders / \(dateFolders)")
        }
        return advancedSettings.folderStructure.isEmpty ? String(localized: "Flat (no subfolders)") : advancedSettings.folderStructure
    }

    private var formatExtensionsList: String {
        advancedSettings.exportFormats
            .sorted(by: { $0.rawValue < $1.rawValue })
            .map { $0.fileExtension }
            .joined(separator: ",")
    }

    private var exportPath: String {
        switch exportTargetSelection {
        case .localIPhoneFolder:
            return formattedExportPath(rootName: vaultManager.vaultName)
        case .connectedMac:
            return formattedExportPath(rootName: macDestinationRootName)
        case .apiEndpoint:
            return "POST \(apiExportSettings.redactedEndpointDescription)"
        case .googleDrive:
            return formattedExportPath(rootName: "Google Drive")
        case .agentDataGateway:
            return "POST \(agentDataGatewaySettings.redactedEndpointDescription)"
        case .myselfMd:
            return "POST \(MyselfMdService.baseURL.appendingPathComponent("v1/ingest").absoluteString)"
        }
    }

    private var macDestinationRootName: String {
        if let path = syncService.macDestinationStatus?.destinationPathForDisplay {
            return "Mac: \(path)"
        }
        if let name = syncService.macDestinationStatus?.destinationDisplayName {
            return "Mac: \(name)"
        }
        if let peerName = syncService.connectedPeerName {
            return "Mac: \(peerName)"
        }
        return "Mac: No folder selected"
    }

    private func formattedExportPath(rootName: String) -> String {
        if advancedSettings.dailyNotesOnlyModeEnabled {
            let dateRange = displayRange
            if Calendar.current.isDate(dateRange.startDate, inSameDayAs: dateRange.endDate) {
                return "\(rootName)/\(advancedSettings.dailyNoteInjection.previewPath(for: dateRange.startDate))"
            }
            return "\(rootName)/\(advancedSettings.dailyNoteInjection.folderPath)/… (daily notes only)"
        }

        let dateRange = displayRange
        let startDate = dateRange.startDate
        let endDate = dateRange.endDate
        let subfolder = vaultManager.healthSubfolder
        let subfolderPath = subfolder.isEmpty ? "" : subfolder + "/"
        let fileExtension = advancedSettings.primaryFormat.fileExtension
        let formatCount = advancedSettings.exportFormats.count

        let dayCount = Calendar.current.dateComponents([.day], from: startDate, to: endDate).day ?? 0
        let totalFiles = (dayCount + 1) * max(formatCount, 1)

        if dayCount == 0 {
            let primaryFormat = advancedSettings.primaryFormat
            let folderPath = advancedSettings.formatFolderPath(for: startDate, format: primaryFormat).map { $0 + "/" } ?? ""
            let filename = advancedSettings.formatFilename(for: startDate)
            let primaryFilename = advancedSettings.filename(for: startDate, format: primaryFormat)
            if formatCount > 1 {
                if advancedSettings.organizeFormatsIntoFolders {
                    let groupedFolderPreview = advancedSettings.folderStructure.isEmpty ? "{format}/" : "{format}/…/"
                    return "\(rootName)/\(subfolderPath)\(groupedFolderPreview)\(filename).{\(formatExtensionsList)} (\(formatCount) files)"
                }
                return "\(rootName)/\(subfolderPath)\(folderPath)\(filename).{\(formatExtensionsList)} (\(formatCount) files)"
            }
            return "\(rootName)/\(subfolderPath)\(folderPath)\(primaryFilename)"
        } else {
            let startFilename = advancedSettings.formatFilename(for: startDate)
            let endFilename = advancedSettings.formatFilename(for: endDate)
            if advancedSettings.organizeFormatsIntoFolders || !advancedSettings.folderStructure.isEmpty {
                let folderDescription = advancedSettings.organizeFormatsIntoFolders ? "format/date folders" : "date folders"
                return "\(rootName)/\(subfolderPath).../{files} (\(totalFiles) files in \(folderDescription))"
            } else {
                return "\(rootName)/\(subfolderPath)\(startFilename).\(fileExtension) to \(endFilename).\(fileExtension) (\(totalFiles) files)"
            }
        }
    }
}

struct ExportTargetSectionView: View {
    @ObservedObject private var clinic = ClinicSponsorshipManager.shared
    @ObservedObject private var purchases = PurchaseManager.shared
    @Binding var selection: ExportTargetSelection
    let title: String
    let localTitle: String
    let localIcon: String
    // Callers resolve controlled prose; paths and already-localized copy stay verbatim.
    let localSubtitle: String
    let macSubtitle: String
    let apiSubtitle: String
    let driveSubtitle: String
    var gatewaySubtitle: String = ""
    let canExportToConnectedMac: Bool
    let shouldPromptForLocalFolder: Bool
    let localAccessibilityIdentifier: String
    let macAccessibilityIdentifier: String
    let apiAccessibilityIdentifier: String
    let driveAccessibilityIdentifier: String
    var gatewayAccessibilityIdentifier: String = AccessibilityID.Export.agentDataGatewayTargetOption
    let onRequestFolderPicker: () -> Void
    let onOpenAPISettings: () -> Void
    var onOpenGatewaySettings: (() -> Void)? = nil

    init(
        title: String = "Export Target",
        localTitle: String = ExportTargetSelection.localIPhoneFolder.title,
        localIcon: String = "iphone",
        selection: Binding<ExportTargetSelection>,
        localSubtitle: String,
        macSubtitle: String,
        apiSubtitle: String,
        driveSubtitle: String = "Uses the Google Drive folder bound to the active profile.",
        gatewaySubtitle: String = "",
        canExportToConnectedMac: Bool,
        shouldPromptForLocalFolder: Bool,
        localAccessibilityIdentifier: String = AccessibilityID.Export.localTargetOption,
        macAccessibilityIdentifier: String = AccessibilityID.Export.macTargetOption,
        apiAccessibilityIdentifier: String = AccessibilityID.Export.apiTargetOption,
        driveAccessibilityIdentifier: String = "export.target.googleDrive",
        gatewayAccessibilityIdentifier: String = AccessibilityID.Export.agentDataGatewayTargetOption,
        onRequestFolderPicker: @escaping () -> Void,
        onOpenAPISettings: @escaping () -> Void,
        onOpenGatewaySettings: (() -> Void)? = nil
    ) {
        self.title = title
        self.localTitle = localTitle
        self.localIcon = localIcon
        self._selection = selection
        self.localSubtitle = localSubtitle
        self.macSubtitle = macSubtitle
        self.apiSubtitle = apiSubtitle
        self.driveSubtitle = driveSubtitle
        self.gatewaySubtitle = gatewaySubtitle
        self.canExportToConnectedMac = canExportToConnectedMac
        self.shouldPromptForLocalFolder = shouldPromptForLocalFolder
        self.localAccessibilityIdentifier = localAccessibilityIdentifier
        self.macAccessibilityIdentifier = macAccessibilityIdentifier
        self.apiAccessibilityIdentifier = apiAccessibilityIdentifier
        self.driveAccessibilityIdentifier = driveAccessibilityIdentifier
        self.gatewayAccessibilityIdentifier = gatewayAccessibilityIdentifier
        self.onRequestFolderPicker = onRequestFolderPicker
        self.onOpenAPISettings = onOpenAPISettings
        self.onOpenGatewaySettings = onOpenGatewaySettings
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s2) {
            sectionLabel(title)
            VStack(spacing: 0) {
                VStack(spacing: Spacing.sm) {
                    if clinic.status.active && !purchases.canExport {
                        Text("Clinic destination").font(Typography.body())
                        Text(clinic.status.endpoint ?? "").font(.footnote.monospaced())
                        Text("Your clinic manages this destination. Use Clinic access to select it or manage sharing. Other destinations require your own Health.md access.")
                            .font(.footnote).foregroundStyle(Color.textMuted)
                    } else {
                    ExportTargetOptionRow(
                        title: localTitle,
                        icon: localIcon,
                        subtitle: localSubtitle,
                        isSelected: selection == .localIPhoneFolder,
                        isEnabled: true,
                        accessibilityIdentifier: localAccessibilityIdentifier
                    ) {
                        selection = .localIPhoneFolder
                        if shouldPromptForLocalFolder {
                            onRequestFolderPicker()
                        }
                    }

                    Divider().background(Color.borderSubtle)

                    ExportTargetOptionRow(
                        title: ExportTargetSelection.connectedMac.title,
                        icon: "desktopcomputer",
                        subtitle: macSubtitle,
                        isSelected: selection == .connectedMac,
                        isEnabled: canExportToConnectedMac,
                        accessibilityIdentifier: macAccessibilityIdentifier
                    ) {
                        selection = .connectedMac
                    }

                    Divider().background(Color.borderSubtle)

                    ExportTargetOptionRow(
                        title: ExportTargetSelection.apiEndpoint.title,
                        icon: "network",
                        subtitle: apiSubtitle,
                        isSelected: selection == .apiEndpoint,
                        isEnabled: true,
                        accessibilityIdentifier: apiAccessibilityIdentifier
                    ) {
                        selection = .apiEndpoint
                        onOpenAPISettings()
                    }

                    Divider().background(Color.borderSubtle)

                    ExportTargetOptionRow(
                        title: ExportTargetSelection.googleDrive.title,
                        icon: "externaldrive.connected.to.line.below",
                        subtitle: driveSubtitle,
                        isSelected: selection == .googleDrive,
                        isEnabled: true,
                        accessibilityIdentifier: driveAccessibilityIdentifier
                    ) {
                        selection = .googleDrive
                    }

                    ExportTargetOptionRow(
                        title: ExportTargetSelection.agentDataGateway.title,
                        icon: "arrow.up.and.down.and.arrow.left.and.right",
                        subtitle: gatewaySubtitle,
                        isSelected: selection == .agentDataGateway,
                        isEnabled: true,
                        accessibilityIdentifier: gatewayAccessibilityIdentifier
                    ) {
                        selection = .agentDataGateway
                        onOpenGatewaySettings?()
                    }
                    }
                }
            }
            .padding(Spacing.s4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: GeistRadius.md, style: .continuous)
                    .fill(Color.bgPrimary)
            )
            .overlay(
                RoundedRectangle(cornerRadius: GeistRadius.md, style: .continuous)
                    .strokeBorder(Color.borderSubtle, lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.025), radius: 2, x: 0, y: 1)
        }
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(LocalizedStringKey(text))
            .font(Typography.labelUppercase())
            .foregroundStyle(Color.textMuted)
            .tracking(0.6)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ExportTargetOptionRow: View {
    let title: String
    let icon: String
    let subtitle: String
    let isSelected: Bool
    let isEnabled: Bool
    let accessibilityIdentifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Spacing.s3) {
                inlineIcon(icon, isActive: isSelected)
                    .foregroundStyle(isEnabled ? (isSelected ? Color.accent : Color.textSecondary) : Color.textMuted)

                VStack(alignment: .leading, spacing: 3) {
                    Text(LocalizedStringKey(title))
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.textPrimary)

                    Text(verbatim: subtitle)
                        .font(.footnote)
                        .foregroundStyle(isEnabled ? Color.textSecondary : Color.textMuted)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                }

                Spacer(minLength: Spacing.s2)

                trailingStatus
            }
            .padding(.horizontal, Spacing.s3)
            .padding(.vertical, Spacing.s3)
            .background(
                RoundedRectangle(cornerRadius: GeistRadius.sm, style: .continuous)
                    .fill(isSelected ? Color.selectedBackground : Color.clear)
            )
            .overlay(
                RoundedRectangle(cornerRadius: GeistRadius.sm, style: .continuous)
                    .strokeBorder(isSelected ? Color.accent.opacity(0.45) : Color.clear, lineWidth: 1)
            )
            .opacity(isEnabled || isSelected ? 1 : 0.62)
            .contentShape(RoundedRectangle(cornerRadius: GeistRadius.sm, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .accessibilityIdentifier(accessibilityIdentifier)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(Text(LocalizedStringKey(title))): \(Text(verbatim: subtitle))"))
        .accessibilityValue(isSelected ? String(localized: "Selected") : (isEnabled ? String(localized: "Available") : String(localized: "Unavailable")))
        .accessibilityHint(Text(verbatim: isEnabled ? String(localized: "Double tap to select this export target") : subtitle))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    @ViewBuilder
    private var trailingStatus: some View {
        if isSelected {
            Label("Selected", systemImage: "checkmark.circle.fill")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.accent)
                .padding(.horizontal, Spacing.s2)
                .padding(.vertical, 3)
                .background(Capsule().fill(Color.bgPrimary.opacity(0.75)))
                .overlay(Capsule().strokeBorder(Color.accent.opacity(0.24), lineWidth: 1))
                .accessibilityLabel("Selected")
        } else if !isEnabled {
            Text("Unavailable")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.textMuted)
                .padding(.horizontal, Spacing.s2)
                .padding(.vertical, 3)
                .background(Capsule().fill(Color.bgSecondary))
                .overlay(Capsule().strokeBorder(Color.borderSubtle, lineWidth: 1))
        } else {
            Image(systemName: "circle")
                .font(Typography.headline())
                .foregroundStyle(Color.textMuted)
                .accessibilityHidden(true)
        }
    }

    private func inlineIcon(_ systemName: String, isActive: Bool) -> some View {
        Image(systemName: systemName)
            .font(.body.weight(.medium))
            .foregroundStyle(Color.primary)
            .frame(width: 28, height: 28)
    }
}

/// Classic API endpoint form. Edits stay in a draft and reach the live
/// settings only when the sheet closes: every live change saves a named
/// endpoint for the active profile, and 3.5 saved one per keystroke.
struct APIExportSettingsSheet: View {
    @ObservedObject private var clinic = ClinicSponsorshipManager.shared
    @ObservedObject private var purchases = PurchaseManager.shared
    @ObservedObject var settings: APIExportSettings
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var draftEndpoint: String
    @State private var draftToken: String

    init(settings: APIExportSettings) {
        self.settings = settings
        _draftEndpoint = State(initialValue: settings.endpointURLString)
        _draftToken = State(initialValue: settings.bearerToken)
    }

    private var isDraftConfigured: Bool {
        APIExportSettings.supportedEndpointURL(from: draftEndpoint) != nil
    }

    /// Writes the draft once. Unchanged fields are not reassigned, so closing
    /// the sheet without edits never touches the saved endpoint.
    private func commitDraft() {
        guard draftEndpoint != settings.endpointURLString || draftToken != settings.bearerToken else { return }
        configurationProtection.performConfigurationChange {
            if draftEndpoint != settings.endpointURLString { settings.endpointURLString = draftEndpoint }
            if draftToken != settings.bearerToken { settings.bearerToken = draftToken }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if clinic.status.active && !purchases.canExport {
                    Section("Clinic destination") {
                        Text(clinic.status.endpoint ?? "").font(.footnote.monospaced())
                        Text("Your clinic manages this destination. Use Clinic access to select it or manage sharing. Other destinations require your own Health.md access.")
                    }
                } else {
                Section {
                    TextField(
                        "https://api.example.com/healthmd",
                        text: configurationProtection.protecting($draftEndpoint)
                    )
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("API endpoint URL")

                    SecureField(
                        "Optional bearer token",
                        text: configurationProtection.protecting($draftToken)
                    )
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("API bearer token")
                } header: {
                    Text("Endpoint")
                } footer: {
                    Text("Health.md will POST a JSON envelope containing one public Health.md JSON record per day. Re-exporting a date sends a newly fetched complete snapshot so your endpoint can replace or upsert the previous version. If you enter a token, it is stored in Keychain and sent as an Authorization header.")
                }

                Section {
                    HStack {
                        Image(systemName: isDraftConfigured ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(isDraftConfigured ? Color.success : Color.warning)
                        Text(LocalizedStringKey(isDraftConfigured ? "Ready to export to API" : "Enter a valid HTTP or HTTPS URL"))
                    }
                } footer: {
                    Text("Only send Apple Health data to endpoints you control or trust. API exports use your selected metrics and Data Detail setting.")
                }
                }
            }
            .navigationTitle("API Export")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .onDisappear(perform: commitDraft)
        .overlay(alignment: .top) {
            ConfigurationProtectionToast(configurationProtection: configurationProtection)
                .padding(.horizontal, Spacing.s4)
                .padding(.top, Spacing.s2)
        }
        .onChange(of: configurationProtection.settingsNavigationRequestID) { _, requestID in
            if requestID != nil {
                dismiss()
            }
        }
    }
}

/// Agent Data gateway endpoint configuration, mirroring the API endpoint
/// sheet. Gateways carry no credential in ingestion protocol v1, so the form
/// is a single endpoint URL.
///
/// Like the API sheet, edits stay in a draft until the sheet closes, so the
/// active profile's saved gateway is not upserted once per keystroke.
struct AgentDataGatewaySettingsSheet: View {
    @ObservedObject var settings: AgentDataGatewaySettings
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @State private var draftEndpoint: String

    init(settings: AgentDataGatewaySettings) {
        self.settings = settings
        _draftEndpoint = State(initialValue: settings.endpointURLString)
    }

    private var isDraftConfigured: Bool {
        AgentDataGatewayDestinationSnapshot(endpointURLString: draftEndpoint) != nil
    }

    private func commitDraft() {
        guard draftEndpoint != settings.endpointURLString else { return }
        configurationProtection.performConfigurationChange {
            settings.endpointURLString = draftEndpoint
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(
                        "https://gateway.example.com",
                        text: configurationProtection.protecting($draftEndpoint)
                    )
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Agent Data gateway endpoint URL")
                } header: {
                    Text("Gateway")
                } footer: {
                    Text("Health.md uploads each exported artifact file unchanged to your gateway's /v1/ingest endpoint using the Agent Data protocol. Re-uploading identical artifacts is idempotent. Gateways use HTTP or HTTPS and need no token in this version.")
                }

                Section {
                    HStack {
                        Image(systemName: isDraftConfigured ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(isDraftConfigured ? Color.success : Color.warning)
                        Text(LocalizedStringKey(isDraftConfigured ? "Ready to export to the gateway" : "Enter a valid HTTP or HTTPS URL"))
                    }
                } footer: {
                    Text("Only send Apple Health data to gateways you control or trust. Gateway uploads use your selected metrics and Data Detail setting, and always include the JSON daily export.")
                }
            }
            .navigationTitle("Agent Data Gateway")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .onDisappear(perform: commitDraft)
        .overlay(alignment: .top) {
            ConfigurationProtectionToast(configurationProtection: configurationProtection)
                .padding(.horizontal, Spacing.s4)
                .padding(.top, Spacing.s2)
        }
        .onChange(of: configurationProtection.settingsNavigationRequestID) { _, requestID in
            if requestID != nil {
                dismiss()
            }
        }
    }
}
