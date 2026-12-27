import CryptoKit
import Foundation

/// One `data` item of a clinic's signed policy (daily-connection.md, "Data types").
/// The Apple column of the contract table is `appleMetricIDs`; nothing else is read for the clinic.
enum ClinicPolicyDataType: String, CaseIterable, Codable, Hashable {
    case sleep
    case heartRate = "heart_rate"
    case heartRateVariability = "heart_rate_variability"
    case steps
    case workouts
    case bodyMass = "body_mass"

    /// Apple metric registry IDs exported for this type.
    var appleMetricIDs: Set<String> {
        switch self {
        case .sleep:
            return ["sleep_total", "sleep_bedtime", "sleep_wake", "sleep_deep", "sleep_rem",
                    "sleep_core", "sleep_awake", "sleep_in_bed"]
        case .heartRate: return ["heart_rate_avg", "heart_rate_min", "heart_rate_max", "resting_heart_rate"]
        case .heartRateVariability: return ["hrv"] // HKQuantityTypeIdentifierHeartRateVariabilitySDNN
        case .steps: return ["steps"]
        case .workouts: return ["workouts"]
        case .bodyMass: return ["weight"]
        }
    }

    /// Full name, used in lists and the permission screen.
    var title: String {
        switch self {
        case .sleep: return String(localized: "Sleep")
        case .heartRate: return String(localized: "Heart rate")
        case .heartRateVariability: return String(localized: "Heart rate variability")
        case .steps: return String(localized: "Steps")
        case .workouts: return String(localized: "Workouts")
        case .bodyMass: return String(localized: "Body mass")
        }
    }

    /// Short name, used in the one-line "Data" summary.
    var shortTitle: String {
        switch self {
        case .sleep: return String(localized: "clinic.data.short.sleep", defaultValue: "sleep")
        case .heartRate: return String(localized: "clinic.data.short.heart", defaultValue: "heart")
        case .heartRateVariability: return String(localized: "clinic.data.short.hrv", defaultValue: "HRV")
        case .steps: return String(localized: "clinic.data.short.steps", defaultValue: "steps")
        case .workouts: return String(localized: "clinic.data.short.workouts", defaultValue: "workouts")
        case .bodyMass: return String(localized: "clinic.data.short.weight", defaultValue: "weight")
        }
    }

    /// The metric category the managed profile enables for this type.
    var appleCategoryID: String {
        switch self {
        case .sleep: return HealthMetricCategory.sleep.rawValue
        case .heartRate, .heartRateVariability: return HealthMetricCategory.heart.rawValue
        case .steps: return HealthMetricCategory.activity.rawValue
        case .workouts: return HealthMetricCategory.workouts.rawValue
        case .bodyMass: return HealthMetricCategory.bodyMeasurements.rawValue
        }
    }

    static func appleMetricIDs(for types: some Sequence<ClinicPolicyDataType>) -> Set<String> {
        types.reduce(into: Set<String>()) { $0.formUnion($1.appleMetricIDs) }
    }

    /// "Sleep, heart, HRV, steps, workouts": the policy's order, first letter capitalised.
    static func summary(_ types: [ClinicPolicyDataType]) -> String {
        let joined = types.map(\.shortTitle).joined(separator: ", ")
        guard let first = joined.first else { return joined }
        return first.uppercased() + joined.dropFirst()
    }
}

/// A verified clinic policy (`p1` envelope). Only `ClinicPolicyVerifier` constructs one.
struct ClinicPolicy: Equatable, Codable {
    let issuer: String
    let audience: String
    let clinicID: String
    let destinationID: String
    let policyVersion: Int
    let data: [ClinicPolicyDataType]
    let sendAt: String
    let patientMayChange: Bool
    let refreshRequests: Bool
    let locale: String
    /// Optional canonical https link back to the clinic ("Back to <clinic>").
    var returnURL: String? = nil

    /// `sendAt` as hour and minute (validated "HH:MM").
    var sendHour: Int { Int(sendAt.prefix(2)) ?? 0 }
    var sendMinute: Int { Int(sendAt.suffix(2)) ?? 0 }

    /// What the patient agrees to, independent of the version number (same on Android):
    /// `{"data":[sorted ids],"patientMayChange":bool,"refreshRequests":bool,"sendAt":"HH:MM"}`,
    /// keys sorted, no whitespace. Every value is from a closed grammar, so no escaping is needed.
    var canonicalContent: String {
        let ids = data.map(\.rawValue).sorted().map { "\"\($0)\"" }.joined(separator: ",")
        return "{\"data\":[\(ids)],\"patientMayChange\":\(patientMayChange),"
            + "\"refreshRequests\":\(refreshRequests),\"sendAt\":\"\(sendAt)\"}"
    }

    /// SHA-256 hex of `canonicalContent`. Stored consent binds to it as well as the version, so a
    /// same-version content change needs a new agreement.
    var contentDigest: String {
        SHA256.hash(data: Data(canonicalContent.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// The Apple metric IDs a clinic send may carry.
    var allowedAppleMetricIDs: Set<String> { ClinicPolicyDataType.appleMetricIDs(for: data) }

    /// Limits a clinic send to this policy (daily-connection.md, "Data types"): only the policy's
    /// metrics that the profile also selects, summary detail, JSON, and none of the patient's own
    /// extras (metadata, individual tracking, daily notes, range summaries, connected apps).
    /// Returns nil when nothing the policy allows is left to send.
    func restrict(_ snapshot: ExportSettingsSnapshot) -> ExportSettingsSnapshot? {
        var restricted = snapshot
        var selection = snapshot.metricSelection
        selection.enabledMetricIDs = selection.enabledMetricIDs.intersection(allowedAppleMetricIDs)
        guard !selection.enabledMetricIDs.isEmpty else { return nil }
        selection.enabledCategoryIDs = Set(data.filter {
            !$0.appleMetricIDs.isDisjoint(with: selection.enabledMetricIDs)
        }.map(\.appleCategoryID))
        selection.nativeDetailMetricIDs = []
        restricted.metricSelection = selection
        restricted.detailPolicy = .summary
        restricted.exportFormats = [.json]
        restricted.includeMetadata = false
        restricted.individualTracking.globalEnabled = false
        restricted.individualTracking.metricConfigs = [:]
        restricted.dailyNoteInjection.enabled = false
        restricted.generateRangeSummary = false
        restricted.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
        return restricted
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

/// Verifies `p1.<keyID>.<base64url(JSON)>.<base64url(P-256 raw signature)>` with the same
/// build-pinned keys as grants. Exact claim set; a mismatch, bad signature or unknown claim
/// means "no policy". Trust roots never come from the token or the invitation.
struct ClinicPolicyVerifier {
    static let audience = "healthmd-clinic-policy"
    static let claimNames: Set<String> = ["issuer", "audience", "clinicID", "destinationID", "policyVersion",
                                          "data", "sendAt", "patientMayChange", "refreshRequests", "locale"]
    /// Optional claims: present or absent, never anything else.
    static let optionalClaimNames: Set<String> = ["returnURL"]

    let issuer: String
    let trustedKeys: [String: Data]

    private struct Claims: Decodable {
        let issuer: String
        let audience: String
        let clinicID: String
        let destinationID: String
        let policyVersion: Int
        let data: [String]
        let sendAt: String
        let patientMayChange: Bool
        let refreshRequests: Bool
        let locale: String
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
        guard parts.count == 4, parts[0] == "p1",
              let keyData = trustedKeys[parts[1]],
              let payload = ClinicGrantVerifier.base64urlDecode(parts[2]),
              let signatureData = ClinicGrantVerifier.base64urlDecode(parts[3]),
              signatureData.count == 64,
              let key = try? P256.Signing.PublicKey(derRepresentation: keyData),
              let signature = try? P256.Signing.ECDSASignature(rawRepresentation: signatureData),
              key.isValidSignature(signature, for: Data(parts.prefix(3).joined(separator: ".").utf8)),
              let object = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any],
              Set(object.keys).subtracting(Self.optionalClaimNames) == Self.claimNames,
              object["returnURL"] == nil || object["returnURL"] is String,
              Self.isStrictInteger(object["policyVersion"]),
              Self.isStrictBool(object["patientMayChange"]), Self.isStrictBool(object["refreshRequests"]),
              let claims = try? JSONDecoder().decode(Claims.self, from: payload),
              claims.issuer == issuer, claims.audience == Self.audience,
              !claims.clinicID.isEmpty, !claims.destinationID.isEmpty, claims.policyVersion >= 1,
              (1...6).contains(claims.data.count), Set(claims.data).count == claims.data.count,
              claims.sendAt.range(of: #"^([01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil,
              ["en", "pt-BR"].contains(claims.locale)
        else { return nil }
        let types = claims.data.compactMap(ClinicPolicyDataType.init(rawValue:))
        guard types.count == claims.data.count else { return nil }
        // Same rules as endpoints (https, no user info, query or fragment), at most 512 characters.
        // An invalid value makes the whole policy invalid.
        var returnURL: String?
        if let raw = claims.returnURL {
            guard raw.count <= 512, let canonical = ClinicExportAuthorization.canonicalClinicEndpoint(raw) else { return nil }
            returnURL = canonical
        }
        return ClinicPolicy(issuer: claims.issuer, audience: claims.audience, clinicID: claims.clinicID,
            destinationID: claims.destinationID, policyVersion: claims.policyVersion, data: types,
            sendAt: claims.sendAt, patientMayChange: claims.patientMayChange,
            refreshRequests: claims.refreshRequests, locale: claims.locale, returnURL: returnURL)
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
