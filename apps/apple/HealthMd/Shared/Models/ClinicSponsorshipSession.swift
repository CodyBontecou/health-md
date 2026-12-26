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
    /// When the patient joined this clinic (first grant for its clinic ID), for the cloud
    /// report's `joined_on`. Refreshes keep it.
    var joinedMilliseconds: Int64?
}

struct ClinicPendingEnrollment: Codable, Equatable {
    let invitationCode: String
    let enrollmentSecret: String
}

enum ClinicSponsorshipError: Error {
    case invalidGrant
    case inactive
    case invalidCredential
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
    var joinedMilliseconds: Int64? { record.joinedMilliseconds }
    var ended: (clinicName: String, atMilliseconds: Int64, noticeDismissed: Bool)? {
        guard let name = record.endedClinicName, let at = record.endedAtMilliseconds else { return nil }
        return (name, at, record.endedNoticeDismissed == true)
    }

    static let graceMilliseconds: Int64 = 14 * 86_400_000

    /// The end of the clinic-paid grace, or nil when there is none or it is over. A clock set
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

    func beginEnrollment(code: String) throws -> ClinicPendingEnrollment {
        guard code.range(of: #"^[A-Za-z0-9_-]{32,128}$"#, options: .regularExpression) != nil else {
            throw ClinicSponsorshipError.invalidCredential
        }
        if let pending = record.pendingEnrollment {
            guard pending.invitationCode == code else { throw ClinicSponsorshipError.invalidCredential }
            return pending
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw ClinicSponsorshipError.invalidCredential
        }
        let secret = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let pending = ClinicPendingEnrollment(invitationCode: code, enrollmentSecret: secret)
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
                policyToken: String? = nil, completingEnrollmentSecret: String? = nil) throws {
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
        let old = try grant()
        var updated = record
        updated.grantToken = grantToken; updated.refreshToken = credential; updated.clinicName = clinicName
        if completingEnrollmentSecret != nil { updated.pendingEnrollment = nil }
        if old?.clinicID != verified.clinicID || updated.joinedMilliseconds == nil {
            updated.joinedMilliseconds = try now()
        }
        // A new policy is kept only when it binds to this grant; otherwise the last applied one
        // stays and applies only while it still matches (checked again on every read).
        if let policyToken, let policyVerifier,
           policyVerifier.verify(policyToken, boundTo: ClinicPolicyBinding(verified)) != nil {
            updated.policyToken = policyToken
        }
        updated.endedClinicName = nil; updated.endedAtMilliseconds = nil
        updated.graceEndsAtMilliseconds = nil; updated.endedNoticeDismissed = nil
        if old.map(binding) != binding(verified) {
            updated.consentBinding = nil
            updated.uploadAuthorization = nil
        }
        try replace(updated)
    }

    func setSharingAuthorized(_ authorized: Bool) throws {
        var updated = record
        if authorized {
            guard let grant = try grant() else { throw ClinicSponsorshipError.inactive }
            updated.consentBinding = binding(grant)
        } else { updated.consentBinding = nil }
        try replace(updated)
    }

    func authorize(endpoint: String) throws -> ClinicExportDecision {
        let grant = try grant()
        return ClinicExportAuthorization.decide(independentAccess: false, grant: grant,
            request: ClinicExportRequest(isDirectClinicDelivery: true, clinicID: grant?.clinicID,
                destinationID: grant?.destinationID, policyVersion: grant?.policyVersion, endpoint: endpoint,
                sharingAuthorized: grant.map { record.consentBinding == binding($0) } ?? false),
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
        return record.uploadAuthorization
    }

    func recordDelivery(atMilliseconds: Int64) throws {
        guard try grant() != nil else { return }
        var updated = record; updated.lastSentMilliseconds = atMilliseconds
        try replace(updated)
    }

    /// Clears sponsorship, consent, policy and credentials. `endedByClinic` keeps only the clinic
    /// name and the date, so Clinic access can explain why sending stopped; `grace` (the clinic
    /// ended it with `sponsorship_inactive`) also keeps 14 days of clinic-paid access. A patient
    /// disconnect ends everything at once.
    func disconnect(endedByClinic: Bool = false, grace: Bool = false) throws {
        let learned = max(clock(), record.highestObservedMilliseconds)
        var cleared = ClinicSponsorshipRecord(installationID: installationID,
            highestObservedMilliseconds: learned)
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

    private func binding(_ grant: ClinicExportGrant) -> String {
        [grant.clinicID, grant.destinationID, String(grant.policyVersion),
         ClinicExportAuthorization.canonicalClinicEndpoint(grant.endpoint) ?? ""]
            .map { "\($0.utf8.count):\($0)" }.joined()
    }
}
