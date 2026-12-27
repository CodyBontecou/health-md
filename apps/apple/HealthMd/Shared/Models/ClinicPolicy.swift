import CryptoKit
import Foundation

/// A verified clinic policy (`p2` envelope): what every patient of the clinic agrees to. It never
/// names data; what is sent is the patient's `ClinicDataChoice`. Only `ClinicPolicyVerifier` makes one.
struct ClinicPolicy: Equatable, Codable {
    let issuer: String
    let audience: String
    let clinicID: String
    let destinationID: String
    let policyVersion: Int
    let refreshRequests: Bool
    /// Optional base URL of the clinic's own server, ending in `/`: where the phone reads its request.
    var api: String? = nil
    /// Optional canonical https link back to the clinic ("Back to <clinic>").
    var returnURL: String? = nil

    /// What the patient agrees to, independent of the version number (same on Android):
    /// `{"api":"<url or empty>","refreshRequests":bool}`, keys sorted, no whitespace, `/` not escaped.
    /// An `api` is a canonical URL, so it holds no character JSON would escape.
    var canonicalContent: String {
        "{\"api\":\"\(api ?? "")\",\"refreshRequests\":\(refreshRequests)}"
    }

    /// SHA-256 hex of `canonicalContent`. Stored consent binds to it as well as the version, so a
    /// same-version content change needs a new agreement.
    var contentDigest: String {
        SHA256.hash(data: Data(canonicalContent.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

/// The grant values a policy must match before the phone applies it.
struct ClinicPolicyBinding: Equatable {
    let clinicID: String
    let destinationID: String
    let policyVersion: Int

    init(clinicID: String, destinationID: String, policyVersion: Int) {
        self.clinicID = clinicID; self.destinationID = destinationID; self.policyVersion = policyVersion
    }

    init(_ grant: ClinicExportGrant) {
        self.init(clinicID: grant.clinicID, destinationID: grant.destinationID, policyVersion: grant.policyVersion)
    }
}

/// Verifies `p2.<keyID>.<base64url(JSON)>.<base64url(P-256 raw signature)>` with the same
/// build-pinned keys as grants. Exact claim set; a mismatch, bad signature or unknown claim
/// means "no policy". Trust roots never come from the token or the invitation.
struct ClinicPolicyVerifier {
    static let audience = "healthmd-clinic-policy"
    static let claimNames: Set<String> = ["issuer", "audience", "clinicID", "destinationID", "policyVersion",
                                          "refreshRequests"]
    /// Optional claims: present or absent, never anything else.
    static let optionalClaimNames: Set<String> = ["api", "returnURL"]

    let issuer: String
    let trustedKeys: [String: Data]

    private struct Claims: Decodable {
        let issuer: String
        let audience: String
        let clinicID: String
        let destinationID: String
        let policyVersion: Int
        let refreshRequests: Bool
        let api: String?
        let returnURL: String?
    }

    /// Applies a policy: signature, claims and binding to the current verified grant.
    func verify(_ token: String, boundTo binding: ClinicPolicyBinding) -> ClinicPolicy? {
        guard let policy = verifySignedClaims(token),
              policy.clinicID == binding.clinicID,
              policy.destinationID == binding.destinationID,
              policy.policyVersion == binding.policyVersion else { return nil }
        return policy
    }

    /// Preview only: no grant exists yet, so the policy is display-only and never applied.
    func verifyForPreview(_ token: String) -> ClinicPolicy? {
        verifySignedClaims(token)
    }

    private func verifySignedClaims(_ token: String) -> ClinicPolicy? {
        guard token.utf8.count <= 8_192 else { return nil }
        let parts = token.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, parts[0] == "p2",
              let keyData = trustedKeys[parts[1]],
              let payload = ClinicGrantVerifier.base64urlDecode(parts[2]),
              let signatureData = ClinicGrantVerifier.base64urlDecode(parts[3]),
              signatureData.count == 64,
              let key = try? P256.Signing.PublicKey(derRepresentation: keyData),
              let signature = try? P256.Signing.ECDSASignature(rawRepresentation: signatureData),
              key.isValidSignature(signature, for: Data(parts.prefix(3).joined(separator: ".").utf8)),
              let object = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any],
              Set(object.keys).subtracting(Self.optionalClaimNames) == Self.claimNames,
              Self.optionalClaimNames.allSatisfy({ object[$0] == nil || object[$0] is String }),
              Self.isStrictInteger(object["policyVersion"]),
              Self.isStrictBool(object["refreshRequests"]),
              let claims = try? JSONDecoder().decode(Claims.self, from: payload),
              claims.issuer == issuer, claims.audience == Self.audience,
              !claims.clinicID.isEmpty, !claims.destinationID.isEmpty, claims.policyVersion >= 1
        else { return nil }
        // Same rules as endpoints (https, no user info, query or fragment), at most 512 characters.
        // An invalid value makes the whole policy invalid.
        var links: [String?] = []
        for raw in [claims.api, claims.returnURL] {
            guard let raw else { links.append(nil); continue }
            guard raw.count <= 512, let canonical = ClinicExportAuthorization.canonicalClinicEndpoint(raw) else { return nil }
            links.append(canonical)
        }
        if let api = claims.api, api != links[0] || !api.hasSuffix("/") { return nil }
        return ClinicPolicy(issuer: claims.issuer, audience: claims.audience, clinicID: claims.clinicID,
            destinationID: claims.destinationID, policyVersion: claims.policyVersion,
            refreshRequests: claims.refreshRequests, api: links[0], returnURL: links[1])
    }

    private static func isStrictBool(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    private static func isStrictInteger(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
        return !CFNumberIsFloatType(number)
    }
}

/// `healthmd://clinic/join?code=<code>` and `https://healthmd.app/c/#<code>` (the code is in the
/// fragment so the website never logs it). Opening a link only fills in the code; it never redeems.
enum ClinicInvitationLink {
    static let codePattern = #"^[A-Za-z0-9_-]{32,128}$"#

    static func isValidCode(_ code: String) -> Bool {
        code.range(of: codePattern, options: .regularExpression) != nil
    }

    static func code(from url: URL) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil, components.port == nil,
              let scheme = components.scheme?.lowercased() else { return nil }
        let candidate: String?
        switch scheme {
        case "healthmd":
            guard components.host?.lowercased() == "clinic", components.path == "/join",
                  components.fragment == nil, let items = components.queryItems, items.count == 1,
                  items[0].name == "code" else { return nil }
            candidate = items[0].value
        case "https":
            guard components.host?.lowercased() == "healthmd.app", ["/c/", "/c"].contains(components.path),
                  components.query == nil else { return nil }
            candidate = components.fragment
        default:
            return nil
        }
        guard let code = candidate, isValidCode(code) else { return nil }
        return code
    }
}
