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
        /// The clinic asks for private types (symptoms) and one no iPhone has.
        static let privateTypes = "uitest-ok-private-0000000000000000000"
        /// The request is on the clinic's own server, not in the licensing replies.
        static let clinicServer = "uitest-ok-server-00000000000000000000"
        /// Same, and that server does not answer the first time.
        static let serverDown = "uitest-ok-serverdown-0000000000000000"
        static let used = "uitest-used-000000000000000000000000"
        static let expired = "uitest-expired-000000000000000000000"
        static let offline = "uitest-offline-000000000000000000000"
        static let pending = "uitest-pending-000000000000000000000"
        static let noPolicy = "uitest-nopolicy-00000000000000000000"
        /// Editable policy with a return link ("Back to Example Clinic").
        static let returnLink = "uitest-ok-return-00000000000000000000"
        /// The clinic changes its policy after the preview: the preview shows version 1, the
        /// service now has version 2 (its own server, api.clinic.example) and answers redeem with `409 policy_changed`
        /// unless the phone agreed to version 2.
        static let changing = "uitest-ok-changing-000000000000000000"
        /// An older service that ignores `expectedPolicyVersion`: redeem succeeds with version-1
        /// content that differs from the preview (its own server added, same version).
        static let silentChange = "uitest-ok-silent-0000000000000000000"
    }

    static let api = "https://api.clinic.example/healthmd/"
    static let returnURL = "https://portal.clinic.example/patients"

    let configuration: ClinicLicensingConfiguration
    let keychain = ClinicTestKeychain()
    private let key = P256.Signing.PrivateKey()
    private var redeemedCodes: [String: String] = [:] // code -> installation
    private var membershipCode: String?
    private var pendingFailuresRemaining = 1
    /// `changing`: the clinic saved version 2 after the first preview.
    private var changingPreviews = 0
    /// `ended` scenario: the next refresh is denied, as when the clinic stops sponsoring.
    var deniesNextRefresh = false
    /// `new-request` scenario: the clinic asks for more, stops asking for workouts, and suggests 08:00.
    var asksForMore = false
    private var clinicServerReads = 0
    private(set) var lastSelection: ClinicSelectionReport?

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
        var version = 1
        if code == Code.changing {
            changingPreviews += 1
            version = changingPreviews > 1 ? 2 : 1
        }
        return ClinicInvitationPreview(clinicName: Self.clinicName,
            endpointHost: URL(string: Self.endpoint)?.host,
            expiresAtMilliseconds: Self.nowMilliseconds() + 20 * 3_600_000,
            policy: code.hasPrefix("uitest-nopolicy") ? nil : policy(for: code, version: version, changed: version == 2),
            request: Self.usesClinicServer(code) || code.hasPrefix("uitest-nopolicy") ? nil : request(for: code))
    }

    func redeem(code: String, installationID: String, enrollmentSecret: String,
                expectedPolicyVersion: Int?) async throws -> ClinicLicensingReply {
        try await Task.sleep(for: .milliseconds(1500)) // long enough to see "Connecting"
        // The service's current policy for `changing` is version 2 (contract: 409 on a mismatch).
        if code == Code.changing, let expectedPolicyVersion, expectedPolicyVersion != 2 {
            throw ClinicLicensingError.policyChanged
        }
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

    func select(token: String, installationID: String, selection: ClinicSelectionReport) async throws {
        lastSelection = selection
    }

    func clinicRequest(api: String, key: String) async throws -> ClinicDataRequest {
        clinicServerReads += 1
        let down = key == ClinicRequestKey.derive(invitationCode: Code.serverDown)
        guard api == Self.api, !(down && clinicServerReads == 1) else { throw ClinicLicensingError.unavailable }
        return request(for: Code.clinicServer)
    }

    func report(_ selection: ClinicSelectionReport, api: String, key: String) async throws { lastSelection = selection }

    private static func usesClinicServer(_ code: String) -> Bool { code == Code.clinicServer || code == Code.serverDown }

    private func request(for code: String) -> ClinicDataRequest {
        if code == Code.privateTypes {
            return ClinicDataRequest(revision: 1, types: ["steps", "symptom_headache", "symptom_fatigue", "android.hrv_rmssd"],
                                     sendAt: "07:00")!
        }
        let sleepAndHeart = ["sleep_total", "heart_rate_avg", "hrv", "steps"]
        return asksForMore
            ? ClinicDataRequest(revision: 2, types: sleepAndHeart + ["blood_pressure_systolic", "blood_pressure_diastolic",
                                                                    "walking_heart_rate"], sendAt: "08:00")!
            : ClinicDataRequest(revision: 1, types: sleepAndHeart + ["workouts"], sendAt: "07:00")!
    }

    // MARK: Signing

    private func reply(installationID: String, refreshToken: String?) -> ClinicLicensingReply {
        let code = membershipCode ?? Code.editable
        let version = code == Code.changing ? 2 : 1
        return ClinicLicensingReply(grant: grant(installationID: installationID, policyVersion: version),
            clinicName: Self.clinicName, sponsorshipID: "uitest-sponsorship", refreshToken: refreshToken,
            policy: code.hasPrefix("uitest-nopolicy") ? nil
                : policy(for: code, version: version, changed: code == Code.changing || code == Code.silentChange),
            request: Self.usesClinicServer(code) || code.hasPrefix("uitest-nopolicy") ? nil : request(for: code))
    }

    private func grant(installationID: String, policyVersion: Int) -> String {
        let now = Self.nowMilliseconds()
        return sign("v1", [
            "issuer": Self.issuer, "audience": "healthmd-clinic-access", "installationID": installationID,
            "sponsorshipID": "uitest-sponsorship", "clinicID": "example-clinic", "destinationID": "primary",
            "policyVersion": policyVersion, "endpoint": Self.endpoint,
            "issuedAtMilliseconds": now - 1_000, "expiresAtMilliseconds": now + 6 * 86_400_000,
        ])
    }

    /// `changed`: the clinic's later setup, which moves its requests to its own server.
    private func policy(for code: String, version: Int = 1, changed: Bool = false) -> String {
        var claims: [String: Any] = [
            "issuer": Self.issuer, "audience": ClinicPolicyVerifier.audience,
            "clinicID": "example-clinic", "destinationID": "primary", "policyVersion": version,
            "refreshRequests": true,
        ]
        if changed || Self.usesClinicServer(code) { claims["api"] = Self.api }
        if code.hasPrefix("uitest-ok-return") { claims["returnURL"] = Self.returnURL }
        return sign("p2", claims)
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
        let code: String
        switch TestMode.clinicScenario {
        case "joined", "sharing-off", "ended", "left", "new-request", "no-data": code = Code.editable
        case "no-policy": code = Code.noPolicy
        case "pending": code = Code.pending // first redeem fails: Almost connected
        default: return
        }
        // The real path: preview, then agree to exactly the previewed policy.
        if case .ready(let preview) = await manager.preview(code: code) {
            if let request = preview.request, preview.policy != nil {
                _ = await manager.join(preview, choosing: ClinicDataChoice(
                    types: ClinicDataChoice.suggestedTypes(for: request), sendAt: request.sendAt, request: request))
            } else {
                try? await manager.enroll(code: code)
            }
        }
        if TestMode.clinicScenario == "sharing-off" { try? manager.setSharingAuthorized(false) }
        if ["joined", "sharing-off", "ended", "left", "new-request", "no-data"].contains(TestMode.clinicScenario ?? ""),
           let endpoint = manager.status.endpoint {
            await manager.recordClinicDelivery(endpoint: endpoint, succeeded: true, notify: false)
        }
        if TestMode.clinicScenario == "no-data", let endpoint = manager.status.endpoint {
            await manager.recordClinicDelivery(endpoint: endpoint, succeeded: false, foundNoData: true, notify: false)
        }
        if TestMode.clinicScenario == "new-request" {
            asksForMore = true
            await manager.refresh()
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
