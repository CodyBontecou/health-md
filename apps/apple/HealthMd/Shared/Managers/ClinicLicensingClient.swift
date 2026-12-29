import Foundation

/// A reviewed trust configuration, never populated from an invitation or a remote key set.
struct ClinicLicensingConfiguration {
    let baseURL: URL
    let issuer: String
    let audience: String
    let trustedKeys: [String: Data]

    init(baseURL: URL, issuer: String, audience: String, trustedKeys: [String: Data]) throws {
        guard ClinicExportAuthorization.canonicalClinicEndpoint(baseURL.absoluteString) == baseURL.absoluteString,
              baseURL.path.isEmpty || baseURL.path == "/", baseURL.absoluteString.hasSuffix("/"),
              !issuer.isEmpty, !audience.isEmpty, !trustedKeys.isEmpty
        else { throw ClinicSponsorshipError.invalidGrant }
        self.baseURL = baseURL; self.issuer = issuer; self.audience = audience; self.trustedKeys = trustedKeys
    }

    var verifier: ClinicGrantVerifier {
        ClinicGrantVerifier(issuer: issuer, audience: audience, trustedKeys: trustedKeys)
    }

    /// Same issuer and keys as grants; audience `healthmd-clinic-policy`.
    var policyVerifier: ClinicPolicyVerifier {
        ClinicPolicyVerifier(issuer: issuer, trustedKeys: trustedKeys)
    }
}

struct ClinicLicensingReply: Decodable {
    let grant: String
    let clinicName: String
    let sponsorshipID: String
    let refreshToken: String?
    /// Optional signed `p2` policy. Old services omit it.
    let policy: String?
    /// What the clinic asks this patient for, when licensing holds it.
    let request: ClinicDataRequest?

    private enum CodingKeys: String, CodingKey { case grant, clinicName, sponsorshipID, refreshToken, policy, request }

    /// A malformed request never costs the patient their grant: it reads as "no request here".
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(grant: try values.decode(String.self, forKey: .grant),
            clinicName: try values.decode(String.self, forKey: .clinicName),
            sponsorshipID: try values.decode(String.self, forKey: .sponsorshipID),
            refreshToken: try values.decodeIfPresent(String.self, forKey: .refreshToken),
            policy: try values.decodeIfPresent(String.self, forKey: .policy),
            request: try? values.decodeIfPresent(ClinicDataRequest.self, forKey: .request))
    }

    init(grant: String, clinicName: String, sponsorshipID: String, refreshToken: String?, policy: String? = nil,
         request: ClinicDataRequest? = nil) {
        self.grant = grant
        self.clinicName = clinicName
        self.sponsorshipID = sponsorshipID
        self.refreshToken = refreshToken
        self.policy = policy
        self.request = request
    }
}

/// `POST /v2/invitations/preview` reply. Creates no membership; `policy` is display-only here.
struct ClinicInvitationPreview: Decodable, Equatable {
    let clinicName: String
    /// Display-only: where the clinic's data goes. The endpoint that counts is the signed grant's.
    let endpointHost: String?
    let expiresAtMilliseconds: Int64
    let policy: String?
    /// What the clinic asks for, when licensing holds it; otherwise it is on the clinic's own server.
    let request: ClinicDataRequest?

    private enum CodingKeys: String, CodingKey { case clinicName, endpointHost, expiresAtMilliseconds, policy, request }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(clinicName: try values.decode(String.self, forKey: .clinicName),
            endpointHost: try values.decodeIfPresent(String.self, forKey: .endpointHost),
            expiresAtMilliseconds: try values.decode(Int64.self, forKey: .expiresAtMilliseconds),
            policy: try values.decodeIfPresent(String.self, forKey: .policy),
            request: try? values.decodeIfPresent(ClinicDataRequest.self, forKey: .request))
    }

    init(clinicName: String, endpointHost: String? = nil, expiresAtMilliseconds: Int64, policy: String?,
         request: ClinicDataRequest? = nil) {
        self.clinicName = clinicName
        self.endpointHost = endpointHost
        self.expiresAtMilliseconds = expiresAtMilliseconds
        self.policy = policy
        self.request = request
    }
}

enum ClinicLicensingError: Error, Equatable {
    /// Definitive: unknown/expired invitation, inactive sponsorship, or unauthorized refresh.
    case inactive
    /// Definitive: the clinic ended the sponsorship (`403 sponsorship_inactive`). On refresh this
    /// starts the 14-day grace period (daily-connection.md, "What the phone does" 5).
    case sponsorshipEnded
    /// Definitive: the invitation was already redeemed (preview `403 invitation_used`).
    case invitationUsed
    /// Definitive: redeem sent `expectedPolicyVersion` and the clinic's policy has another version
    /// (`409 policy_changed`). Nothing was created; the patient reviews the new policy.
    case policyChanged
    /// Network, server or malformed reply: retry later.
    case unavailable
}

private final class ClinicLicensingNoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
protocol ClinicLicensingServing {
    func preview(code: String) async throws -> ClinicInvitationPreview
    /// `expectedPolicyVersion`: the previewed policy's version the patient agreed to (optional).
    func redeem(code: String, installationID: String, enrollmentSecret: String,
                expectedPolicyVersion: Int?) async throws -> ClinicLicensingReply
    func refresh(token: String, installationID: String) async throws -> ClinicLicensingReply
    func disconnect(token: String, installationID: String) async throws
    /// Reports the patient's selection when licensing holds their request.
    func select(token: String, installationID: String, selection: ClinicSelectionReport) async throws
    /// The clinic's own server (`api` in the signed policy), with this phone's request key.
    func clinicRequest(api: String, key: String) async throws -> ClinicDataRequest
    func report(_ selection: ClinicSelectionReport, api: String, key: String) async throws
}

extension ClinicLicensingServing {
    func select(token: String, installationID: String, selection: ClinicSelectionReport) async throws {
        throw ClinicLicensingError.unavailable
    }
    func clinicRequest(api: String, key: String) async throws -> ClinicDataRequest { throw ClinicLicensingError.unavailable }
    func report(_ selection: ClinicSelectionReport, api: String, key: String) async throws {
        throw ClinicLicensingError.unavailable
    }
    /// Services without the preview endpoint can't show an invitation: fail closed as offline.
    func preview(code: String) async throws -> ClinicInvitationPreview { throw ClinicLicensingError.unavailable }
}

@MainActor
final class ClinicLicensingClient: ClinicLicensingServing {
    private let configuration: ClinicLicensingConfiguration
    private let session: URLSession

    init(configuration: ClinicLicensingConfiguration) {
        self.configuration = configuration
        let settings = URLSessionConfiguration.ephemeral
        settings.httpCookieStorage = nil; settings.urlCredentialStorage = nil; settings.urlCache = nil
        settings.timeoutIntervalForRequest = 15; settings.timeoutIntervalForResource = 15
        session = URLSession(configuration: settings, delegate: ClinicLicensingNoRedirects(), delegateQueue: nil)
    }

    func preview(code: String) async throws -> ClinicInvitationPreview {
        let data = try await post("v2/invitations/preview", ["invitationCode": code])
        guard let preview = try? JSONDecoder().decode(ClinicInvitationPreview.self, from: data) else {
            throw ClinicLicensingError.unavailable
        }
        return preview
    }

    func redeem(code: String, installationID: String, enrollmentSecret: String,
                expectedPolicyVersion: Int?) async throws -> ClinicLicensingReply {
        var body: [String: Any] = ["invitationCode": code, "installationID": installationID,
                                   "enrollmentSecret": enrollmentSecret]
        if let expectedPolicyVersion { body["expectedPolicyVersion"] = expectedPolicyVersion }
        let data = try await post("v2/invitations/redeem",
            body: try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]))
        return try JSONDecoder().decode(ClinicLicensingReply.self, from: data)
    }

    func refresh(token: String, installationID: String) async throws -> ClinicLicensingReply {
        try await reply("v1/sponsorship/refresh", ["refreshToken": token, "installationID": installationID])
    }

    func disconnect(token: String, installationID: String) async throws {
        _ = try await post("v1/sponsorship/disconnect", ["refreshToken": token, "installationID": installationID])
    }

    func select(token: String, installationID: String, selection: ClinicSelectionReport) async throws {
        struct Body: Encodable { let refreshToken, installationID: String; let selection: ClinicSelectionReport }
        _ = try await post("v1/sponsorship/selection",
            body: try JSONEncoder().encode(Body(refreshToken: token, installationID: installationID, selection: selection)))
    }

    // MARK: The clinic's own server

    func clinicRequest(api: String, key: String) async throws -> ClinicDataRequest {
        struct Reply: Decodable { let request: ClinicDataRequest }
        let data = try await clinicServer(api: api, "request", key: key)
        guard let reply = try? JSONDecoder().decode(Reply.self, from: data) else { throw ClinicLicensingError.unavailable }
        return reply.request
    }

    func report(_ selection: ClinicSelectionReport, api: String, key: String) async throws {
        _ = try await clinicServer(api: api, "selection", key: key, put: try JSONEncoder().encode(selection))
    }

    /// `api` comes from the verified signed policy. A clinic server never ends a sponsorship: every
    /// failure is "unavailable", and a send that is waiting for it goes on with what was approved.
    private func clinicServer(api: String, _ path: String, key: String, put body: Data? = nil) async throws -> Data {
        guard api.hasSuffix("/"), ClinicExportAuthorization.canonicalClinicEndpoint(api) == api,
              let url = URL(string: api + path) else { throw ClinicLicensingError.unavailable }
        var request = URLRequest(url: url, timeoutInterval: 6)
        request.httpMethod = body == nil ? "GET" : "PUT"
        request.httpBody = body
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let (status, data) = try await fetch(request, url: url)
        guard (200..<300).contains(status) else { throw ClinicLicensingError.unavailable }
        return data
    }

    private func reply(_ path: String, _ body: [String: String]) async throws -> ClinicLicensingReply {
        try JSONDecoder().decode(ClinicLicensingReply.self, from: await post(path, body))
    }

    /// Maps a service denial to its definitive error, or nil when the reply is not one.
    static func denial(statusCode: Int, data: Data) -> ClinicLicensingError? {
        // `409 {"error":"policy_changed","policy":"p1…"}`: the policy is display-only; the phone
        // previews again and asks the patient to review it before retrying with its version.
        if statusCode == 409, let body = try? JSONDecoder().decode([String: String].self, from: data),
           body["error"] == "policy_changed", Set(body.keys).isSubset(of: ["error", "policy"]) {
            return .policyChanged
        }
        if isDefinitiveDenial(statusCode: statusCode, data: data) {
            let body = try? JSONDecoder().decode([String: String].self, from: data)
            return statusCode == 403 && body == ["error": "sponsorship_inactive"] ? .sponsorshipEnded : .inactive
        }
        guard statusCode == 403, let body = try? JSONDecoder().decode([String: String].self, from: data),
              body == ["error": "invitation_used"] else { return nil }
        return .invitationUsed
    }

    static func isDefinitiveDenial(statusCode: Int, data: Data) -> Bool {
        guard let body = try? JSONDecoder().decode([String: String].self, from: data), body.count == 1,
              let code = body["error"] else { return false }
        return (statusCode == 401 && code == "unauthorized") ||
            (statusCode == 403 && ["invitation_unavailable", "sponsorship_inactive"].contains(code))
    }

    private func post(_ path: String, _ body: [String: String]) async throws -> Data {
        try await post(path, body: try JSONEncoder().encode(body))
    }

    private func post(_ path: String, body: Data) async throws -> Data {
        let url = configuration.baseURL.appendingPathComponent(path)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"; request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (status, data) = try await fetch(request, url: url)
        if let denial = Self.denial(statusCode: status, data: data) { throw denial }
        guard (200..<300).contains(status) else { throw ClinicLicensingError.unavailable }
        return data
    }

    /// Bounded, uncached, cookie-less, and never redirected.
    private func fetch(_ original: URLRequest, url: URL) async throws -> (Int, Data) {
        var request = original
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClinicLicensingError.unavailable }
        guard http.url == url else { throw ClinicLicensingError.unavailable }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 16_384 else { throw ClinicLicensingError.unavailable }
            data.append(byte)
        }
        return (http.statusCode, data)
    }
}
