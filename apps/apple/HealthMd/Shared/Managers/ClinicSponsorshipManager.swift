import Combine
import Foundation
import Security
import UserNotifications

struct ClinicSponsorshipStatus: Equatable {
    var configured = false
    var active = false
    var clinicName: String?
    var endpoint: String?
    var sharingAuthorized = false
    var storageUnavailable = false
    var enrollmentPending = false
    /// Revision 2: the verified policy bound to the current grant; nil pauses daily sending.
    var policy: ClinicPolicy?
    var lastSentAt: Date?
    /// When the patient joined this clinic (cloud report `joined_on`).
    var joinedAt: Date?
    /// The clinic ended access (refresh denied); kept until the patient dismisses it.
    var endedClinicName: String?
    var endedAt: Date?
    /// The clinic ended it with `sponsorship_inactive`: clinic-paid access continues until this
    /// date (14 days from when the phone learned it). Nil when there is no grace or it is over.
    var graceClinicName: String?
    var graceEndsAt: Date?

    /// Clinic-paid access: an active sponsorship or the grace period after the clinic ended it.
    var hasClinicPaidAccess: Bool { active || graceEndsAt != nil }

    /// Host of the approved clinic endpoint, shown as "Sent to".
    var endpointHost: String? { endpoint.flatMap { URL(string: $0)?.host } }
}

/// What the preview step found for an invitation code. Nothing is created by a preview.
enum ClinicPreviewResult: Equatable {
    case ready(ClinicJoinPreview)
    case used
    case expired
    case offline
}

struct ClinicJoinPreview: Equatable {
    let code: String
    let clinicName: String
    /// Display-only host from the preview (nil when absent or not a plain host name).
    var endpointHost: String? = nil
    let expiresAt: Date
    /// Display-only: signature and claims verified, not yet bound to a grant.
    let policy: ClinicPolicy?
}

enum ClinicJoinResult: Equatable {
    case joined
    /// Redeemed, but the service sent no policy that binds to the grant: sending stays paused.
    case joinedWithoutPolicy
    /// Saved securely; the network failed before the grant arrived ("Almost connected").
    case pending
    case used
    case expired
    case failed
}

@MainActor
final class ClinicSponsorshipManager: ObservableObject {
    static let shared: ClinicSponsorshipManager = {
        #if DEBUG
        if let synthetic = ClinicTestLicensing.shared {
            return ClinicSponsorshipManager(configuration: synthetic.configuration,
                keychain: synthetic.keychain, client: synthetic)
        }
        #endif
        return ClinicSponsorshipManager()
    }()
    @Published private(set) var status = ClinicSponsorshipStatus()
    @Published private(set) var destinationSelectionRequestID: UUID?
    private var session: ClinicSponsorshipSession?
    private var client: (any ClinicLicensingServing)?
    private var revision: UInt64 = 0
    private var restoreSession: (() throws -> ClinicSponsorshipSession)?
    private var refreshTask: Task<Void, Never>?
    private var expiryTask: Task<Void, Never>?
    private var disconnectPending = false
    private var policyVerifier: ClinicPolicyVerifier?
    private let postNotification: @MainActor (_ title: String, _ body: String, _ id: String) async -> Void

    init(configuration: ClinicLicensingConfiguration? = nil,
         keychain: (any KeychainStoring)? = nil,
         client: (any ClinicLicensingServing)? = nil,
         clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) },
         postNotification: (@MainActor (String, String, String) async -> Void)? = nil) {
        self.postNotification = postNotification ?? ClinicSponsorshipManager.postLocalNotification
        guard let configuration = configuration ?? Self.bundledConfiguration() else { return }
        self.client = client ?? ClinicLicensingClient(configuration: configuration)
        policyVerifier = configuration.policyVerifier
        status.configured = true
        let storage = keychain ?? SystemKeychainStore(service: "com.codybontecou.healthmd.clinic-sponsorship",
            accessibility: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
        restoreSession = {
            try ClinicSponsorshipSession(verifier: configuration.verifier,
                policyVerifier: configuration.policyVerifier,
                read: { try storage.readStringOrThrow(key: "session.v1") },
                write: { try storage.writeStringOrThrow(key: "session.v1", value: $0) }, clock: clock)
        }
        recoverStorage()
        publish()
        expiryTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled, let self else { return }
                self.publish()
            }
        }
    }

    deinit { expiryTask?.cancel() }

    private func recoverStorage() {
        if disconnectPending {
            do { try session?.disconnect(); disconnectPending = false }
            catch { return }
        }
        if session == nil { session = try? restoreSession?() }
    }

    private static func bundledConfiguration() -> ClinicLicensingConfiguration? {
        guard let values = Bundle.main.object(forInfoDictionaryKey: "ClinicLicensing") as? [String: String],
              let value = values["URL"], let url = URL(string: value), let issuer = values["Issuer"] else { return nil }
        var keys: [String: Data] = [:]
        if let raw = values["TrustedKeysJSON"], !raw.isEmpty {
            guard let data = raw.data(using: .utf8),
                  let encoded = try? JSONDecoder().decode([String: String].self, from: data),
                  (1...4).contains(encoded.count) else { return nil }
            for (id, value) in encoded {
                guard let key = Data(base64Encoded: value), !id.isEmpty else { return nil }
                keys[id] = key
            }
        } else {
            guard let keyID = values["KeyID"], let encoded = values["PublicKeyDER"],
                  let key = Data(base64Encoded: encoded) else { return nil }
            keys[keyID] = key
        }
        return try? ClinicLicensingConfiguration(baseURL: url, issuer: issuer,
            audience: "healthmd-clinic-access", trustedKeys: keys)
    }

    private func publish() {
        guard !disconnectPending else {
            status = ClinicSponsorshipStatus(configured: client != nil, storageUnavailable: true)
            return
        }
        do {
            let grant = try session?.grant()
            let ended = session?.ended
            let graceEnd = session?.graceEndsAtMilliseconds()
            let next = ClinicSponsorshipStatus(configured: client != nil, active: grant != nil,
                clinicName: session?.clinicName, endpoint: grant?.endpoint,
                sharingAuthorized: try grant.map { try session?.authorize(endpoint: $0.endpoint).isAllowed == true } ?? false,
                storageUnavailable: client != nil && session == nil,
                enrollmentPending: session?.pendingEnrollment != nil,
                policy: grant == nil ? nil : try session?.policy(),
                lastSentAt: session?.lastSentMilliseconds.map { Date(timeIntervalSince1970: Double($0) / 1_000) },
                joinedAt: session?.joinedMilliseconds.map { Date(timeIntervalSince1970: Double($0) / 1_000) },
                endedClinicName: ended?.noticeDismissed == false ? ended?.clinicName : nil,
                endedAt: ended?.noticeDismissed == false
                    ? ended.map { Date(timeIntervalSince1970: Double($0.atMilliseconds) / 1_000) } : nil,
                graceClinicName: graceEnd == nil ? nil : ended?.clinicName,
                graceEndsAt: graceEnd.map { Date(timeIntervalSince1970: Double($0) / 1_000) })
            if next != status { status = next }
        } catch { status = ClinicSponsorshipStatus(configured: true, storageUnavailable: true) }
    }

    func enroll(code: String) async throws {
        recoverStorage()
        guard !disconnectPending, let session else { throw ClinicSponsorshipError.inactive }
        _ = try session.beginEnrollment(code: code)
        revision &+= 1
        publish()
        try await resumeEnrollment()
    }

    func resumeEnrollment() async throws {
        guard !disconnectPending, let session, let pending = session.pendingEnrollment, let client else { return }
        let operation = revision
        do {
            let reply = try await client.redeem(code: pending.invitationCode,
                installationID: session.installationID, enrollmentSecret: pending.enrollmentSecret)
            guard operation == revision else { throw CancellationError() }
            try session.accept(grantToken: reply.grant, refreshToken: pending.enrollmentSecret,
                clinicName: reply.clinicName, policyToken: reply.policy,
                completingEnrollmentSecret: pending.enrollmentSecret)
            // The patient agreed on the preview before any redeem started, so finishing the
            // enrollment records that consent, bound to this grant. No policy: sending stays paused.
            if try session.policy() != nil { try session.setSharingAuthorized(true) }
            publish()
        } catch {
            if operation == revision, let denial = error as? ClinicLicensingError, denial != .unavailable {
                try session.cancelEnrollment(secret: pending.enrollmentSecret)
                publish()
            }
            throw error
        }
    }

    // MARK: - Revision 2: preview and join

    /// A preview host is shown only if it is a plain lowercase host name (optional port);
    /// anything else falls back to the generic wording.
    nonisolated static func displayHost(_ raw: String?) -> String? {
        guard let host = raw?.lowercased(), (1...253).contains(host.count),
              host.range(of: #"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$"#,
                         options: .regularExpression) != nil else { return nil }
        return host
    }

    /// Shows what the clinic gets. Creates nothing; the policy is display-only.
    func preview(code: String) async -> ClinicPreviewResult {
        guard ClinicInvitationLink.isValidCode(code), let client else { return .expired }
        do {
            let reply = try await client.preview(code: code)
            guard !reply.clinicName.isEmpty, reply.clinicName.count <= 120,
                  !reply.clinicName.unicodeScalars.contains(where: { $0.value < 32 }) else { return .offline }
            return .ready(ClinicJoinPreview(code: code, clinicName: reply.clinicName,
                endpointHost: Self.displayHost(reply.endpointHost),
                expiresAt: Date(timeIntervalSince1970: Double(reply.expiresAtMilliseconds) / 1_000),
                policy: reply.policy.flatMap { policyVerifier?.verifyForPreview($0) }))
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch {
            return .offline
        }
    }

    /// "Agree and continue": redeem, verify the grant and policy, record consent.
    /// The managed clinic profile follows from the published status (ContentView reconciles it).
    func join(code: String) async -> ClinicJoinResult {
        do {
            try await enroll(code: code)
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch {
            return status.enrollmentPending ? .pending : .failed
        }
        return outcomeAfterEnrollment()
    }

    /// "Try again" on Almost connected: the saved invitation and proof, no new code.
    func retryPendingEnrollment() async -> ClinicJoinResult {
        do {
            try await resumeEnrollment()
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch {
            return status.enrollmentPending ? .pending : .failed
        }
        return outcomeAfterEnrollment()
    }

    private func outcomeAfterEnrollment() -> ClinicJoinResult {
        publish()
        guard status.active else { return status.enrollmentPending ? .pending : .failed }
        return status.policy == nil ? .joinedWithoutPolicy : .joined
    }

    func dismissEnded() {
        try? session?.clearEnded()
        publish()
    }

    /// Records a delivery to the approved endpoint and tells the patient (fixed, localized copy).
    func recordClinicDelivery(endpoint: String, succeeded: Bool, notify: Bool) async {
        guard let name = status.clinicName, let approved = status.endpoint,
              ClinicExportAuthorization.canonicalClinicEndpoint(approved)
                == ClinicExportAuthorization.canonicalClinicEndpoint(endpoint) else { return }
        if succeeded {
            try? session?.recordDelivery(atMilliseconds: Int64(Date().timeIntervalSince1970 * 1_000))
            publish()
        }
        guard notify else { return }
        if succeeded {
            await postNotification(String(localized: "Sent to \(name)"),
                String(localized: "Your daily data arrived."), "clinic-delivery")
        } else {
            await postNotification(String(localized: "Couldn’t reach \(name)"),
                String(localized: "Health.md tries again by itself. Open it to check."), "clinic-delivery")
        }
    }

    private static func postLocalNotification(title: String, body: String, identifier: String) async {
        guard !TestMode.suppressesRuntimeServices else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
    }

    func refresh() async {
        if let refreshTask { await refreshTask.value; return }
        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            await self.performRefresh()
        }
        refreshTask = task
        await task.value
        refreshTask = nil
    }

    private func performRefresh() async {
        recoverStorage()
        publish()
        guard !disconnectPending else { return }
        if session?.pendingEnrollment != nil { try? await resumeEnrollment(); return }
        guard let session, let token = session.refreshToken, let client else { return }
        let operation = revision
        do {
            let reply = try await client.refresh(token: token, installationID: session.installationID)
            guard operation == revision else { return }
            try session.accept(grantToken: reply.grant, refreshToken: nil, clinicName: reply.clinicName,
                policyToken: reply.policy)
            publish()
        } catch {
            guard operation == revision else { return }
            let ended = error as? ClinicLicensingError
            if ended == .inactive || ended == .sponsorshipEnded {
                // The clinic ended access: stop sending at once and keep local data. Only
                // `sponsorship_inactive` keeps the clinic-paid access for the 14-day grace period.
                revision &+= 1
                let name = session.clinicName
                let grace = ended == .sponsorshipEnded
                do { try session.disconnect(endedByClinic: true, grace: grace) }
                catch { disconnectPending = true }
                if let name {
                    if grace, let end = session.graceEndsAtMilliseconds() {
                        let date = Date(timeIntervalSince1970: Double(end) / 1_000)
                            .formatted(date: .abbreviated, time: .omitted)
                        await postNotification(String(localized: "\(name) ended your access"),
                            String(localized: "Nothing more is sent. Your free access ends \(date)."), "clinic-ended")
                    } else {
                        await postNotification(String(localized: "\(name) ended your access"),
                            String(localized: "Nothing more is sent. Open Health.md to see your plan."), "clinic-ended")
                    }
                }
            }
            publish()
        }
    }

    func setSharingAuthorized(_ authorized: Bool) throws {
        guard let session else { throw ClinicSponsorshipError.inactive }
        try session.setSharingAuthorized(authorized)
        publish()
    }

    func setUploadAuthorization(_ value: String) throws {
        guard let session else { throw ClinicSponsorshipError.inactive }
        try session.setUploadAuthorization(value)
    }

    func uploadAuthorization(endpoint: String) -> String? {
        guard !disconnectPending else { return nil }
        return try? session?.uploadAuthorization(endpoint: endpoint)
    }

    func requestClinicDestination() throws {
        guard status.active, status.sharingAuthorized else { throw ClinicSponsorshipError.inactive }
        destinationSelectionRequestID = UUID()
    }

    func consumeDestinationRequest(_ id: UUID) {
        if destinationSelectionRequestID == id { destinationSelectionRequestID = nil }
    }

    func authorizeCached(endpoint: String) -> ClinicExportDecision {
        guard !disconnectPending else { return .blockedAccessExpired }
        do {
            let result = try session?.authorize(endpoint: endpoint) ?? .blockedAccessExpired
            publish()
            return result
        } catch { return .blockedAccessExpired }
    }

    func disconnect() async throws {
        guard let session else { return }
        let tokens = Set([session.refreshToken, session.pendingEnrollment?.enrollmentSecret].compactMap { $0 })
        let identity = session.installationID
        revision &+= 1
        do { try session.disconnect() }
        catch { disconnectPending = true; publish(); throw error }
        publish()
        for token in tokens { try? await client?.disconnect(token: token, installationID: identity) }
    }

    /// Call with the frozen endpoint; generic PurchaseManager access remains personal-only.
    func authorizeExport(endpoint: String) async -> Bool {
        await refresh()
        return authorizeCached(endpoint: endpoint).isAllowed
    }
}
