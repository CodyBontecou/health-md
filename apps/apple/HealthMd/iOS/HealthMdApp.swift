#if DEBUG
import ScrawlKit
#endif
import HealthMdConnectionCore
import SwiftUI
import UniformTypeIdentifiers
import UserNotifications
import WidgetKit

class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        DiagnosticRecorder.shared.record(.appStarted)
        if !TestMode.isUnitTesting {
            // The clinic lock below the UI (S8), then the clinic status applied on every launch,
            // background launches included, so an ended clinic pauses its profile without a view (S2).
            ClinicManagedProfile.installStoreGuards()
            _ = ClinicSponsorshipManager.shared
        }
        observeAppBecomingActive { [weak self] in self?.appBecameActive() }
        UNUserNotificationCenter.current().delegate = self
        // RFC-0005 P2: the worker's wake notification carries this category. Tapping it is the
        // user-presence surface — the app foregrounds, the direct service reconnects, and the
        // CLI's in-flight wait completes — so no further payload handling is required here.
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(
                identifier: IPhoneDirectWakeManager.notificationCategory,
                actions: [],
                intentIdentifiers: [],
                options: []
            ),
            // Clinic sync requests: copy is localized on device; only the tap runs an export.
            UNNotificationCategory(
                identifier: ClinicSyncDoorbellManager.notificationCategory,
                actions: [],
                intentIdentifiers: [],
                options: []
            ),
        ])
        return true
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        DiagnosticRecorder.shared.record(.nativeLifecycle, fields: [.nativeCallback: .text("ios_protected_data_available")])
        guard !TestMode.suppressesRuntimeServices else { return }
        Task { @MainActor in
            await SchedulingManager.shared.waitForScheduledExportDependencies()
            await SchedulingManager.shared.drainDeviceLockedPendingExports()
        }
    }

    /// iOS doesn't call `applicationDidBecomeActive(_:)` in an app that uses scenes, as this one
    /// does, but it still posts the notification. Without this, opening the app retried nothing.
    func observeAppBecomingActive(
        center: NotificationCenter = .default,
        perform action: @escaping @MainActor () -> Void
    ) {
        becameActiveObserver = center.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in MainActor.assumeIsolated { action() } }
    }

    private var becameActiveObserver: NSObjectProtocol?

    @MainActor private func appBecameActive() {
        DiagnosticRecorder.shared.record(.nativeLifecycle, fields: [.nativeCallback: .text("ios_application_did_become_active")])
        if !TestMode.suppressesRuntimeServices {
            Task { @MainActor in
                await SchedulingManager.shared.waitForScheduledExportDependencies()
                await SchedulingManager.shared.drainPendingExportsIfNeeded(trigger: .appActive)
                await SchedulingManager.shared.performCatchUpExportIfNeeded()
                IPhoneCorpusExportRecoveryManager.shared.applicationDidBecomeActive()
                WidgetCenter.shared.reloadAllTimelines()
                await ClinicSyncDoorbellManager.shared.reconcile()
            }
        }
    }

    // MARK: - Remote notifications (server-driven scheduled exports)

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushRegistrationManager.shared.submitDeviceToken(deviceToken)
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // Expected on simulators (no APNs). Real failures surface on the server
        // when no push lands; we don't bubble up further here.
    }

    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard userInfo["type"] as? String == "scheduled-export" else {
            completionHandler(.noData)
            return
        }
        DiagnosticRecorder.shared.record(.triggerReceived, fields: [.trigger: .text("silent_push")])
        let fireDate = scheduledExportFireDate(from: userInfo)
        let kind = scheduledExportKind(from: userInfo)
        Task { @MainActor in
            await SchedulingManager.shared.performSilentPushExport(fireDate: fireDate, kind: kind)
            WidgetCenter.shared.reloadAllTimelines()
            completionHandler(.newData)
        }
    }

    private func scheduledExportKind(from userInfo: [AnyHashable: Any]) -> ScheduledExportKind {
        let keys = ["scheduleKind", "schedule_kind", "kind"]
        for key in keys {
            guard let value = userInfo[key] as? String else { continue }
            if let kind = ScheduledExportKind(rawValue: value) { return kind }
            if value == "completedDay" { return .completedDay }
            if value == "todayRefresh" { return .todayRefresh }
        }
        return .completedDay
    }

    private func scheduledExportFireDate(from userInfo: [AnyHashable: Any]) -> Date? {
        let stringKeys = ["fireAt", "fire_at", "scheduledFireDate", "scheduled_fire_date"]
        let formatter = ISO8601DateFormatter()
        let fractionalFormatter = ISO8601DateFormatter()
        fractionalFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for key in stringKeys {
            guard let value = userInfo[key] as? String else { continue }
            if let date = formatter.date(from: value) ?? fractionalFormatter.date(from: value) {
                return date
            }
        }

        let numericKeys = ["fireAt", "fire_at", "scheduledFireDate", "scheduled_fire_date"]
        for key in numericKeys {
            if let value = userInfo[key] as? TimeInterval {
                return Date(timeIntervalSince1970: value)
            }
            if let value = userInfo[key] as? NSNumber {
                return Date(timeIntervalSince1970: value.doubleValue)
            }
        }

        return nil
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request
        let pendingExportPayload = PendingExportNotificationPayload(userInfo: request.content.userInfo)

        if let wakeID = ClinicSyncDoorbellManager.requestedWakeID(from: request.content.userInfo) {
            DiagnosticRecorder.shared.record(.notificationTapped, fields: [.trigger: .text("clinic_sync_request")])
            Task { @MainActor in
                await ClinicSyncDoorbellManager.shared.handleSyncRequestTap(wakeID: wakeID)
                completionHandler()
            }
        } else if let pendingExportPayload = pendingExportPayload {
            DiagnosticRecorder.shared.record(.notificationTapped, fields: [.operationId: .text(pendingExportPayload.requestID.uuidString.lowercased()), .trigger: .text("notification")])
            Task { @MainActor in
                await SchedulingManager.shared.waitForScheduledExportDependencies()
                await SchedulingManager.shared.performNotificationTriggeredExport(payload: pendingExportPayload)
                completionHandler()
            }
        } else if WeeklyGapNotification.isBackfillTap(userInfo: request.content.userInfo) {
            // NotificationsG: "Tap to backfill" opens the Archive with this week's gaps.
            Task { @MainActor in
                WeeklyGapBackfillRouter.shared.requestBackfill()
                completionHandler()
            }
        } else {
            // Recovery notifications all carry a pending-export payload with a
            // stable request ID; anything else (result banners from older
            // builds included) has no retry semantics to honor on tap.
            completionHandler()
        }
    }

    // Allow notifications to show while app is in foreground
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}

@main
struct HealthMdApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var schedulingManager = SchedulingManager.shared
    @StateObject private var advancedSettings: AdvancedExportSettings
    // Read/observe canonical persisted profile identity on the tablet route;
    // do not bootstrap/apply profiles or alter legacy tablet settings/authority.
    @StateObject private var apiExportSettings: APIExportSettings
    @StateObject private var agentDataGatewaySettings: AgentDataGatewaySettings
    @StateObject private var healthKitManager = HealthKitManager.shared
    @StateObject private var syncService: SyncService
    @StateObject private var directCLIService: IPhoneDirectCLIService
    @StateObject private var directWakeManager = IPhoneDirectWakeManager()
    @StateObject private var cliExportActivity = CLIExportActivityTracker.shared
    @StateObject private var notificationExportActivity = NotificationExportActivityTracker.shared
    @StateObject private var externalIntegrationManager = ExternalIntegrationManager()
    @StateObject private var configurationProtection: ConfigurationProtectionManager
    @StateObject private var iPhoneExportRequestHandler = IPhoneExportRequestHandler()
    @StateObject private var corpusRecoveryManager = IPhoneCorpusExportRecoveryManager.shared
    @StateObject private var sharedSetupCoordinator: SharedSetupCoordinator
    @State private var hasInstalledSharedSetupURLHandler = false
    @State private var showingMyselfClaim = false
    #if DEBUG
    @StateObject private var exportPerformanceLab = IPhoneExportPerformanceLabCoordinator()
    #endif

    init() {
        RetiredAnalyticsCleanup.run()
        // UI-test methods reuse the installed app. Seed this UserDefaults-backed value before
        // constructing its StateObject so a prior protected journey cannot leak into the next one.
        if TestMode.isUITesting {
            UserDefaults.standard.set(
                TestMode.configurationProtectionEnabled,
                forKey: ConfigurationProtectionManager.storageKey
            )
        }

        let advancedSettings = AdvancedExportSettings()
        let apiExportSettings = APIExportSettings()
        let agentDataGatewaySettings = AgentDataGatewaySettings()
        let directWakeManager = IPhoneDirectWakeManager()
        let syncService = SyncService()
        _advancedSettings = StateObject(wrappedValue: advancedSettings)
        _apiExportSettings = StateObject(wrappedValue: apiExportSettings)
        _agentDataGatewaySettings = StateObject(wrappedValue: agentDataGatewaySettings)
        _directWakeManager = StateObject(wrappedValue: directWakeManager)
        _syncService = StateObject(wrappedValue: syncService)
        _directCLIService = StateObject(wrappedValue: IPhoneDirectCLIService(wakeManager: directWakeManager))
        _configurationProtection = StateObject(wrappedValue: ConfigurationProtectionManager())
        // Production Shared Setup v2 wiring: the durable Add/Replace/Undo
        // transaction and the verified destination-rebind execution gate run
        // against the standard defaults with no verification overrides. The
        // review flow's in-flow API-credential confirmation and its
        // endpoint-row creation from a user-confirmed imported URL resolve
        // the lazily built production export profile coordinator through the
        // weak bridge (ContentView registers it), and its connected-Mac rows
        // read read-only pairing facts from the shared sync service,
        // re-rendering whenever those published facts change. The default
        // Share/Save writer resolves its v2 export context through the same
        // weak bridge — flushing any debounced profile edits first — plus
        // the v2 sidecar's preserved Android extensions, so production
        // writes schema_version 2 exclusively. Unit tests construct their own
        // coordinators over isolated suites, so the app-hosted test process
        // keeps the adapter and context resolver absent and the fail-closed
        // no-adapter behavior stays observable.
        let sharedSetupV2Service = TestMode.isUnitTesting
            ? nil
            : SharedSetupV2TransactionAdapter()
        _sharedSetupCoordinator = StateObject(wrappedValue: SharedSetupCoordinator(
            v2Adapter: sharedSetupV2Service.map { service in
                SharedSetupV2CoordinatorAdapter.production(
                    service,
                    exportProfiles: { SharedSetupV2ExportProfileBridge.current },
                    connectedMacState: {
                        SharedSetupV2ConnectedMacState(syncService: syncService)
                    },
                    connectedMacStateChanges: {
                        SharedSetupV2CoordinatorAdapter
                            .connectedMacFactChanges(syncService: syncService)
                    }
                )
            },
            v2ExportContext: {
                guard let exportProfiles = SharedSetupV2ExportProfileBridge.current,
                      let service = sharedSetupV2Service else {
                    return nil
                }
                return try SharedSetupV2ExportContext.production(
                    exportProfiles: exportProfiles,
                    service: service
                )
            }
        ))

        configureTransparentTabBarAppearance()

        // Register defaults for local Mac destination compatibility.
        UserDefaults.standard.register(defaults: [
            "autoSyncAfterExport": false
        ])

        if TestMode.isUnitTesting {
            return
        }

        #if DEBUG
        if MarketingCapture.isIAPReviewActive {
            configureIAPReviewMode()
            return
        }

        if MarketingCapture.isActive {
            configureMarketingMode()
            return
        }
        #endif

        if TestMode.isUITesting {
            configureTestMode(syncService: syncService)
            return
        }

        // Register background tasks at app launch - must happen before app finishes launching
        Task { @MainActor in
            SchedulingManager.shared.registerBackgroundTask()
            SchedulingManager.shared.restoreSchedulesSwitchedOffWhileProfilesWereHidden()

            // Restored profile schedules also need local fallbacks, the
            // HealthKit delivery callback, and APNs registration/schedule sync.
            // The legacy schedule is disabled after profile migration.
            if SchedulingManager.shared.isSchedulingActive {
                SchedulingManager.shared.refreshScheduledAutomation()
            }
        }
    }

    private func configureTransparentTabBarAppearance() {
        // Intentional: the bottom tab bar should remain transparent in both
        // light and dark mode. UIKit's default/material tab bar background can
        // appear as a grey footer, especially in light mode, so keep every
        // appearance slot clear and shadowless.
        let appearance = UITabBarAppearance()
        appearance.configureWithTransparentBackground()
        appearance.backgroundColor = .clear
        appearance.backgroundEffect = nil
        appearance.shadowColor = .clear

        let tabBar = UITabBar.appearance()
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
        tabBar.backgroundColor = .clear
        tabBar.isTranslucent = true
    }

    #if DEBUG
    /// Configure the app for marketing screenshot capture.
    /// Sets up the same deterministic state as test mode so screens look populated.
    private func configureMarketingMode() {
        Task { @MainActor in
            healthKitManager.isAuthorized = true
            PurchaseManager.shared.setUnlocked(true)
            UserDefaults.standard.set(true, forKey: "syncEnabled")
            syncService.connectionState = .connected
            syncService.connectedPeerName = "Test Mac"
            let capabilities = SyncPeerCapabilities.current(platform: .macOS)
            syncService.remoteCapabilities = capabilities
            syncService.macDestinationStatus = MacDestinationStatus(
                isConnected: true,
                isReadyForExports: true,
                destinationFolderSelected: true,
                folderAccessHealthy: true,
                destinationDisplayName: "Test Mac",
                destinationPathForDisplay: "/Users/cody/Health",
                lastError: nil,
                activeJobID: nil,
                capabilities: capabilities
            )
            var schedule = schedulingManager.schedule
            schedule.isEnabled = true
            schedulingManager.schedule = schedule
            UserDefaults.standard.set(true, forKey: "hasCompletedOnboarding")
        }
    }

    /// Configure only the state needed to present the paywall for App Store
    /// Connect IAP review screenshots. Unlike the broader marketing capture,
    /// this keeps the purchase locked so the screenshot reflects the real gate.
    private func configureIAPReviewMode() {
        Task { @MainActor in
            healthKitManager.isAuthorized = true
            PurchaseManager.shared.setFreeExportsUsed(PurchaseManager.freeExportLimit)
            UserDefaults.standard.set(true, forKey: "hasCompletedOnboarding")
        }
    }
    #endif

    /// Configure deterministic test state from launch environment variables.
    /// Skips all real HealthKit, StoreKit, and network interactions.
    private func configureTestMode(syncService: SyncService) {
        // UI tests reuse the installed app between methods, so establish the
        // requested launch state instead of inheriting an earlier journey.
        UserDefaults.standard.set(TestMode.hasCompletedOnboarding, forKey: "hasCompletedOnboarding")
        if TestMode.showsReleaseNotes {
            HealthMdReleaseNotes.resetSeenVersionForUITesting()
        }

        // Configuration protection is UserDefaults-backed, so establish it synchronously before
        // the first scene renders; other deterministic manager state can be applied asynchronously.
        UserDefaults.standard.set(
            TestMode.configurationProtectionEnabled,
            forKey: ConfigurationProtectionManager.storageKey
        )

        // Export profiles, their scheduled entries, and their destination
        // bindings are UserDefaults-backed stores created after this reset
        // was written; clear them so a UI-test journey never inherits profile
        // state from an earlier journey on the same install. Shared Setup v2
        // sidecar/blocked/Undo state is the same kind of profile state.
        UserDefaults.standard.removeObject(forKey: ExportProfilePersistence.legacyListKey)
        UserDefaults.standard.removeObject(forKey: ExportProfilePersistence.legacyActiveIDKey)
        UserDefaults.standard.removeObject(forKey: ExportProfilePersistence.envelopeKey)
        UserDefaults.standard.removeObject(forKey: ExportProfilePersistence.activeIDKey)
        UserDefaults.standard.removeObject(forKey: "scheduledExportEntries.list")
        UserDefaults.standard.removeObject(forKey: "exportProfileDestinations.vaults")
        UserDefaults.standard.removeObject(forKey: "exportProfileDestinations.apiEndpoints")
        UserDefaults.standard.removeObject(
            forKey: SharedSetupV2ProfileTransaction.profileStateKey
        )
        UserDefaults.standard.removeObject(
            forKey: SharedSetupV2ProfileTransaction.blockedProfileIDsKey
        )
        UserDefaults.standard.removeObject(
            forKey: SharedSetupV2ProfileTransaction.undoKey
        )
        UserDefaults.standard.removeObject(forKey: ClinicManagedProfile.profileIDKey)
        UserDefaults.standard.removeObject(forKey: ClinicFocusedMode.key)

        // A folder chosen through Files in an earlier journey must not reach onboarding,
        // which renders before ContentView applies UITEST_VAULT_SELECTED.
        if !TestMode.vaultSelected {
            VaultManager().clearVaultFolder()
        }

        // Capture the existing sync service and use the canonical singletons,
        // not StateObject wrappers whose scene storage may not be installed yet.
        Task { @MainActor in
            // HealthKit: set authorization state without showing dialogs
            HealthKitManager.shared.isAuthorized = TestMode.healthAuthorized
            UserDefaults.standard.set(ExportTargetSelection.localIPhoneFolder.rawValue, forKey: ExportTargetSelection.storageKey)

            // Purchase: set unlock/quota state without StoreKit
            if TestMode.purchaseUnlocked {
                PurchaseManager.shared.setUnlocked(true)
                if let raw = TestMode.subscriptionOptionRawValue,
                   let option = HealthMdPurchaseOption(rawValue: raw) {
                    PurchaseManager.shared.setUnlockedProductID(option.productID)
                    PurchaseManager.shared.setSubscriptionRenewalForTesting(SubscriptionRenewal(
                        willAutoRenew: TestMode.subscriptionAutoRenews,
                        date: Date().addingTimeInterval(30 * 24 * 3600)))
                }
            }
            if TestMode.lifetimeRenewingSubscription {
                PurchaseManager.shared.seedLifetimeWithRenewingSubscriptionForTesting()
            }
            PurchaseManager.shared.setFreeExportsUsed(TestMode.freeExportsUsed)

            // Sync: set connection/Mac-export state without Multipeer.
            syncService.configureForUITestingIfNeeded()

            // Schedule: set enabled state
            if TestMode.scheduleEnabled {
                let schedulingManager = SchedulingManager.shared
                var schedule = schedulingManager.schedule
                schedule.isEnabled = true
                schedulingManager.schedule = schedule
            }
            #if DEBUG
            // Synthetic clinic daily connection (fake licensing, launch-generated key).
            if let synthetic = ClinicTestLicensing.shared {
                await synthetic.seed(ClinicSponsorshipManager.shared)
                if TestMode.clinicScenario == "left" {
                    await ClinicSyncDoorbellManager.shared.simulateRequestTappedAfterLeavingForUITesting()
                } else if TestMode.clinicSyncTapResult != nil {
                    await ClinicSyncDoorbellManager.shared.simulateTappedRequestForUITesting()
                }
            }
            #endif
        }
    }

    var body: some Scene {
        WindowGroup {
            PurchaseAccessGate {
                ContentView()
            }
            #if DEBUG
            .overlay(alignment: .top) {
                if TestMode.runsLockPendingRecoveryProbe { LockPendingRecoveryProbeOverlay() }
            }
            .scrawl()
            #endif
            .environmentObject(schedulingManager)
            .environmentObject(healthKitManager)
            .environmentObject(syncService)
            .environmentObject(directCLIService)
            .environmentObject(directWakeManager)
            .environmentObject(externalIntegrationManager)
            .environmentObject(corpusRecoveryManager)
            .environmentObject(advancedSettings)
            .environmentObject(apiExportSettings)
            .environmentObject(agentDataGatewaySettings)
            .environmentObject(sharedSetupCoordinator)
            .modifier(ClinicRootPresentation())
            .sheet(isPresented: $showingMyselfClaim) {
                MyselfClaimView(app: "health.md")
            }
            .sheet(isPresented: $sharedSetupCoordinator.isFlowPresented) {
                SharedSetupFlowView(coordinator: sharedSetupCoordinator)
            }
            .alert("Shared Setup", isPresented: Binding(
                get: { sharedSetupCoordinator.errorMessage != nil },
                set: { if !$0 { sharedSetupCoordinator.errorMessage = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(sharedSetupCoordinator.errorMessage ?? "")
            }
                        .environmentObject(configurationProtection)
            // Keep native bordered controls aligned with the 6px Geist control radius
            // instead of SwiftUI's default capsule shape.
            .buttonBorderShape(.roundedRectangle(radius: GeistRadius.sm))
            .safeAreaInset(edge: .top, spacing: 0) {
                Group {
                    if let snapshot = notificationExportActivity.snapshot {
                        NotificationExportActivityBanner(
                            snapshot: snapshot,
                            onCancel: snapshot.phase.allowsCancellation
                                ? { schedulingManager.cancelNotificationExport(operationID: snapshot.operationID) }
                                : nil
                        )
                    } else if let snapshot = cliExportActivity.snapshot {
                        CLIExportActivityBanner(snapshot: snapshot)
                    }
                }
                .padding(.horizontal, Spacing.md)
                .padding(.top, Spacing.s2)
                .padding(.bottom, Spacing.s1)
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
            .animation(
                reduceMotion ? nil : AnimationTimings.standard,
                value: notificationExportActivity.snapshot?.operationID
            )
            .animation(
                reduceMotion ? nil : AnimationTimings.standard,
                value: cliExportActivity.snapshot?.jobID
            )
            .overlay(alignment: .top) {
                ConfigurationProtectionToast(configurationProtection: configurationProtection)
                    .padding(.horizontal, Spacing.md)
                    .padding(.top, Spacing.s2)
                    .animation(
                        reduceMotion ? nil : AnimationTimings.standard,
                        value: configurationProtection.blockedChangeToastID
                    )
            }
            .zIndex(configurationProtection.blockedChangeToastID == nil ? 0 : 1)
            #if DEBUG
            .sheet(isPresented: $exportPerformanceLab.isConfirmationPresented) {
                IPhoneExportPerformanceLabConfirmationView(
                    coordinator: exportPerformanceLab,
                    start: {
                        let externalIntegrations: ExternalIntegrationDailyRecordProviding? =
                            ConnectedAppsFeature.isEnabled ? externalIntegrationManager : nil
                        exportPerformanceLab.start(
                            healthKitManager: healthKitManager,
                            syncService: syncService,
                            externalIntegrations: externalIntegrations
                        )
                    }
                )
            }
            .geistDialog(
                isPresented: $exportPerformanceLab.isAPISetupConfirmationPresented,
                title: Text("Configure Private Export Sink?"),
                message: Text(exportPerformanceLab.apiSetupSummary),
                actions: [
                    .cancel {
                        exportPerformanceLab.completeInitialAPISetup(approved: false)
                    },
                    .action("Configure") {
                        exportPerformanceLab.completeInitialAPISetup(approved: true)
                    }
                ]
            )
            .fileImporter(
                isPresented: $exportPerformanceLab.isLocalSetupPresented,
                allowedContentTypes: [.folder],
                allowsMultipleSelection: false
            ) { result in
                exportPerformanceLab.completeLocalSetup(result)
            }
            #endif
            .keepsScreenAwake(
                while: cliExportActivity.keepsScreenAwake
                    || notificationExportActivity.keepsScreenAwake
            )
            .task {
                guard !TestMode.isUnitTesting else { return }
                CLIExportLiveActivityController.shared.reconcile(with: cliExportActivity.snapshot)
                corpusRecoveryManager.configure(
                    syncService: syncService,
                    healthKitManager: healthKitManager,
                    externalIntegrations: externalIntegrationManager
                )
                setupSyncMessageHandler()
                corpusRecoveryManager.applicationDidBecomeActive()
                directCLIService.exportRequestHandler = { request, binding, negotiation, channel, protocolAuthority in
                    await IPhoneDirectExportCoordinator.shared.handle(
                        request,
                        peerBinding: binding,
                        negotiation: negotiation,
                        channel: channel,
                        protocolAuthority: protocolAuthority,
                        healthKitManager: healthKitManager,
                        externalIntegrations: externalIntegrationManager
                    )
                }
                directCLIService.cancelHandler = { jobID in
                    IPhoneDirectExportCoordinator.shared.cancelWithReceipt(jobID: jobID)
                }
                directCLIService.queryRequestHandler = { [weak directCLIService] request, channel, protocolAuthority in
                    guard let sourceInstallationID = directCLIService?.querySourceInstallationID else { return }
                    await IPhoneDirectQueryCoordinator.shared.handle(
                        request,
                        channel: channel,
                        protocolAuthority: protocolAuthority,
                        sourceInstallationID: sourceInstallationID,
                        healthKitManager: healthKitManager
                    )
                }
                directCLIService.statusProvider = {
                    await PurchaseManager.shared.refreshStatus()
                    let protectedDataAvailable = UIApplication.shared.isProtectedDataAvailable
                    let exportInProgress = IPhoneDirectExportCoordinator.shared.isExporting
                    let queryInProgress = IPhoneDirectQueryCoordinator.shared.isQuerying
                    let canStartOperation = protectedDataAvailable
                        && healthKitManager.isAuthorized
                        && PurchaseManager.shared.canExport
                        && !exportInProgress
                        && !queryInProgress
                    let message: String
                    if !protectedDataAvailable {
                        message = "Unlock iPhone before starting a direct export."
                    } else if !healthKitManager.isAuthorized {
                        message = "Authorize Health access before starting a direct export."
                    } else if !PurchaseManager.shared.canExport {
                        message = "Active access is required. Start an eligible trial, subscribe, buy Lifetime, or restore a purchase."
                    } else if exportInProgress || queryInProgress {
                        message = "Another direct operation is already active."
                    } else {
                        message = "Direct queries, raw extraction, and file exports are available."
                    }
                    return DirectIPhoneStatus(
                        name: UIDevice.current.name,
                        appActive: true,
                        protectedDataAvailable: protectedDataAvailable,
                        exportInProgress: exportInProgress,
                        canTriggerRawExports: canStartOperation,
                        canTriggerFileExports: canStartOperation,
                        queryInProgress: queryInProgress,
                        canTriggerQueries: canStartOperation,
                        activeJobID: IPhoneDirectExportCoordinator.shared.currentJobID,
                        activeQueryRequestID: IPhoneDirectQueryCoordinator.shared.activeRequestID,
                        message: message
                    )
                }
                if scenePhase == .active {
                    directCLIService.applicationDidBecomeActive()
                }

                // Start advertising if sync was previously enabled
                if UserDefaults.standard.bool(forKey: "syncEnabled") {
                    syncService.startAdvertising()
                    syncService.restoreSavedManualIPConnectionIfNeeded()
                }

                // Configure this last. AppDelegate callbacks may already be
                // waiting on cold launch, and Connected Mac exports require the
                // message handler and reconnect attempt above to exist first.
                schedulingManager.configureScheduledExportDependencies(
                    syncService: syncService,
                    externalIntegrations: externalIntegrationManager
                )
            }
            // Universal links (https://healthmd.app/c/#<code>): only the join preview, never a redeem.
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                _ = ClinicJoinRouter.shared.handle(userActivity: activity)
            }
            .onOpenURL { url in
                #if DEBUG
                if url.host == "scrawl" || url.host == "tether" { return }
                #endif
                // Clinic invitation links only fill in the code and show the preview.
                if ClinicJoinRouter.shared.handle(url: url) { return }
                if url.scheme == "healthmd", url.host == "myself", url.path == "/claim",
                   url.user == nil, url.password == nil, url.port == nil,
                   url.query == nil, url.fragment == nil {
                    if MyselfClaimFeature.isEnabled { showingMyselfClaim = true }
                    return
                }
                if sharedSetupCoordinator.handleOpenURL(url, cold: !hasInstalledSharedSetupURLHandler) {
                    hasInstalledSharedSetupURLHandler = true
                    return
                }
                #if DEBUG
                if exportPerformanceLab.handle(url: url) {
                    if exportPerformanceLab.canAutonomouslyStart {
                        let externalIntegrations: ExternalIntegrationDailyRecordProviding? =
                            ConnectedAppsFeature.isEnabled ? externalIntegrationManager : nil
                        exportPerformanceLab.start(
                            healthKitManager: healthKitManager,
                            syncService: syncService,
                            externalIntegrations: externalIntegrations
                        )
                    }
                    return
                }
                #endif
                guard IPhoneDirectCLIPairingLink(url: url) != nil else { return }
                directCLIService.rejectExternalPairingLink()
            }
            .onAppear { hasInstalledSharedSetupURLHandler = true }
            .onChange(of: scenePhase, initial: true) { _, phase in
                // UIScene apps need scene facts: UIApplication delegate callbacks
                // alone do not reliably observe their foreground transitions.
                let callback: String
                switch phase {
                case .active: callback = "ios_scene_phase_active"
                case .inactive: callback = "ios_scene_phase_inactive"
                case .background: callback = "ios_scene_phase_background"
                @unknown default: return
                }
                DiagnosticRecorder.shared.record(.nativeLifecycle, fields: [.nativeCallback: .text(callback)])
                // Anonymous setup counts: the first foreground resolves the region and
                // sends what an earlier launch left; going to the background sends the rest.
                switch phase {
                case .active: Task { await AppMilestoneRecorder.shared.start() }
                case .background: Task { await AppMilestoneRecorder.shared.flush() }
                default: break
                }
            }
            .onChange(of: scenePhase) { _, phase in
                guard !TestMode.suppressesRuntimeServices else { return }
                switch phase {
                case .active:
                    syncService.restoreSavedManualIPConnectionIfNeeded()
                    directCLIService.applicationDidBecomeActive()
                case .inactive:
                    directCLIService.applicationWillResignActive()
                case .background:
                    #if DEBUG
                    exportPerformanceLab.applicationDidEnterBackground()
                    #endif
                    IPhoneDirectQueryCoordinator.shared.clearCachedContext()
                    directCLIService.applicationDidEnterBackground()
                @unknown default:
                    directCLIService.applicationWillResignActive()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .resetMacConnectionState)) { _ in
                iPhoneExportRequestHandler.resetLingeringState(syncService: syncService)
                syncService.disconnect()
                syncService.forgetSavedManualIPConnection()
            }
            .onChange(of: syncService.connectionState) { _, state in
                switch state {
                case .connected:
                    iPhoneExportRequestHandler.clearStaleActiveRequest(syncService: syncService)
                    corpusRecoveryManager.handlePeerConnected()
                case .disconnected:
                    corpusRecoveryManager.handlePeerDisconnected()
                case .connecting:
                    break
                }
            }
            .onChange(of: syncService.canExportToConnectedMac) { _, isReady in
                guard isReady else { return }
                Task { @MainActor in
                    await schedulingManager.resumePendingConnectedMacExportsIfReady()
                }
            }
        }
    }

    // MARK: - Sync Message Handling (iOS side)

    private func setupSyncMessageHandler() {
        AppleContextPhoneClient.shared.install(syncService)
        syncService.onMessageReceived = { message in
            if case .appleContext(let contextMessage) = message {
                AppleContextPhoneClient.shared.receive(contextMessage)
                return
            }
            // Validate Mac accounting synchronously at the app ingress. The
            // asynchronous router receives a typed validated/rejected input, so
            // no raw result can cancel waiters or reach event subscribers first.
            let macExportResultIngress: MacExportResultIngress.Input?
            if case .macExportResult(let payload) = message {
                macExportResultIngress = MacExportResultIngress.validate(payload)
            } else {
                macExportResultIngress = nil
            }
            Task { @MainActor in
                switch message {
                case .appleContext: break // persisted synchronously at ingress
                case .requestData(let dates):
                    self.syncService.isSyncing = true
                    await HealthKitQueryExecutionController.withController {
                        await self.handleDataRequest(dates: dates)
                    }
                    self.syncService.isSyncing = false
                case .requestAllData:
                    self.syncService.isSyncing = true
                    await HealthKitQueryExecutionController.withController {
                        await self.handleAllDataRequest()
                    }
                    self.syncService.isSyncing = false
                case .ping:
                    self.syncService.send(.pong)
                case .pong:
                    break // Keepalive response
                case .hello(let capabilities):
                    self.syncService.remoteCapabilities = capabilities
                    self.corpusRecoveryManager.handlePeerConnected()
                case .macStatus(let status):
                    self.syncService.macDestinationStatus = status
                case .macExportAccepted(let acknowledgement):
                    CLIExportActivityTracker.shared.setMessage(
                        jobID: acknowledgement.jobID,
                        phase: .transferring,
                        message: acknowledgement.message ?? "The Mac accepted the CLI export."
                    )
                    self.syncService.publishMacExportMessage(message)
                case .macExportProgress(let progress):
                    SchedulingManager.shared.handleScheduledMacExportProgress(progress)
                    CLIExportActivityTracker.shared.updateMac(progress)
                    self.syncService.publishMacExportMessage(message)
                case .macExportResult:
                    guard let macExportResultIngress else { return }
                    _ = await MacExportResultIngress.handle(
                        macExportResultIngress,
                        cancelWaiters: { jobID in
                            self.syncService.cancelMacExportStreamAckWaiters(jobID: jobID)
                        },
                        completeScheduledResult: { result in
                            let handled = SchedulingManager.shared.completeScheduledMacExport(
                                with: result
                            )
                            if handled {
                                self.syncService.isSyncing = false
                                self.corpusRecoveryManager.markCompletionRecorded(jobID: result.jobID)
                            }
                            return handled
                        },
                        completeRequestResult: { result in
                            let handled = self.iPhoneExportRequestHandler.complete(with: result)
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        completeRecoveredScheduledResult: { result in
                            let handled = await SchedulingManager.shared
                                .completeRecoveredScheduledMacExport(with: result)
                            if handled {
                                self.syncService.isSyncing = false
                                self.corpusRecoveryManager.markCompletionRecorded(jobID: result.jobID)
                            }
                            return handled
                        },
                        completeRecoveredRequestResult: { result in
                            let handled = self.corpusRecoveryManager
                                .recordRecoveredMacRequestCompletion(result)
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        publishResult: { result in
                            self.corpusRecoveryManager.recordRecoveredCompletion(result)
                            self.syncService.publishMacExportMessage(.macExportResult(result))
                        },
                        completeScheduledFailure: { failure in
                            let handled = SchedulingManager.shared.completeScheduledMacExport(
                                with: failure
                            )
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        completeRequestFailure: { failure in
                            let handled = self.iPhoneExportRequestHandler.complete(with: failure)
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        completeRecoveredScheduledFailure: { failure in
                            let handled = await SchedulingManager.shared
                                .completeRecoveredScheduledMacExport(with: failure)
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        completeRecoveredRequestFailure: { failure in
                            guard let jobID = failure.jobID else { return false }
                            let handled = self.corpusRecoveryManager
                                .rejectRecoveredMacRequestCompletion(
                                    jobID: jobID,
                                    message: failure.message
                                )
                            if handled { self.syncService.isSyncing = false }
                            return handled
                        },
                        publishFailure: { failure in
                            self.syncService.publishMacExportMessage(.macExportFailed(failure))
                        }
                    )
                case .macExportFailed(let failure):
                    if let jobID = failure.jobID {
                        self.syncService.cancelMacExportStreamAckWaiters(jobID: jobID)
                    }
                    if SchedulingManager.shared.completeScheduledMacExport(with: failure) {
                        self.syncService.isSyncing = false
                    }
                    if self.iPhoneExportRequestHandler.complete(with: failure) {
                        self.syncService.isSyncing = false
                    }
                    self.syncService.publishMacExportMessage(message)
                case .iphoneExportRequest(let request):
                    let externalIntegrations: ExternalIntegrationDailyRecordProviding? = ConnectedAppsFeature.isEnabled ? self.externalIntegrationManager : nil
                    await self.iPhoneExportRequestHandler.handle(
                        request,
                        syncService: self.syncService,
                        healthKitManager: self.healthKitManager,
                        externalIntegrations: externalIntegrations
                    )
                case .iphoneExportRejected(let failure):
                    if let jobID = failure.jobID {
                        self.syncService.cancelMacExportStreamAckWaiters(jobID: jobID)
                    }
                    self.iPhoneExportRequestHandler.completeRejected(jobID: failure.jobID)
                    self.syncService.publishMacExportMessage(message)
                case .macExportStreamChunkAck(let ack):
                    if !self.syncService.resolveMacExportStreamChunkAck(ack) {
                        _ = self.iPhoneExportRequestHandler.handleStreamChunkAck(ack)
                        self.syncService.publishMacExportMessage(message)
                    }
                case .connectedTransferAck(let acknowledgement):
                    _ = self.syncService.resolveConnectedTransferAck(acknowledgement)
                case .connectedTransferFinalAck(let acknowledgement):
                    _ = self.syncService.resolveConnectedTransferFinalAck(acknowledgement)
                case .connectedTransferAbort(let abort):
                    self.syncService.recordConnectedTransferAbort(abort)
                    _ = self.iPhoneExportRequestHandler.handleConnectedTransferAbort(
                        abort,
                        syncService: self.syncService
                    )
                    _ = SchedulingManager.shared.handleScheduledConnectedTransferAbort(abort)
                case .iphoneExportCancel(let jobID):
                    if self.iPhoneExportRequestHandler.cancel(jobID: jobID, syncService: self.syncService) {
                        self.syncService.isSyncing = false
                    }
                case .connectedCorpusTransferDisposition(let disposition):
                    _ = self.syncService.resolveConnectedCorpusDisposition(disposition)
                case .connectedCorpusTransferFinalAck(let acknowledgement):
                    _ = self.syncService.resolveConnectedCorpusFinalAck(acknowledgement)
                case .connectedCorpusTransferCancel(let cancel):
                    if self.corpusRecoveryManager.journal(jobID: cancel.jobID) != nil {
                        await self.corpusRecoveryManager.acknowledgeRemoteCancellation(
                            cancel,
                            syncService: self.syncService
                        )
                        self.syncService.isSyncing = false
                    } else if self.iPhoneExportRequestHandler.cancel(
                        jobID: cancel.jobID,
                        syncService: self.syncService
                    ) {
                        self.syncService.isSyncing = false
                    } else {
                        self.syncService.send(.connectedCorpusTransferCancelAck(ConnectedCorpusTransferCancelAck(
                            sessionID: cancel.sessionID,
                            jobID: cancel.jobID,
                            accepted: false,
                            acknowledgedAt: Date(),
                            message: "No matching iPhone corpus producer is active."
                        )))
                    }
                case .connectedCorpusTransferCancelAck(let acknowledgement):
                    _ = self.syncService.resolveConnectedCorpusCancelAck(acknowledgement)
                case .connectedCorpusStatus:
                    break // The iPhone is the durable producer and sends these snapshots to the Mac.
                case .iphoneExportAccepted, .iphoneExportPreparationProgress, .iphoneExportRawData:
                    break // iOS sends these for Mac-initiated export requests
                case .healthData, .syncProgress, .macExportRequest, .macExportCancel,
                     .macExportStreamStart, .macExportStreamChunk,
                     .macExportStreamComplete, .macExportStreamAbort,
                     .connectedTransferStart, .connectedTransferChunk, .connectedTransferComplete,
                     .connectedCorpusTransferOpen, .connectedCorpusTransferFinalize:
                    break // iOS sends these Mac-bound transfer messages.
                }
            }
        }
    }

    /// Fetch health data from HealthKit for the requested dates and send to the connected Mac.
    private func handleDataRequest(dates: [Date]) async {
        let captureContext = AppleSleepCaptureContext.resolve(attribution: healthKitManager.sleepDayAttribution)
        do { try captureContext.requireShippedProfile() }
        catch { syncService.lastError = error.localizedDescription; return }
        var records: [HealthData] = []

        for date in dates {
            do {
                let data = try await healthKitManager.fetchHealthData(for: date, captureContext: captureContext)
                if data.hasAnyData {
                    records.append(data)
                }
            } catch is CancellationError {
                return
            } catch {
                // Skip dates that fail — don't block the entire sync
                continue
            }
        }

        guard !records.isEmpty else { return }

        let payload = SyncPayload(
            deviceName: UIDevice.current.name,
            syncTimestamp: Date(),
            healthRecords: records
        )

        syncService.sendLargePayload(.healthData(payload))
    }

    /// Handle a request for ALL available health data.
    /// Discovers the earliest HealthKit data date and sends data in batches with progress updates.
    private func handleAllDataRequest() async {
        let captureContext = AppleSleepCaptureContext.resolve(attribution: healthKitManager.sleepDayAttribution)
        do { try captureContext.requireShippedProfile() }
        catch { syncService.lastError = error.localizedDescription; return }
        // Find the earliest date with health data
        guard let earliestDate = await healthKitManager.findEarliestHealthDataDate() else {
            // No data found — send a completion progress message
            syncService.send(.syncProgress(SyncProgressInfo(
                totalDays: 0, processedDays: 0, recordsInBatch: 0,
                isComplete: true, message: "No health data found on this device."
            )))
            return
        }

        let calendar = Calendar.current
        let startDate = calendar.startOfDay(for: earliestDate)
        let endDate = calendar.startOfDay(for: Date())

        // Build the full list of dates
        var allDates: [Date] = []
        var current = startDate
        while current <= endDate {
            allDates.append(current)
            current = calendar.date(byAdding: .day, value: 1, to: current) ?? endDate.addingTimeInterval(1)
        }

        let totalDays = allDates.count

        // Send initial progress
        syncService.send(.syncProgress(SyncProgressInfo(
            totalDays: totalDays, processedDays: 0, recordsInBatch: 0,
            isComplete: false, message: "Starting all-time sync (\(totalDays) days)…"
        )))

        // Process in batches of 30 days to balance memory usage and transfer reliability
        let batchSize = 30
        var processedDays = 0

        for batchStart in stride(from: 0, to: allDates.count, by: batchSize) {
            let batchEnd = min(batchStart + batchSize, allDates.count)
            let batchDates = Array(allDates[batchStart..<batchEnd])

            var records: [HealthData] = []
            for date in batchDates {
                do {
                    let data = try await healthKitManager.fetchHealthData(for: date, captureContext: captureContext)
                    if data.hasAnyData {
                        records.append(data)
                    }
                } catch is CancellationError {
                    return
                } catch {
                    continue
                }
            }

            processedDays += batchDates.count

            // Send this batch of records if any had data
            if !records.isEmpty {
                let payload = SyncPayload(
                    deviceName: UIDevice.current.name,
                    syncTimestamp: Date(),
                    healthRecords: records
                )
                syncService.sendLargePayload(.healthData(payload))

                // Small delay to let the transfer complete before sending progress
                try? await Task.sleep(for: .milliseconds(200))
            }

            // Send progress update
            let isComplete = processedDays >= totalDays
            syncService.send(.syncProgress(SyncProgressInfo(
                totalDays: totalDays,
                processedDays: processedDays,
                recordsInBatch: records.count,
                isComplete: isComplete,
                message: isComplete
                    ? "Sync complete!"
                    : "Syncing… \(processedDays)/\(totalDays) days"
            )))

            // Small delay between batches to avoid overwhelming the connection
            if !isComplete {
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }
}
