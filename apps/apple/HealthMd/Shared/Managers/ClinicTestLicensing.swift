#if DEBUG
import CryptoKit
import Foundation

/// Debug UI-test only: a synthetic licensing service so Argent can reach every clinic daily
/// connection state on a simulator without a network. It exists only in Debug builds and only
/// for a `--uitesting` launch with `-UITEST_CLINIC <scenario>` (see `TestMode.clinicScenario`).
///
/// The signing key is generated at launch and never persisted; the verifier configuration trusts
/// only that key, under an `.invalid` issuer, so nothing it signs is meaningful elsewhere.
/// Fictional clinic only: "Example Clinic", endpoint host `intake.clinic.example`.
@MainActor
final class ClinicTestLicensing: ClinicLicensingServing {
    static let shared: ClinicTestLicensing? = TestMode.clinicScenario == nil ? nil : ClinicTestLicensing()

    static let clinicName = "Example Clinic"
    static let endpoint = "https://intake.clinic.example/healthmd"
    static let issuer = "https://licensing.uitest.invalid"
    static let keyID = "uitest"

    /// Synthetic invitation codes (v1 grammar). Open with `healthmd://clinic/join?code=<code>`.
    enum Code {
        static let editable = "uitest-ok-editable-000000000000000000"
        static let locked = "uitest-ok-locked-00000000000000000000"
        static let used = "uitest-used-000000000000000000000000"
        static let expired = "uitest-expired-000000000000000000000"
        static let offline = "uitest-offline-000000000000000000000"
        static let pending = "uitest-pending-000000000000000000000"
        static let noPolicy = "uitest-nopolicy-00000000000000000000"
        /// Editable policy with a return link ("Back to Example Clinic").
        static let returnLink = "uitest-ok-return-00000000000000000000"
    }

    static let returnURL = "https://portal.clinic.example/patients"

    let configuration: ClinicLicensingConfiguration
    let keychain = ClinicTestKeychain()
    private let key = P256.Signing.PrivateKey()
    private var redeemedCodes: [String: String] = [:] // code -> installation
    private var membershipCode: String?
    private var pendingFailuresRemaining = 1
    /// `ended` scenario: the next refresh is denied, as when the clinic stops sponsoring.
    var deniesNextRefresh = false

    private init() {
        // Swift's force-try is acceptable here: these are fixed, valid synthetic inputs.
        configuration = try! ClinicLicensingConfiguration(
            baseURL: URL(string: "https://licensing.uitest.invalid/")!, issuer: Self.issuer,
            audience: "healthmd-clinic-access",
            trustedKeys: [Self.keyID: key.publicKey.derRepresentation])
    }

    // MARK: ClinicLicensingServing

    func preview(code: String) async throws -> ClinicInvitationPreview {
        try await Task.sleep(for: .milliseconds(1500)) // long enough for UI tests to see "Opening your invitation"
        if code.hasPrefix("uitest-used") || redeemedCodes[code] != nil { throw ClinicLicensingError.invitationUsed }
        if code.hasPrefix("uitest-expired") { throw ClinicLicensingError.inactive }
        if code.hasPrefix("uitest-offline") { throw ClinicLicensingError.unavailable }
        guard code.hasPrefix("uitest-") else { throw ClinicLicensingError.inactive }
        return ClinicInvitationPreview(clinicName: Self.clinicName,
            endpointHost: URL(string: Self.endpoint)?.host,
            expiresAtMilliseconds: Self.nowMilliseconds() + 20 * 3_600_000,
            policy: code.hasPrefix("uitest-nopolicy") ? nil : policy(for: code))
    }

    func redeem(code: String, installationID: String, enrollmentSecret: String) async throws -> ClinicLicensingReply {
        try await Task.sleep(for: .milliseconds(1500)) // long enough to see "Connecting"
        if code.hasPrefix("uitest-used") { throw ClinicLicensingError.inactive }
        if code.hasPrefix("uitest-pending"), pendingFailuresRemaining > 0 {
            pendingFailuresRemaining -= 1
            throw ClinicLicensingError.unavailable
        }
        if let owner = redeemedCodes[code], owner != installationID { throw ClinicLicensingError.inactive }
        redeemedCodes[code] = installationID
        membershipCode = code
        return reply(installationID: installationID, refreshToken: nil)
    }

    func refresh(token: String, installationID: String) async throws -> ClinicLicensingReply {
        if deniesNextRefresh { throw ClinicLicensingError.sponsorshipEnded }
        return reply(installationID: installationID, refreshToken: nil)
    }

    func disconnect(token: String, installationID: String) async throws {}

    // MARK: Signing

    private func reply(installationID: String, refreshToken: String?) -> ClinicLicensingReply {
        let code = membershipCode ?? Code.editable
        return ClinicLicensingReply(grant: grant(installationID: installationID), clinicName: Self.clinicName,
            sponsorshipID: "uitest-sponsorship", refreshToken: refreshToken,
            policy: code.hasPrefix("uitest-nopolicy") ? nil : policy(for: code))
    }

    private func grant(installationID: String) -> String {
        let now = Self.nowMilliseconds()
        return sign("v1", [
            "issuer": Self.issuer, "audience": "healthmd-clinic-access", "installationID": installationID,
            "sponsorshipID": "uitest-sponsorship", "clinicID": "example-clinic", "destinationID": "primary",
            "policyVersion": 1, "endpoint": Self.endpoint,
            "issuedAtMilliseconds": now - 1_000, "expiresAtMilliseconds": now + 6 * 86_400_000,
        ])
    }

    private func policy(for code: String) -> String {
        let locked = code.hasPrefix("uitest-ok-locked")
        var claims: [String: Any] = [
            "issuer": Self.issuer, "audience": ClinicPolicyVerifier.audience,
            "clinicID": "example-clinic", "destinationID": "primary", "policyVersion": 1,
            "data": ["sleep", "heart_rate", "heart_rate_variability", "steps", "workouts"],
            "sendAt": "07:00", "patientMayChange": !locked, "refreshRequests": true, "locale": "en",
        ]
        if code.hasPrefix("uitest-ok-return") { claims["returnURL"] = Self.returnURL }
        return sign("p1", claims)
    }

    private func sign(_ version: String, _ claims: [String: Any]) -> String {
        let payload = (try? JSONSerialization.data(withJSONObject: claims, options: [.sortedKeys])) ?? Data()
        let content = "\(version).\(Self.keyID).\(Self.base64url(payload))"
        let signature = (try? key.signature(for: Data(content.utf8)).rawRepresentation) ?? Data()
        return "\(content).\(Self.base64url(signature))"
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func nowMilliseconds() -> Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }

    // MARK: Scenario seeding

    /// Puts the real manager into the requested state through its real enrollment path.
    func seed(_ manager: ClinicSponsorshipManager) async {
        switch TestMode.clinicScenario {
        case "joined", "editable", "sharing-off", "ended":
            _ = await manager.join(code: Code.editable)
        case "locked":
            _ = await manager.join(code: Code.locked)
        case "no-policy":
            _ = await manager.join(code: Code.noPolicy)
        case "pending":
            _ = await manager.join(code: Code.pending) // first redeem fails: Almost connected
        default:
            return
        }
        if TestMode.clinicScenario == "sharing-off" { try? manager.setSharingAuthorized(false) }
        if ["joined", "editable", "locked", "sharing-off", "ended"].contains(TestMode.clinicScenario ?? ""),
           let endpoint = manager.status.endpoint {
            await manager.recordClinicDelivery(endpoint: endpoint, succeeded: true, notify: false)
        }
        if TestMode.clinicScenario == "ended" { deniesNextRefresh = true }
    }
}

/// In-memory secure store for synthetic clinic QA: every launch starts empty.
final class ClinicTestKeychain: KeychainStoring, @unchecked Sendable {
    private var values: [String: String] = [:]
    private let lock = NSLock()

    func readInt(key: String) -> Int { Int(readString(key: key) ?? "") ?? 0 }
    func readIntOrThrow(key: String) throws -> Int? { readString(key: key).flatMap(Int.init) }
    func writeInt(key: String, value: Int) { writeString(key: key, value: String(value)) }
    func readString(key: String) -> String? { lock.lock(); defer { lock.unlock() }; return values[key] }
    func readStringOrThrow(key: String) throws -> String? { readString(key: key) }
    func writeString(key: String, value: String) { lock.lock(); values[key] = value; lock.unlock() }
    func writeStringOrThrow(key: String, value: String) throws { writeString(key: key, value: value) }
    func remove(key: String) { lock.lock(); values[key] = nil; lock.unlock() }
    func removeOrThrow(key: String) throws { remove(key: key) }
}
#endif
