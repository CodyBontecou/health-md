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
    /// The verified policy bound to the current grant; nil pauses daily sending.
    var policy: ClinicPolicy?
    /// What the patient chose to send, and what the clinic asks for now.
    var choice: ClinicDataChoice?
    var request: ClinicDataRequest?
    /// A request that waits for the patient; nothing new is sent until they decide.
    var pendingRequest: ClinicPendingRequest?
    /// Sends have found none of the chosen data since then.
    var noDataSince: Date?
    var lastSentAt: Date?
    /// The clinic ended access (refresh denied); kept until the patient dismisses it.
    var endedClinicName: String?
    var endedAt: Date?
    /// The clinic ended it with `sponsorship_inactive`: clinic-paid access continues until this
    /// date (14 days from when the phone learned it). Nil when there is no grace or it is over.
    var graceClinicName: String?
    var graceEndsAt: Date?

    /// The patient still has a membership (a refresh credential), even while the grant has
    /// expired. False once the clinic ended it or the patient left.
    var hasMembership = false
    /// The clinic sends a policy (revision 2), even one that failed to verify. Revision-2
    /// clinics are reached only through the managed profile; "Use clinic destination" is v1 only.
    var revision2 = false

    /// Clinic-paid access: an active sponsorship or the grace period after the clinic ended it.
    var hasClinicPaidAccess: Bool { active || graceEndsAt != nil }

    /// The managed profile may send: an active grant, consent to the applied policy, sharing on, and
    /// at least one type the patient chose.
    var managedProfileMaySend: Bool {
        active && policy != nil && sharingAuthorized && choice?.types.isEmpty == false
    }

    /// Host of the approved clinic endpoint, shown as "Sent to".
    var endpointHost: String? { endpoint.flatMap { URL(string: $0)?.host } }
}

/// What the preview step found for an invitation code. Nothing is created by a preview.
enum ClinicPreviewResult: Equatable {
    case ready(ClinicJoinPreview)
    case used
    case expired
    case offline
    /// The invitation is fine, but what the clinic asks for could not be read (its own server is
    /// down, say). Joining waits.
    case requestUnavailable(clinicName: String)
}

struct ClinicJoinPreview: Equatable {
    let code: String
    let clinicName: String
    /// Display-only host from the preview (nil when absent or not a plain host name).
    var endpointHost: String? = nil
    let expiresAt: Date
    /// Display-only: signature and claims verified, not yet bound to a grant.
    let policy: ClinicPolicy?
    var request: ClinicDataRequest? = nil

    /// Host of the clinic's own server, only when it differs from where the data goes.
    var requestHost: String? {
        guard let host = policy?.api.flatMap(URL.init(string:))?.host, host != endpointHost else { return nil }
        return host
    }
}

enum ClinicJoinResult: Equatable {
    /// Already a member of a clinic (S9): leave it first. Nothing was redeemed.
    case alreadyMember(clinicName: String)
    /// The clinic's policy differs from the one the patient reviewed (409 `policy_changed`, or the
    /// redeemed policy's content). No consent was recorded; show this preview for a new agreement.
    case policyChanged(ClinicJoinPreview)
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
                keychain: synthetic.keychain, client: synthetic, applyStatus: productionApplyStatus)
        }
        #endif
        return ClinicSponsorshipManager(applyStatus: productionApplyStatus)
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
    private var isReporting = false
    private var reportTask: Task<Void, Never>?
    private var policyVerifier: ClinicPolicyVerifier?
    private let postNotification: @MainActor (_ title: String, _ body: String, _ id: String) async -> Void
    /// Applies a status change outside any view (S2): pauses the managed profile, clears its clinic
    /// endpoint and turns refresh requests off when access ends, also in a background launch.
    private let applyStatus: (@MainActor (ClinicSponsorshipStatus) -> Void)?
    private var appliedStatus: ClinicSponsorshipStatus?

    init(configuration: ClinicLicensingConfiguration? = nil,
         keychain: (any KeychainStoring)? = nil,
         client: (any ClinicLicensingServing)? = nil,
         clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) },
         postNotification: (@MainActor (String, String, String) async -> Void)? = nil,
         applyStatus: (@MainActor (ClinicSponsorshipStatus) -> Void)? = nil) {
        self.postNotification = postNotification ?? ClinicSponsorshipManager.postLocalNotification
        self.applyStatus = applyStatus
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

    /// iOS: the managed clinic profile follows every status change, with or without a view.
    private static var productionApplyStatus: (@MainActor (ClinicSponsorshipStatus) -> Void)? {
        #if os(iOS)
        return { ClinicManagedProfile.applyOutsideViews($0) }
        #else
        return nil
        #endif
    }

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
        defer { applyStatusIfChanged() }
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
                choice: session?.choice, request: session?.request, pendingRequest: session?.pendingRequest,
                noDataSince: session?.noDataSinceMilliseconds.map { Date(timeIntervalSince1970: Double($0) / 1_000) },
                lastSentAt: session?.lastSentMilliseconds.map { Date(timeIntervalSince1970: Double($0) / 1_000) },
                endedClinicName: ended?.noticeDismissed == false ? ended?.clinicName : nil,
                endedAt: ended?.noticeDismissed == false
                    ? ended.map { Date(timeIntervalSince1970: Double($0.atMilliseconds) / 1_000) } : nil,
                graceClinicName: graceEnd == nil ? nil : ended?.clinicName,
                graceEndsAt: graceEnd.map { Date(timeIntervalSince1970: Double($0) / 1_000) },
                hasMembership: session?.refreshToken != nil,
                revision2: session?.policyOffered == true)
            if next != status { status = next }
        } catch { status = ClinicSponsorshipStatus(configured: true, storageUnavailable: true) }
    }

    /// Runs the outside-view hook once per meaningful change. A storage failure is not an end of
    /// access: it pauses nothing here (sends fail closed on their own) and removes nothing.
    private func applyStatusIfChanged() {
        guard let applyStatus, !status.storageUnavailable else { return }
        let key = status
        guard key != appliedStatus else { return }
        appliedStatus = key
        applyStatus(key)
    }

    func enroll(code: String, expectedPolicy: ClinicPolicy? = nil, expectedEndpointHost: String? = nil,
                agreedRequest: ClinicDataRequest? = nil, agreedChoice: ClinicDataChoice? = nil) async throws {
        recoverStorage()
        guard !disconnectPending, let session else { throw ClinicSponsorshipError.inactive }
        // One clinic at a time (S9): never retarget the managed profile or redeem a second membership.
        if session.refreshToken != nil { throw ClinicSponsorshipError.alreadyMember }
        _ = try session.beginEnrollment(code: code, expectedPolicy: expectedPolicy,
                                        expectedEndpointHost: expectedEndpointHost,
                                        agreedRequest: agreedRequest, agreedChoice: agreedChoice)
        revision &+= 1
        publish()
        try await resumeEnrollment()
    }

    func resumeEnrollment() async throws {
        guard !disconnectPending, let session, let pending = session.pendingEnrollment, let client else { return }
        let operation = revision
        do {
            let reply = try await client.redeem(code: pending.invitationCode,
                installationID: session.installationID, enrollmentSecret: pending.enrollmentSecret,
                expectedPolicyVersion: pending.expectedPolicyVersion)
            guard operation == revision else { throw CancellationError() }
            try session.accept(grantToken: reply.grant, refreshToken: pending.enrollmentSecret,
                clinicName: reply.clinicName, policyToken: reply.policy, request: reply.request,
                completingEnrollmentSecret: pending.enrollmentSecret)
            // The patient agreed on the preview before any redeem started, so finishing the
            // enrollment records that consent, bound to this grant and the policy's content, but only
            // when the redeemed policy is the one they saw (S5). No policy: sending stays paused.
            if let applied = try session.policy(), Self.matches(applied, grant: try session.grant(), pending: pending) {
                try session.setSharingAuthorized(true, agreedPolicyDigest: pending.expectedPolicyDigest)
            }
            publish()
            Task { await self.reportSelection() } // joining never waits for it; retried with every refresh
        } catch {
            if operation == revision, let denial = error as? ClinicLicensingError, denial != .unavailable {
                try session.cancelEnrollment(secret: pending.enrollmentSecret)
                publish()
            }
            throw error
        }
    }

    /// The redeemed policy against what the preview showed: content digest and, when the preview
    /// named one, the endpoint host. An enrollment saved without a preview never records consent.
    private static func matches(_ policy: ClinicPolicy, grant: ClinicExportGrant?,
                                pending: ClinicPendingEnrollment) -> Bool {
        guard let expected = pending.expectedPolicyDigest, policy.contentDigest == expected else { return false }
        guard let host = pending.expectedEndpointHost else { return true }
        return grant.flatMap { URL(string: $0.endpoint) }.map { displayHost(hostAndPort($0)) == host } ?? false
    }

    private static func hostAndPort(_ url: URL) -> String? {
        guard let host = url.host else { return nil }
        return url.port.map { "\(host):\($0)" } ?? host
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
            let policy = reply.policy.flatMap { policyVerifier?.verifyForPreview($0) }
            // A request in the licensing reply wins; otherwise it is on the clinic's own server.
            var request = reply.request
            if request == nil, let policy {
                if let api = policy.api {
                    request = try? await client.clinicRequest(api: api, key: ClinicRequestKey.derive(invitationCode: code))
                }
                guard request != nil else { return .requestUnavailable(clinicName: reply.clinicName) }
            }
            return .ready(ClinicJoinPreview(code: code, clinicName: reply.clinicName,
                endpointHost: Self.displayHost(reply.endpointHost),
                expiresAt: Date(timeIntervalSince1970: Double(reply.expiresAtMilliseconds) / 1_000),
                policy: policy, request: request))
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch {
            return .offline
        }
    }

    /// "Agree and send these" on the previewed policy, with the types and time the patient chose:
    /// redeem with the policy's version, verify the grant and policy, and record consent only if the
    /// redeemed policy is the one shown (S5). The managed clinic profile follows from the published status.
    func join(_ preview: ClinicJoinPreview, choosing choice: ClinicDataChoice) async -> ClinicJoinResult {
        recoverStorage()
        publish()
        if status.hasMembership {
            return .alreadyMember(clinicName: status.clinicName ?? preview.clinicName)
        }
        guard let policy = preview.policy, let request = preview.request, !choice.types.isEmpty else { return .failed }
        do {
            try await enroll(code: preview.code, expectedPolicy: policy, expectedEndpointHost: preview.endpointHost,
                             agreedRequest: request, agreedChoice: choice)
        } catch ClinicLicensingError.policyChanged {
            return await reviewAgain(code: preview.code)
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch ClinicSponsorshipError.alreadyMember {
            return .alreadyMember(clinicName: status.clinicName ?? preview.clinicName)
        } catch {
            return status.enrollmentPending ? .pending : .failed
        }
        return outcomeAfterEnrollment(code: preview.code)
    }

    /// The patient agreed again to a policy that changed after they joined (S5). Records consent
    /// bound to exactly that policy's content; a newer change asks again.
    func agreeAgain(_ preview: ClinicJoinPreview, choosing choice: ClinicDataChoice) -> ClinicJoinResult {
        guard status.hasMembership, let policy = preview.policy, !choice.types.isEmpty else { return .failed }
        do {
            try session?.choose(types: choice.typeSet, sendAt: choice.sendAt, answering: preview.request)
            try session?.setSharingAuthorized(true, agreedPolicyDigest: policy.contentDigest)
        } catch {
            publish()
            return changedPreview(code: preview.code).map(ClinicJoinResult.policyChanged) ?? .failed
        }
        publish()
        return .joined
    }

    /// 409 `policy_changed`: nothing was created. Preview again so the patient sees the new policy.
    private func reviewAgain(code: String) async -> ClinicJoinResult {
        switch await preview(code: code) {
        case .ready(let fresh): return .policyChanged(fresh)
        case .used: return .used
        case .expired: return .expired
        case .offline, .requestUnavailable: return .failed
        }
    }

    /// The applied policy as a preview, for the "review it again" screen after a redeem.
    private func changedPreview(code: String) -> ClinicJoinPreview? {
        guard let name = status.clinicName, let policy = status.policy else { return nil }
        return ClinicJoinPreview(code: code, clinicName: name,
            endpointHost: status.endpoint.flatMap { URL(string: $0) }.flatMap { Self.displayHost(Self.hostAndPort($0)) },
            expiresAt: Date(), policy: policy, request: status.request)
    }

    /// "Try again" on Almost connected: the saved invitation and proof, no new code.
    func retryPendingEnrollment() async -> ClinicJoinResult {
        let code = session?.pendingEnrollment?.invitationCode
        do {
            try await resumeEnrollment()
        } catch ClinicLicensingError.invitationUsed {
            return .used
        } catch ClinicLicensingError.inactive, ClinicLicensingError.sponsorshipEnded {
            return .expired
        } catch ClinicLicensingError.policyChanged {
            guard let code else { return .failed }
            return await reviewAgain(code: code)
        } catch {
            return status.enrollmentPending ? .pending : .failed
        }
        return outcomeAfterEnrollment(code: code)
    }

    private func outcomeAfterEnrollment(code: String?) -> ClinicJoinResult {
        publish()
        guard status.active else { return status.enrollmentPending ? .pending : .failed }
        guard status.policy != nil else { return .joinedWithoutPolicy }
        if !status.sharingAuthorized, let preview = changedPreview(code: code ?? "") {
            return .policyChanged(preview)
        }
        return .joined
    }

    func dismissEnded() {
        try? session?.clearEnded()
        publish()
    }

    // MARK: - Requests and the patient's choice

    /// The patient changed what is sent, or decided on `answering`. Applies at once; the clinic
    /// hears about it now or with the next refresh.
    func choose(types: Set<String>, sendAt: String, answering request: ClinicDataRequest? = nil) throws {
        guard let session else { throw ClinicSponsorshipError.inactive }
        defer { publish() }
        try session.choose(types: types, sendAt: sendAt, answering: request)
        // One report for a run of switches; anything missed goes with the next refresh.
        reportTask?.cancel()
        reportTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            await self?.reportSelection()
        }
    }

    /// Reads the request from the clinic's own server when licensing does not hold it. A failure
    /// changes nothing: approved types keep sending. Returns false when the server did not answer, so
    /// a background send does not wait for it twice.
    private func receiveClinicServerRequest() async -> Bool {
        guard let session, let client, !session.requestHeldByLicensing, let api = status.policy?.api,
              let key = session.requestKey else { return true }
        let operation = revision
        guard let request = try? await client.clinicRequest(api: api, key: key), operation == revision else { return false }
        let waits = (try? session.receive(request)) == true
        publish()
        if waits { await announceRequest() }
        return true
    }

    private func announceRequest() async {
        // Lock-screen safe (S11): no clinic name and no data types.
        await postNotification(Self.notificationTitle,
            String(localized: "There’s a new request for data. Nothing changes until you decide."), "clinic-request")
    }

    /// Tells the clinic which types the patient sends and turned off. Carries no health data and
    /// never blocks or changes sending.
    func reportSelection() async {
        guard !isReporting else { return }
        isReporting = true
        defer { isReporting = false }
        // At most twice: once more when the patient changed something while the first was on its way.
        for _ in 0..<2 {
            guard !disconnectPending, let session, let client, let report = session.unreportedSelection else { return }
            let operation = revision
            do {
                if session.requestHeldByLicensing {
                    guard let token = session.refreshToken else { return }
                    try await client.select(token: token, installationID: session.installationID, selection: report)
                } else {
                    guard let api = status.policy?.api, let key = session.requestKey else { return }
                    try await client.report(report, api: api, key: key)
                }
            } catch { return }
            guard operation == revision else { return }
            try? session.markReported(report)
        }
    }

    /// Records a delivery to the approved endpoint and tells the patient (fixed, localized copy).
    /// `foundNoData`: nothing was sent because none of the chosen data could be read.
    func recordClinicDelivery(endpoint: String, succeeded: Bool, foundNoData: Bool = false, notify: Bool) async {
        guard status.clinicName != nil, let approved = status.endpoint,
              ClinicExportAuthorization.canonicalClinicEndpoint(approved)
                == ClinicExportAuthorization.canonicalClinicEndpoint(endpoint) else { return }
        if succeeded {
            try? session?.recordDelivery(atMilliseconds: Int64(Date().timeIntervalSince1970 * 1_000))
            publish()
        } else if foundNoData {
            try? session?.recordNoData(atMilliseconds: Int64(Date().timeIntervalSince1970 * 1_000))
            publish()
        }
        guard notify else { return }
        // Lock-screen safe (S11): the notification never names the clinic. Clinic access shows it.
        if succeeded {
            await postNotification(Self.notificationTitle,
                String(localized: "Your daily data arrived."), "clinic-delivery")
        } else {
            await postNotification(Self.notificationTitle,
                String(localized: "Health.md tries again by itself. Open it to check."), "clinic-delivery")
        }
    }

    /// Generic title for clinic notifications: the app name, never the clinic's.
    nonisolated static let notificationTitle = "Health.md"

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
            let known = session.pendingRequest
            try session.accept(grantToken: reply.grant, refreshToken: nil, clinicName: reply.clinicName,
                policyToken: reply.policy, request: reply.request)
            publish()
            if let waiting = session.pendingRequest, waiting != known { await announceRequest() }
            if await receiveClinicServerRequest() { await reportSelection() }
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
                // Lock-screen safe (S11): no clinic name; Clinic access explains who ended it.
                if name != nil {
                    if grace, let end = session.graceEndsAtMilliseconds() {
                        let date = Date(timeIntervalSince1970: Double(end) / 1_000)
                            .formatted(date: .abbreviated, time: .omitted)
                        await postNotification(Self.notificationTitle,
                            String(localized: "Nothing more is sent. Your free access ends \(date)."), "clinic-ended")
                    } else {
                        await postNotification(Self.notificationTitle,
                            String(localized: "Nothing more is sent. Open Health.md to see your plan."), "clinic-ended")
                    }
                }
            }
            publish()
        }
    }

    /// `agreedPolicyDigest`: the policy the patient saw when agreeing; a different applied policy
    /// refuses (S5) and the screen shows the new one.
    func setSharingAuthorized(_ authorized: Bool, agreedPolicyDigest: String? = nil) throws {
        guard let session else { throw ClinicSponsorshipError.inactive }
        defer { publish() }
        try session.setSharingAuthorized(authorized, agreedPolicyDigest: agreedPolicyDigest)
    }

    func setUploadAuthorization(_ value: String) throws {
        guard let session else { throw ClinicSponsorshipError.inactive }
        try session.setUploadAuthorization(value)
    }

    func uploadAuthorization(endpoint: String) -> String? {
        guard !disconnectPending else { return nil }
        return try? session?.uploadAuthorization(endpoint: endpoint)
    }

    /// v1 only: revision-2 clinics are reached through the managed profile alone (S3), including
    /// when their policy fails to verify.
    func requestClinicDestination() throws {
        guard status.active, status.sharingAuthorized, !status.revision2 else { throw ClinicSponsorshipError.inactive }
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

    // MARK: - Clinic-bound sends (S1, S4)

    /// True when `endpoint` is a clinic endpoint: the current grant's, or one an earlier clinic
    /// grant on this phone used (kept after access ends or the patient leaves). Such a send never
    /// uses personal access, the personal credential or redirects. Unparseable endpoints are not
    /// clinic-bound (they are not valid clinic endpoints and fail personal validation separately).
    func isClinicEndpoint(_ endpoint: String) -> Bool {
        guard let canonical = ClinicExportAuthorization.canonicalClinicEndpoint(endpoint) else { return false }
        if disconnectPending { return true }
        if let current = status.endpoint, ClinicExportAuthorization.canonicalClinicEndpoint(current) == canonical {
            return true
        }
        return session?.clinicEndpoints.contains(canonical) == true
    }

    /// The decision for a clinic-bound send: refresh first, then an active verified grant for this
    /// endpoint, consent to the applied policy and sharing on, whatever the person has purchased.
    func authorizeClinicSend(endpoint: String) async -> ClinicExportDecision {
        await refresh()
        return authorizeCached(endpoint: endpoint)
    }

    /// The patient's choice a clinic send to `endpoint` is limited to, or nil for none (v1 clinic, no
    /// policy, no choice, or no match). Callers refuse a revision-2 send without one.
    func sendChoice(endpoint: String) -> ClinicDataChoice? {
        guard let approved = status.endpoint, status.managedProfileMaySend,
              ClinicExportAuthorization.canonicalClinicEndpoint(approved)
                == ClinicExportAuthorization.canonicalClinicEndpoint(endpoint) else { return nil }
        return status.choice
    }

    /// The 14-day clinic-paid grace after a clinic ended it (S7). Live, not the 30-second status.
    var isInClinicGrace: Bool { !disconnectPending && session?.graceEndsAtMilliseconds() != nil }
}
