import Foundation
import Security

/// One secure record, kept outside portable settings, profiles, backup exports and diagnostics.
struct ClinicSponsorshipRecord: Codable, Equatable {
    let installationID: String
    var grantToken: String?
    var refreshToken: String?
    var clinicName: String?
    var consentBinding: String?
    var pendingEnrollment: ClinicPendingEnrollment?
    var uploadAuthorization: String?
    var highestObservedMilliseconds: Int64 = 0
    /// Revision 2: the last signed policy that verified against a grant. Applied only while it
    /// still binds to the current verified grant (clinic, destination, policy version).
    var policyToken: String?
    /// Last successful delivery to the clinic endpoint, for "Last sent". No health data.
    var lastSentMilliseconds: Int64?
    /// Set when the clinic ended access (refresh denied), so the patient sees why sharing stopped.
    var endedClinicName: String?
    /// When the phone learned the clinic ended it (never earlier than any time already seen).
    var endedAtMilliseconds: Int64?
    /// End of the 14-day grace after `sponsorship_inactive`; never later than learned + 14 days.
    var graceEndsAtMilliseconds: Int64?
    /// The patient closed the ended notice; the grace (if any) continues.
    var endedNoticeDismissed: Bool?
    /// A redeem or refresh reply carried a policy (revision 2), even one that did not verify.
    /// Revision-2 clinics send only through the managed profile.
    var policyOffered: Bool?
    /// Canonical endpoints of every clinic grant this phone accepted. Kept after access ends or
    /// the patient leaves, so a send to one never falls back to personal access.
    var clinicEndpoints: [String]?
    /// Revision 3: what the clinic asks for now, and the request the patient last answered.
    var request: ClinicDataRequest?
    var answeredRequest: ClinicDataRequest?
    /// What the patient chose to send. Cleared with the clinic, destination or endpoint it was for.
    var choice: ClinicDataChoice?
    var choiceTarget: [String]?
    /// Reads the request from the clinic's own server (never sent to Health.md).
    var requestKey: String?
    /// Identifies this patient's uploads to the clinic (`ClinicRequestKey.deriveUpload`).
    var uploadKey: String?
    /// Licensing holds this patient's request, so the selection is reported there.
    var requestHeldByLicensing: Bool?
    /// The clinic has not received the current selection yet; reported again with the next refresh.
    var selectionReportPending: Bool?
    /// The first send in a row that found none of the chosen data (Health access is likely off).
    var noDataSinceMilliseconds: Int64?
}

struct ClinicPendingEnrollment: Codable, Equatable {
    let invitationCode: String
    let enrollmentSecret: String
    /// The previewed policy the patient agreed to (S5). Redeem sends the version; the redeemed
    /// policy must have the same content digest and endpoint host, or no consent is recorded.
    var expectedPolicyVersion: Int? = nil
    var expectedPolicyDigest: String? = nil
    var expectedEndpointHost: String? = nil
    /// What the patient chose on the review, and the request it answers.
    var agreedRequest: ClinicDataRequest? = nil
    var agreedChoice: ClinicDataChoice? = nil
}

enum ClinicSponsorshipError: Error {
    case invalidGrant
    case inactive
    case invalidCredential
    /// The policy the patient agreed to is no longer the applied one.
    case policyChanged
    /// Already a member of a clinic: leave it before joining another (S9).
    case alreadyMember
}

/// Serialized by its native owner. Storage failures never become a fresh identity or new access.
@MainActor
final class ClinicSponsorshipSession {
    private let read: () throws -> String?
    private let write: (String) throws -> Void
    private let verifier: ClinicGrantVerifier
    private let policyVerifier: ClinicPolicyVerifier?
    private let clock: () -> Int64
    private var record: ClinicSponsorshipRecord

    init(verifier: ClinicGrantVerifier, policyVerifier: ClinicPolicyVerifier? = nil,
         read: @escaping () throws -> String?,
         write: @escaping (String) throws -> Void,
         clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) }) throws {
        self.read = read; self.write = write; self.verifier = verifier; self.policyVerifier = policyVerifier
        self.clock = clock
        if let existing = try read() {
            record = try JSONDecoder().decode(ClinicSponsorshipRecord.self, from: Data(existing.utf8))
        } else {
            record = ClinicSponsorshipRecord(installationID: UUID().uuidString)
            try write(String(decoding: JSONEncoder().encode(record), as: UTF8.self))
        }
    }

    var installationID: String { record.installationID }
    var refreshToken: String? { record.refreshToken }
    var clinicName: String? { record.clinicName }
    var pendingEnrollment: ClinicPendingEnrollment? { record.pendingEnrollment }
    var lastSentMilliseconds: Int64? { record.lastSentMilliseconds }
    var policyOffered: Bool { record.policyOffered == true }
    var clinicEndpoints: [String] { record.clinicEndpoints ?? [] }
    var choice: ClinicDataChoice? { record.choice }
    var request: ClinicDataRequest? { record.request }
    var pendingRequest: ClinicPendingRequest? {
        ClinicPendingRequest(request: record.request, answered: record.answeredRequest, choice: record.choice)
    }
    var requestKey: String? { record.requestKey }
    var requestHeldByLicensing: Bool { record.requestHeldByLicensing == true }
    var noDataSinceMilliseconds: Int64? { record.noDataSinceMilliseconds }
    /// The selection the clinic still has to hear about, if any.
    var unreportedSelection: ClinicSelectionReport? {
        guard record.selectionReportPending == true, let choice = record.choice, let answered = record.answeredRequest
        else { return nil }
        return ClinicSelectionReport(choice: choice, answered: answered)
    }
    var ended: (clinicName: String, atMilliseconds: Int64, noticeDismissed: Bool)? {
        guard let name = record.endedClinicName, let at = record.endedAtMilliseconds else { return nil }
        return (name, at, record.endedNoticeDismissed == true)
    }

    static let graceMilliseconds: Int64 = 14 * 86_400_000

    /// The end of the 14-day "connection ends" notice (wording only, no access), or nil when there is none or it is over. A clock set
    /// back never extends it: the end is capped at learned + 14 days, time is the highest seen,
    /// and a clock earlier than when the phone learned it counts as over.
    func graceEndsAtMilliseconds() -> Int64? {
        guard let learned = record.endedAtMilliseconds, let stored = record.graceEndsAtMilliseconds else { return nil }
        let now = clock()
        guard now >= learned else { return nil }
        let effective = max(now, record.highestObservedMilliseconds)
        if effective > record.highestObservedMilliseconds {
            var updated = record; updated.highestObservedMilliseconds = effective
            try? replace(updated)
        }
        let end = min(stored, learned + Self.graceMilliseconds)
        return effective < end ? end : nil
    }

    func beginEnrollment(code: String, expectedPolicy: ClinicPolicy? = nil, expectedEndpointHost: String? = nil,
                         agreedRequest: ClinicDataRequest? = nil,
                         agreedChoice: ClinicDataChoice? = nil) throws -> ClinicPendingEnrollment {
        guard code.range(of: #"^[A-Za-z0-9_-]{32,128}$"#, options: .regularExpression) != nil else {
            throw ClinicSponsorshipError.invalidCredential
        }
        var pending: ClinicPendingEnrollment
        if let saved = record.pendingEnrollment {
            guard saved.invitationCode == code else { throw ClinicSponsorshipError.invalidCredential }
            guard expectedPolicy != nil else { return saved }
            pending = saved
        } else {
            var bytes = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
                throw ClinicSponsorshipError.invalidCredential
            }
            pending = ClinicPendingEnrollment(invitationCode: code,
                enrollmentSecret: Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-")
                    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: ""))
        }
        // A new agreement (a policy or choice reviewed again) replaces what the saved enrollment expects.
        pending.expectedPolicyVersion = expectedPolicy?.policyVersion
        pending.expectedPolicyDigest = expectedPolicy?.contentDigest
        pending.expectedEndpointHost = expectedEndpointHost
        pending.agreedRequest = agreedRequest
        pending.agreedChoice = agreedChoice
        guard pending != record.pendingEnrollment else { return pending }
        var updated = record; updated.pendingEnrollment = pending
        try replace(updated) // Must succeed before the manager starts any network request.
        return pending
    }

    func cancelEnrollment(secret: String) throws {
        guard record.pendingEnrollment?.enrollmentSecret == secret else { return }
        var updated = record; updated.pendingEnrollment = nil
        try replace(updated)
    }

    private func replace(_ value: ClinicSponsorshipRecord) throws {
        try write(String(decoding: JSONEncoder().encode(value), as: UTF8.self))
        record = value
    }

    private func now() throws -> Int64 {
        let current = max(clock(), record.highestObservedMilliseconds)
        guard current >= 0 else { throw ClinicSponsorshipError.invalidGrant }
        if current > record.highestObservedMilliseconds {
            var updated = record; updated.highestObservedMilliseconds = current
            try replace(updated)
        }
        return current
    }

    func grant() throws -> ClinicExportGrant? {
        guard let token = record.grantToken else { return nil }
        return verifier.verify(token, installationID: installationID, nowMilliseconds: try now())
    }

    /// The applied policy: the stored token verified against the current verified grant.
    /// Nil means "no policy" and pauses daily sending; it never falls back to a patient profile.
    func policy() throws -> ClinicPolicy? {
        guard let token = record.policyToken, let policyVerifier, let grant = try grant() else { return nil }
        return policyVerifier.verify(token, boundTo: ClinicPolicyBinding(grant))
    }

    func accept(grantToken: String, refreshToken: String?, clinicName: String,
                policyToken: String? = nil, request: ClinicDataRequest? = nil,
                completingEnrollmentSecret: String? = nil) throws {
        if let secret = completingEnrollmentSecret, record.pendingEnrollment?.enrollmentSecret != secret {
            throw ClinicSponsorshipError.invalidCredential
        }
        guard !clinicName.isEmpty, clinicName.count <= 120,
              !clinicName.unicodeScalars.contains(where: { $0.value < 32 }),
              let verified = verifier.verify(grantToken, installationID: installationID, nowMilliseconds: try now())
        else { throw ClinicSponsorshipError.invalidGrant }
        guard let credential = refreshToken ?? record.refreshToken,
              credential.range(of: #"^[A-Za-z0-9_-]{32,128}$"#, options: .regularExpression) != nil
        else { throw ClinicSponsorshipError.invalidCredential }
        // Also once it has expired: a renewal after days offline is the same connection, so consent
        // and a typed clinic token stay (contract.md: only a changed binding clears them).
        let old = record.grantToken.flatMap { verifier.signedGrant($0, installationID: installationID) }
        var updated = record
        updated.grantToken = grantToken; updated.refreshToken = credential; updated.clinicName = clinicName
        // The choice belongs to one clinic, destination and endpoint: another starts from nothing.
        if record.choiceTarget != target(verified) || completingEnrollmentSecret != nil {
            updated.choice = nil; updated.answeredRequest = nil; updated.selectionReportPending = nil
            updated.noDataSinceMilliseconds = nil
        }
        updated.choiceTarget = target(verified)
        if completingEnrollmentSecret != nil, let pending = record.pendingEnrollment {
            updated.pendingEnrollment = nil
            updated.requestKey = ClinicRequestKey.derive(invitationCode: pending.invitationCode)
            updated.uploadKey = ClinicRequestKey.deriveUpload(invitationCode: pending.invitationCode)
            updated.request = pending.agreedRequest
            updated.answeredRequest = pending.agreedRequest
            updated.choice = pending.agreedChoice
            updated.selectionReportPending = pending.agreedChoice != nil
            updated.requestHeldByLicensing = nil
        }
        // A new policy is kept only when it binds to this grant; otherwise the last applied one
        // stays and applies only while it still matches (checked again on every read).
        if let policyToken, let policyVerifier,
           policyVerifier.verify(policyToken, boundTo: ClinicPolicyBinding(verified)) != nil {
            updated.policyToken = policyToken
        }
        if policyToken != nil { updated.policyOffered = true }
        if let request {
            updated.requestHeldByLicensing = true
            Self.follow(request, in: &updated)
        } else if policyToken != nil {
            updated.requestHeldByLicensing = nil
        }
        if let endpoint = ClinicExportAuthorization.canonicalClinicEndpoint(verified.endpoint),
           !(updated.clinicEndpoints ?? []).contains(endpoint) {
            updated.clinicEndpoints = Array(((updated.clinicEndpoints ?? []) + [endpoint]).suffix(16))
        }
        updated.endedClinicName = nil; updated.endedAtMilliseconds = nil
        updated.graceEndsAtMilliseconds = nil; updated.endedNoticeDismissed = nil
        if old.map(binding) != binding(verified) {
            updated.consentBinding = nil
            updated.uploadAuthorization = nil
        }
        try replace(updated)
    }

    // MARK: - Requests and the patient's choice

    /// The clinic's current request, read from its own server. Returns true when it needs the patient.
    @discardableResult
    func receive(_ request: ClinicDataRequest) throws -> Bool {
        guard record.refreshToken != nil, request != record.request else { return false }
        var updated = record
        Self.follow(request, in: &updated)
        try replace(updated)
        return pendingRequest != nil
    }

    /// Everything already approved keeps sending. Types the clinic stopped asking for stop now; new
    /// ones and a new time wait for the patient. A request that leaves nothing to decide is answered.
    private static func follow(_ request: ClinicDataRequest, in record: inout ClinicSponsorshipRecord) {
        record.request = request
        guard let choice = record.choice else { return }
        let next = choice.following(request)
        let waiting = ClinicPendingRequest(request: request, answered: record.answeredRequest, choice: next) != nil
        if next != choice { record.choice = next; record.selectionReportPending = true }
        if !waiting, record.answeredRequest != request {
            record.answeredRequest = request
            record.selectionReportPending = true
        }
    }

    /// The patient's choice of types and time. `answering`: the request they just decided on; every
    /// type in it that is off is turned off. Without it (an edit), types still waiting stay waiting.
    func choose(types: Set<String>, sendAt: String, answering answered: ClinicDataRequest? = nil) throws {
        guard record.refreshToken != nil else { throw ClinicSponsorshipError.inactive }
        var updated = record
        let waiting = answered == nil ? Set(pendingRequest?.newTypes ?? []) : []
        let basis = answered ?? record.request
        updated.choice = ClinicDataChoice(types: types, sendAt: sendAt, request: basis, waiting: waiting,
                                          previous: record.choice)
        updated.selectionReportPending = true
        updated.noDataSinceMilliseconds = nil
        if let answered { updated.answeredRequest = answered }
        // Settles an answered request, and applies a newer one that arrived meanwhile.
        if let current = record.request { Self.follow(current, in: &updated) }
        try replace(updated)
    }

    /// The clinic has `report`. A choice changed meanwhile stays unreported.
    func markReported(_ report: ClinicSelectionReport) throws {
        guard unreportedSelection == report else { return }
        var updated = record; updated.selectionReportPending = nil
        try replace(updated)
    }

    /// Records (or withdraws) sharing consent, bound to the grant and the applied policy's
    /// content. `agreedPolicyDigest`, when given, must be the applied policy's digest: the
    /// patient agrees to what they saw, never to a policy that changed in between.
    func setSharingAuthorized(_ authorized: Bool, agreedPolicyDigest: String? = nil) throws {
        var updated = record
        if authorized {
            guard let grant = try grant() else { throw ClinicSponsorshipError.inactive }
            let applied = try policy()
            if let agreedPolicyDigest, applied?.contentDigest != agreedPolicyDigest {
                throw ClinicSponsorshipError.policyChanged
            }
            updated.consentBinding = consentBinding(grant, policy: applied)
        } else { updated.consentBinding = nil }
        try replace(updated)
    }

    /// True while stored consent matches the current grant and the applied policy's content.
    func sharingAuthorized() throws -> Bool {
        guard let grant = try grant() else { return false }
        return record.consentBinding == consentBinding(grant, policy: try policy())
    }

    /// Sharing is authorized only with consent bound to this grant and the applied policy's
    /// content. A revision-2 clinic without an applied policy is paused: nothing is sent.
    func authorize(endpoint: String) throws -> ClinicExportDecision {
        let grant = try grant()
        let applied = try policy()
        let consented = grant.map { record.consentBinding == consentBinding($0, policy: applied) } ?? false
        return ClinicExportAuthorization.decide(independentAccess: false, grant: grant,
            request: ClinicExportRequest(isDirectClinicDelivery: true, clinicID: grant?.clinicID,
                destinationID: grant?.destinationID, policyVersion: grant?.policyVersion, endpoint: endpoint,
                sharingAuthorized: consented && (record.policyOffered != true
                    || (applied != nil && record.choice?.types.isEmpty == false))),
            nowMilliseconds: try now())
    }

    func setUploadAuthorization(_ value: String) throws {
        guard try grant() != nil, value.utf8.count <= 4_096,
              value.utf8.allSatisfy({ $0 >= 32 && $0 < 127 }) else { throw ClinicSponsorshipError.invalidCredential }
        var updated = record
        updated.uploadAuthorization = value.isEmpty ? nil : value
        try replace(updated)
    }

    func uploadAuthorization(endpoint: String) throws -> String? {
        guard try authorize(endpoint: endpoint) == .allowedClinicDestination else { return nil }
        // A token the clinic gave the patient wins. A v1 clinic (no signed policy) gets only that.
        if let token = record.uploadAuthorization { return token }
        return record.policyOffered == true ? record.uploadKey.map { "Bearer \($0)" } : nil
    }

    func recordDelivery(atMilliseconds: Int64) throws {
        guard try grant() != nil else { return }
        var updated = record; updated.lastSentMilliseconds = atMilliseconds
        updated.noDataSinceMilliseconds = nil
        try replace(updated)
    }

    /// A send found none of the chosen data. Keeps the first of a run of them.
    func recordNoData(atMilliseconds: Int64) throws {
        guard try grant() != nil, record.noDataSinceMilliseconds == nil else { return }
        var updated = record; updated.noDataSinceMilliseconds = atMilliseconds
        try replace(updated)
    }

    /// Clears sponsorship, consent, policy and credentials. `endedByClinic` keeps only the clinic
    /// name and the date, so Clinic access can explain why sending stopped; `grace` (the clinic
    /// ended it with `sponsorship_inactive`) also starts the 14-day "connection ends" notice. A patient
    /// disconnect ends everything at once.
    func disconnect(endedByClinic: Bool = false, grace: Bool = false) throws {
        let learned = max(clock(), record.highestObservedMilliseconds)
        var cleared = ClinicSponsorshipRecord(installationID: installationID,
            highestObservedMilliseconds: learned)
        cleared.clinicEndpoints = record.clinicEndpoints
        if endedByClinic, let name = record.clinicName {
            cleared.endedClinicName = name
            cleared.endedAtMilliseconds = learned
            if grace { cleared.graceEndsAtMilliseconds = learned + Self.graceMilliseconds }
        }
        try replace(cleared)
    }

    /// Closes the ended notice. The grace period keeps its date; once it is over the record
    /// forgets the clinic.
    func clearEnded() throws {
        guard record.endedClinicName != nil else { return }
        let inGrace = graceEndsAtMilliseconds() != nil
        var updated = record
        if inGrace {
            updated.endedNoticeDismissed = true
        } else {
            updated.endedClinicName = nil; updated.endedAtMilliseconds = nil
            updated.graceEndsAtMilliseconds = nil; updated.endedNoticeDismissed = nil
        }
        try replace(updated)
    }

    private func consentBinding(_ grant: ClinicExportGrant, policy: ClinicPolicy?) -> String {
        binding(grant) + (policy.map { "p\($0.contentDigest)" } ?? "")
    }

    private func target(_ grant: ClinicExportGrant) -> [String] {
        [grant.clinicID, grant.destinationID, ClinicExportAuthorization.canonicalClinicEndpoint(grant.endpoint) ?? ""]
    }

    private func binding(_ grant: ClinicExportGrant) -> String {
        [grant.clinicID, grant.destinationID, String(grant.policyVersion),
         ClinicExportAuthorization.canonicalClinicEndpoint(grant.endpoint) ?? ""]
            .map { "\($0.utf8.count):\($0)" }.joined()
    }
}
