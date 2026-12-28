import CryptoKit
import Foundation

/// What a clinic asks one patient for (daily-connection.md, "Requests"). Not signed and never
/// authority: only the patient's `ClinicDataChoice` makes the phone read or send anything.
struct ClinicDataRequest: Codable, Equatable {
    let revision: Int
    /// Semantic ids from `data-types.json`. On iPhone an id is the app's own metric id.
    let types: [String]
    /// Suggested 24-hour `HH:MM`, the patient's local time.
    let sendAt: String

    private enum CodingKeys: String, CodingKey { case revision, types, sendAt }

    init?(revision: Int, types: [String], sendAt: String) {
        guard revision >= 1, (1...1_000).contains(types.count), Set(types).count == types.count,
              types.allSatisfy({ $0.range(of: #"^[a-z0-9_.]{1,64}$"#, options: .regularExpression) != nil }),
              ClinicDataChoice.isTime(sendAt) else { return nil }
        self.revision = revision; self.types = types; self.sendAt = sendAt
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard let request = ClinicDataRequest(revision: try values.decode(Int.self, forKey: .revision),
            types: try values.decode([String].self, forKey: .types),
            sendAt: try values.decode(String.self, forKey: .sendAt)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid clinic request"))
        }
        self = request
    }
}

/// What the patient chose to send. The only authority for a clinic send's data; bound to one
/// clinic and endpoint and kept in the secure clinic record next to the consent.
struct ClinicDataChoice: Codable, Equatable {
    /// Everything the phone sends, sorted. May be empty: then nothing is sent.
    var types: [String]
    /// Requested types the patient turned off, sorted. Never overlaps `types`.
    var declined: [String]
    /// Types the patient turned on although the clinic had not asked. A later request that
    /// leaves them out never stops them.
    var added: [String]
    var sendAt: String

    static func isTime(_ value: String) -> Bool {
        value.range(of: #"^([01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil
    }

    static func time(hour: Int, minute: Int) -> String { String(format: "%02d:%02d", hour, minute) }

    var sendHour: Int { Int(sendAt.prefix(2)) ?? 0 }
    var sendMinute: Int { Int(sendAt.suffix(2)) ?? 0 }
    var typeSet: Set<String> { Set(types) }

    /// The patient's answer to `request`. `waiting`: requested types they have not decided on yet.
    init(types chosen: Set<String>, sendAt: String, request: ClinicDataRequest?, waiting: Set<String> = [],
         previous: ClinicDataChoice? = nil) {
        let types = chosen.intersection(ClinicDataCatalog.availableIDs)
        let requested = Set(request?.types ?? []).intersection(ClinicDataCatalog.availableIDs)
        self.types = types.sorted()
        declined = requested.subtracting(types).subtracting(waiting).sorted()
        added = types.subtracting(requested).union(Set(previous?.added ?? []).intersection(types)).sorted()
        self.sendAt = Self.isTime(sendAt) ? sendAt : (previous?.sendAt ?? request?.sendAt ?? "07:00")
    }

    /// What the review starts with: every requested type this iPhone has, except private ones,
    /// which stay off until the patient turns them on.
    static func suggestedTypes(for request: ClinicDataRequest) -> Set<String> {
        Set(ClinicDataCatalog.available(request.types).filter { !ClinicDataCatalog.isPrivate($0) })
    }

    /// Follows a changed request: types the clinic no longer asks for stop, unless the patient
    /// added them. Never adds anything.
    func following(_ request: ClinicDataRequest) -> ClinicDataChoice {
        var next = self
        let requested = Set(request.types)
        next.types = types.filter { requested.contains($0) || added.contains($0) }
        next.declined = declined.filter(requested.contains)
        return next
    }
}

/// A request the patient has not fully answered. Nothing in it is sent until they approve it.
struct ClinicPendingRequest: Equatable {
    let request: ClinicDataRequest
    /// Requested types this iPhone has and the patient has not decided on, in the clinic's order.
    let newTypes: [String]
    /// The clinic suggests another time than the one the patient sends at.
    let newTime: String?

    init?(request: ClinicDataRequest?, answered: ClinicDataRequest?, choice: ClinicDataChoice?) {
        guard let request, request != answered else { return nil }
        let decided = Set((choice?.types ?? []) + (choice?.declined ?? []))
        let types = ClinicDataCatalog.available(request.types).filter { !decided.contains($0) }
        let time = choice != nil && request.sendAt != answered?.sendAt && request.sendAt != choice?.sendAt
            ? request.sendAt : nil
        guard !types.isEmpty || time != nil else { return nil }
        self.request = request; newTypes = types; newTime = time
    }
}

/// `PUT <api>selection` and the `selection` of `POST /v1/sponsorship/selection`. No health data.
struct ClinicSelectionReport: Codable, Equatable {
    let requestRevision: Int
    let types: [String]
    let declined: [String]
    let sendAt: String
    let platform: String

    init(choice: ClinicDataChoice, answered: ClinicDataRequest) {
        requestRevision = answered.revision; types = choice.types; declined = choice.declined
        sendAt = choice.sendAt; platform = "ios"
    }
}

/// The key a phone uses on the clinic's own server: reads its request and reports its selection,
/// nothing else. Derived from the invitation code, so it never travels in a link or through Health.md.
enum ClinicRequestKey {
    static func derive(invitationCode: String) -> String { derive("healthmd-clinic-request-v1", invitationCode) }

    /// Tells the clinic which patient an upload is from. Sent only to the clinic's endpoint; the
    /// clinic keeps only its hash, and Health.md never receives it.
    static func deriveUpload(invitationCode: String) -> String { derive("healthmd-clinic-upload-v1", invitationCode) }

    private static func derive(_ label: String, _ code: String) -> String {
        Data(SHA256.hash(data: Data("\(label)\n\(code)".utf8))).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
