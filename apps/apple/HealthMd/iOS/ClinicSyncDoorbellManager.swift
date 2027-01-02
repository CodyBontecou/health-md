import Combine
import CryptoKit
import Foundation
import os.log
import UserNotifications

/// Clinic sync requests (clinic-sponsorship contract, "delegated doorbell").
///
/// When the patient separately allows it, the phone registers a `delegated-sync` doorbell with
/// the RFC-0005 wake service and hands its key to the approved clinic endpoint. The clinic can
/// then ring it; the wake service shows a fixed, device-localized notification, and only the
/// patient's tap runs a clinic export. The wake service never learns about the clinic, and a
/// ring never uploads, changes settings, or grants access by itself.
/// Result of the clinic export a tapped refresh request runs.
enum ClinicSyncExportOutcome: Equatable {
    case sent
    /// The daily data arrived; the lab results did not.
    case sentWithoutLabResults
    case failed(String)
}

/// The in-app "Sending your latest data" / sent / failed screens after a tapped request.
struct ClinicSyncRun: Equatable, Identifiable {
    enum Phase: Equatable {
        case sending
        case sent(Date)
        case failed(String)
    }

    let id = UUID()
    let wakeID: String
    let clinicName: String
    var phase: Phase
}

@MainActor
final class ClinicSyncDoorbellManager: ObservableObject {
    static let shared: ClinicSyncDoorbellManager = {
        #if DEBUG
        if TestMode.clinicScenario != nil { return ClinicSyncDoorbellManager.syntheticForUITesting() }
        #endif
        return ClinicSyncDoorbellManager(observeClinicStatus: true)
    }()

    nonisolated static let notificationCategory = "HEALTHMD_SYNC_REQUEST"
    nonisolated static let notificationKind = "delegated-sync-request"
    nonisolated static let messageType = "clinic-sync-doorbell.v1"
    nonisolated static let wakeService = "https://healthmd-wake.costream.workers.dev"
    static let pendingRevocationKey = "clinicSyncDoorbellPendingRevocation"

    enum State: Equatable {
        case disabled
        case updating
        case enabled
        case unavailable(reason: String)
    }

    @Published private(set) var state: State = .disabled
    /// Non-nil while the sync screens are shown for a tapped request.
    @Published var run: ClinicSyncRun?

    private let store: any ClinicSyncDoorbellStoring
    private let worker: any ClinicSyncWakeServing
    private let messenger: any ClinicSyncControlSending
    private let defaults: UserDefaults
    private let deviceToken: @MainActor () -> String?
    private let requestNotificationAuthorization: @MainActor () async -> Bool
    private let registerForPushNotifications: @MainActor () async -> Void
    private let clinicStatus: @MainActor () -> ClinicSponsorshipStatus
    private let renewClinic: @MainActor () async -> Void
    private let showsSyncScreens: Bool
    private let runClinicExport: @MainActor (_ endpoint: String) async -> ClinicSyncExportOutcome
    private let postResult: @MainActor (_ message: String) async -> Void
    private var statusObservation: AnyCancellable?
    private var reconciling = false
    private let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "ClinicSync")

    init(
        store: any ClinicSyncDoorbellStoring = ClinicSyncDoorbellKeychain(),
        worker: (any ClinicSyncWakeServing)? = nil,
        messenger: (any ClinicSyncControlSending)? = nil,
        defaults: UserDefaults = .standard,
        deviceToken: (@MainActor () -> String?)? = nil,
        requestNotificationAuthorization: (@MainActor () async -> Bool)? = nil,
        registerForPushNotifications: (@MainActor () async -> Void)? = nil,
        clinicStatus: (@MainActor () -> ClinicSponsorshipStatus)? = nil,
        renewClinic: (@MainActor () async -> Void)? = nil,
        runClinicExport: (@MainActor (String) async -> ClinicSyncExportOutcome)? = nil,
        postResult: (@MainActor (String) async -> Void)? = nil,
        observeClinicStatus: Bool = false,
        showsSyncScreens: Bool = ClinicAccessFeature.isEnabled
    ) {
        self.showsSyncScreens = showsSyncScreens
        let push = PushRegistrationManager.shared
        self.store = store
        self.worker = worker ?? DirectWakeWorkerClient(pushRegistration: push)
        self.messenger = messenger ?? APIExportClinicControlSender()
        self.defaults = defaults
        self.deviceToken = deviceToken ?? { push.lastDeviceTokenHex }
        self.requestNotificationAuthorization = requestNotificationAuthorization ?? {
            let center = UNUserNotificationCenter.current()
            return (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
        }
        self.registerForPushNotifications = registerForPushNotifications ?? {
            await push.registerForRemoteNotificationsIfNeeded()
        }
        self.renewClinic = renewClinic ?? { await ClinicSponsorshipManager.shared.refresh() }
        self.clinicStatus = clinicStatus ?? { ClinicSponsorshipManager.shared.status }
        self.runClinicExport = runClinicExport ?? ClinicSyncDoorbellManager.exportClinicProfile
        self.postResult = postResult ?? ClinicSyncDoorbellManager.postLocalResult
        if store.load() != nil { state = .enabled }
        if observeClinicStatus {
            statusObservation = ClinicSponsorshipManager.shared.$status
                .removeDuplicates()
                .sink { [weak self] _ in Task { @MainActor in await self?.reconcile() } }
        }
    }

    var isEnabled: Bool { store.load() != nil }
    var heldWakeID: String? { store.load()?.wakeID }

    /// Requests are possible only for an active sponsorship with authorized sharing, and (S6) only
    /// when the clinic's policy allows refresh requests. A revision-2 clinic without an applied
    /// policy allows none; a v1 clinic (no policy) keeps the v1 doorbell.
    var canEnable: Bool { Self.allowsRequests(clinicStatus()) }

    nonisolated static func allowsRequests(_ status: ClinicSponsorshipStatus) -> Bool {
        guard status.active, status.sharingAuthorized, status.endpoint != nil else { return false }
        if let policy = status.policy { return policy.refreshRequests }
        return !status.revision2
    }

    func enable() async {
        guard state != .updating, store.load() == nil else { return }
        let status = clinicStatus()
        guard Self.allowsRequests(status), let endpoint = status.endpoint,
              let endpointURL = URL(string: endpoint) else {
            state = .unavailable(reason: String(localized: "Allow sharing with this clinic first."))
            return
        }
        state = .updating

        guard await requestNotificationAuthorization() else {
            state = .unavailable(reason: String(localized: "Notification permission was not granted. Allow notifications for Health.md in Settings."))
            return
        }
        await registerForPushNotifications()
        guard let token = deviceToken() else {
            state = .unavailable(reason: String(localized: "Notifications are not ready yet. Try again in a moment."))
            return
        }

        var key = Data(count: 32)
        let randomStatus = key.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, 32, buffer.baseAddress!)
        }
        guard randomStatus == errSecSuccess else {
            state = .unavailable(reason: String(localized: "The request key could not be generated."))
            return
        }

        let wakeID: String
        do {
            wakeID = try await worker.registerDelegatedSync(verificationHash: SHA256.hash(data: key),
                                                             existingWakeID: nil)
        } catch {
            state = .unavailable(reason: String(localized: "The notification service is not available. Try again later."))
            return
        }
        do {
            let message = ClinicSyncDoorbellMessage.enroll(wakeID: wakeID, wakeKey: key)
            try await messenger.send(try message.encoded(), endpoint: endpointURL)
        } catch {
            // The clinic never received the key: leave no doorbell behind.
            try? await worker.unregister(wakeID: wakeID)
            state = .unavailable(reason: String(localized: "Your clinic could not be reached. Try again later."))
            return
        }
        guard store.save(ClinicSyncDoorbell(wakeID: wakeID, wakeKey: key, endpoint: endpoint, deviceToken: token)) else {
            try? await worker.unregister(wakeID: wakeID)
            state = .unavailable(reason: String(localized: "Unlock your phone and try again. The request key could not be stored securely."))
            return
        }
        state = .enabled
    }

    /// Revokes at the wake service before forgetting local state. A failed revocation is retried
    /// on the next reconcile; until then a ring is ignored because no local doorbell matches.
    func disable() async {
        guard let doorbell = store.load() else {
            state = .disabled
            return
        }
        state = .updating
        do {
            try await worker.unregister(wakeID: doorbell.wakeID)
        } catch {
            defaults.set(doorbell.wakeID, forKey: Self.pendingRevocationKey)
        }
        if let endpointURL = URL(string: doorbell.endpoint),
           let body = try? ClinicSyncDoorbellMessage.revoke(wakeID: doorbell.wakeID).encoded() {
            try? await messenger.send(body, endpoint: endpointURL)
        }
        store.clear()
        state = .disabled
    }

    /// Keeps the doorbell bound to the current clinic consent and push token.
    func reconcile() async {
        guard !reconciling else { return }
        reconciling = true
        defer { reconciling = false }

        if let pending = defaults.string(forKey: Self.pendingRevocationKey),
           (try? await worker.unregister(wakeID: pending)) != nil {
            defaults.removeObject(forKey: Self.pendingRevocationKey)
        }
        guard let doorbell = store.load() else {
            if case .enabled = state { state = .disabled }
            return
        }
        let status = clinicStatus()
        // The grant ran out but nothing was revoked: keep the switch on; a tap renews it first.
        guard !status.grantLapsed else { return }
        guard Self.allowsRequests(status), status.endpoint == doorbell.endpoint else {
            await disable()
            return
        }
        if let token = deviceToken(), token != doorbell.deviceToken {
            do {
                _ = try await worker.registerDelegatedSync(verificationHash: SHA256.hash(data: doorbell.wakeKey),
                                                           existingWakeID: doorbell.wakeID)
                _ = store.save(ClinicSyncDoorbell(wakeID: doorbell.wakeID, wakeKey: doorbell.wakeKey,
                                                  endpoint: doorbell.endpoint, deviceToken: token))
            } catch {
                logger.error("Clinic sync doorbell token rotation failed; retrying later")
            }
        }
        state = .enabled
    }

    /// Returns `true` when the payload is a clinic sync request; the export then runs only for
    /// the doorbell this phone currently holds.
    nonisolated static func requestedWakeID(from userInfo: [AnyHashable: Any]) -> String? {
        guard let healthmd = userInfo["healthmd"] as? [String: Any],
              healthmd["kind"] as? String == notificationKind,
              let wakeID = healthmd["wakeId"] as? String, !wakeID.isEmpty else { return nil }
        return wakeID
    }

    func handleSyncRequestTap(wakeID: String) async {
        guard let doorbell = store.load(), doorbell.wakeID == wakeID else {
            logger.info("Ignored a sync request for a doorbell this phone no longer holds")
            return
        }
        if clinicStatus().grantLapsed { await renewClinic() }
        let status = clinicStatus()
        guard !status.grantLapsed else {
            await postResult(String(localized: "Your clinic could not be reached. Try again later."))
            return
        }
        guard Self.allowsRequests(status), status.endpoint == doorbell.endpoint else {
            await disable()
            await postResult(String(localized: "Clinic sharing is off, so nothing was sent."))
            return
        }
        await send(wakeID: wakeID, endpoint: doorbell.endpoint, clinicName: status.clinicName)
    }

    /// "Try again" on the failed screen: the same held doorbell, re-authorized like a new tap.
    func retryRun() async {
        guard let run, case .failed = run.phase else { return }
        await handleSyncRequestTap(wakeID: run.wakeID)
    }

    private func send(wakeID: String, endpoint: String, clinicName: String?) async {
        let name = clinicName ?? String(localized: "your clinic")
        // Try again keeps the same screen; a new tap starts a new one.
        if run?.wakeID == wakeID { run?.phase = .sending }
        else { run = ClinicSyncRun(wakeID: wakeID, clinicName: name, phase: .sending) }
        let outcome = await runClinicExport(endpoint)
        await ClinicSponsorshipManager.shared.recordClinicDelivery(endpoint: endpoint,
            succeeded: outcome == .sent || outcome == .sentWithoutLabResults, notify: false)
        switch outcome {
        case .sent: run?.phase = .sent(Date())
        case .sentWithoutLabResults: run?.phase = .failed(ClinicSponsorshipManager.missedLabResultsMessage)
        case .failed(let message): run?.phase = .failed(message)
        }
        guard !showsSyncScreens else { return }
        // Clinic access hidden: no in-app screens, so the result stays a notification (v1).
        run = nil
        switch outcome {
        case .sent: await postResult(String(localized: "Your latest data was sent to your clinic."))
        case .sentWithoutLabResults: await postResult(ClinicSponsorshipManager.missedLabResultsMessage)
        case .failed(let message): await postResult(message)
        }
    }

    // MARK: - Production effects

    private static func exportClinicProfile(endpoint: String) async -> ClinicSyncExportOutcome {
        await SchedulingManager.shared.waitForScheduledExportDependencies()
        let profiles = ExportProfileStore()
        let destinations = ProfileDestinationStore()
        let status = ClinicSponsorshipManager.shared.status
        let profile = clinicProfile(endpoint: endpoint, status: status, profiles: profiles,
                                    destinations: destinations, managedProfileID: ClinicManagedProfile.profileID())
        if profile == nil, status.policy != nil || status.revision2 {
            return .failed(String(localized: "Clinic sharing is off, so nothing was sent."))
        }
        guard let profile else {
            return .failed(String(localized: "Open Health.md and choose “Use clinic destination” in Clinic access first."))
        }
        guard profiles.profile(named: profile.name)?.id == profile.id else {
            return .failed(String(localized: "Another export profile is named “\(profile.name)”. Rename it, then try again."))
        }
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let dates = [calendar.date(byAdding: .day, value: -1, to: today) ?? today, today]
        var dependencies = ExportIntentRunner.Dependencies.live()
        let export = dependencies.exportAPIEndpoint
        var missedLabResults = false
        dependencies.exportAPIEndpoint = { dates, settings, destination in
            let result = await export(dates, settings, destination)
            missedLabResults = result.missedLabResults
            return result
        }
        let outcome = await ExportIntentRunner.run(dates: dates, source: .manual, profileName: profile.name,
                                                   dependencies: dependencies)
        if case .success = outcome { return .sent }
        if case .partial(let exported, let total, _, _, _, _) = outcome, exported == total, missedLabResults {
            return .sentWithoutLabResults
        }
        return .failed(ExportIntentRunner.dialog(for: outcome))
    }

    /// The profile a tapped refresh request sends. With a policy (revision 2) only the managed
    /// profile, and only while it still points at this endpoint (S3); never the first profile that
    /// happens to use the clinic endpoint. A v1 clinic keeps the first matching API profile.
    static func clinicProfile(endpoint: String, status: ClinicSponsorshipStatus, profiles: ExportProfileStore,
                              destinations: ProfileDestinationStore, managedProfileID: UUID?) -> ExportProfile? {
        let target = ClinicExportAuthorization.canonicalClinicEndpoint(endpoint)
        func pointsAtClinic(_ profile: ExportProfile) -> Bool {
            guard profile.target == .apiEndpoint, target != nil,
                  let saved = destinations.apiEndpoint(id: profile.apiEndpointID) else { return false }
            return ClinicExportAuthorization.canonicalClinicEndpoint(saved.endpointURLString) == target
        }
        if status.policy != nil || status.revision2 {
            return managedProfileID.flatMap { profiles.profile(id: $0) }.flatMap { pointsAtClinic($0) ? $0 : nil }
        }
        return profiles.profiles.first(where: pointsAtClinic)
    }

    private static func postLocalResult(_ message: String) async {
        let content = UNMutableNotificationContent()
        content.title = "Health.md"
        content.body = message
        let request = UNNotificationRequest(identifier: "clinic-sync-result", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}

// MARK: - Clinic control message

nonisolated struct ClinicSyncDoorbellMessage: Encodable, Equatable {
    let type = "healthmd.clinic_sync_doorbell"
    let version = 1
    let action: String
    let wakeService: String?
    let wakeId: String
    let wakeKey: String?

    static func enroll(wakeID: String, wakeKey: Data) -> Self {
        Self(action: "enroll", wakeService: ClinicSyncDoorbellManager.wakeService,
             wakeId: wakeID, wakeKey: base64url(wakeKey))
    }

    static func revoke(wakeID: String) -> Self {
        Self(action: "revoke", wakeService: nil, wakeId: wakeID, wakeKey: nil)
    }

    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }

    private enum CodingKeys: String, CodingKey {
        case type, version, action, wakeService, wakeId, wakeKey
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

protocol ClinicSyncControlSending: Sendable {
    @MainActor func send(_ body: Data, endpoint: URL) async throws
}

struct APIExportClinicControlSender: ClinicSyncControlSending {
    @MainActor func send(_ body: Data, endpoint: URL) async throws {
        try await APIExportClient().sendClinicControlMessage(body, messageType: ClinicSyncDoorbellManager.messageType,
                                                            endpoint: endpoint)
    }
}

// MARK: - Wake service

protocol ClinicSyncWakeServing: Sendable {
    func registerDelegatedSync(verificationHash: SHA256.Digest, existingWakeID: String?) async throws -> String
    func unregister(wakeID: String) async throws
}

extension DirectWakeWorkerClient: ClinicSyncWakeServing {}

// MARK: - Storage

nonisolated struct ClinicSyncDoorbell: Codable, Equatable {
    let wakeID: String
    let wakeKey: Data
    /// Canonical clinic endpoint the key was delivered to; any binding change revokes it.
    let endpoint: String
    /// APNs token registered with the wake service, for rotation.
    let deviceToken: String
}

nonisolated protocol ClinicSyncDoorbellStoring: Sendable {
    func load() -> ClinicSyncDoorbell?
    @discardableResult func save(_ doorbell: ClinicSyncDoorbell) -> Bool
    func clear()
}

nonisolated struct ClinicSyncDoorbellKeychain: ClinicSyncDoorbellStoring {
    private let service = "com.codybontecou.healthmd.clinic-sync-doorbell"
    private let account = "doorbell.v1"

    func load() -> ClinicSyncDoorbell? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let blob = item as? Data else { return nil }
        return try? JSONDecoder().decode(ClinicSyncDoorbell.self, from: blob)
    }

    @discardableResult
    func save(_ doorbell: ClinicSyncDoorbell) -> Bool {
        guard let blob = try? JSONEncoder().encode(doorbell) else { return false }
        SecItemDelete(baseQuery as CFDictionary)
        var add = baseQuery
        add[kSecValueData as String] = blob
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}
