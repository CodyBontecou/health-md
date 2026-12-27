import Foundation

// MARK: - myself.md app API (connect and upload)
//
// Client for the routes in myself.md `docs/cloud/app-api.md` (myself.md PR #7,
// branch `cloud`). The OAuth access token only creates a connection and is
// never stored; everything else uses the upload-only credential (`mup_…`),
// which is bound to this app, this device and one automation (profile).
// Health values never pass through these calls: uploads go through
// `AgentDataIngestClient` with the v1 wire format unchanged.

nonisolated enum MyselfMdService {
    static let productionServer = URL(string: "https://cloud.healthmd.app")!
    /// The myself.md server this build talks to. Release builds always use
    /// production. Debug builds can use another server (the synthetic staging
    /// Worker, myself.md `docs/cloud/staging.md`) with `MYSELFMD_SERVER=<https
    /// origin>` in the launch environment or, in UI-test launches, the
    /// `-MYSELFMD_SERVER <https origin>` argument. Every address below follows it.
    static let baseURL: URL = debugServerOverride() ?? productionServer
    static var usesProductionServer: Bool { baseURL == productionServer }
    static var issuer: URL { baseURL.appendingPathComponent("auth/realms/myselfmd") }
    static let clientID = "healthmd-phone"
    static let redirectURI = "healthmd://myself-md/oauth"
    static let callbackScheme = "healthmd"
    static let scope = "myselfmd.connect"
    static var resource: String { baseURL.appendingPathComponent("v1").absoluteString }
    static let app = "health_md"
    /// Where "Manage storage on myself.md" and "Open myself.md" go when the
    /// server didn't give a more specific link.
    static var appsAndStorageURL: URL { baseURL.appendingPathComponent("cloud/apps") }
    /// Where a child's parent or guardian approves myself.md (the
    /// `consent_required` error's `fix_url`). Run records can't hold URLs, so
    /// the app keeps this fixed link.
    static var familyURL: URL { baseURL.appendingPathComponent("cloud/family") }

    static func debugServerOverride(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        arguments: [String] = ProcessInfo.processInfo.arguments
    ) -> URL? {
        #if DEBUG
        var value = environment["MYSELFMD_SERVER"]
        if value == nil, arguments.contains("--uitesting"),
           let index = arguments.firstIndex(of: "-MYSELFMD_SERVER"), index + 1 < arguments.count {
            value = arguments[index + 1]
        }
        return value.flatMap(serverOrigin)
        #else
        return nil
        #endif
    }

    /// A bare https origin (no path, query, fragment or credentials), or nil.
    static func serverOrigin(_ value: String) -> URL? {
        guard let components = URLComponents(string: value),
              components.scheme == "https", let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.path.isEmpty || components.path == "/",
              components.query == nil, components.fragment == nil else { return nil }
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = host
        origin.port = components.port
        return origin.url
    }
}

/// What the app shows about the signed-in account. Health-free.
nonisolated struct MyselfMdConnectionStatus: Codable, Equatable, Sendable {
    struct Account: Codable, Equatable, Sendable {
        let displayName: String?
        /// Masked by the server (`s•••@example.com`).
        let email: String?
    }

    struct Plan: Codable, Equatable, Sendable {
        let tier: String
        let active: Bool
    }

    struct Storage: Codable, Equatable, Sendable {
        let usedBytes: Int64
        let quotaBytes: Int64
        let availableBytes: Int64
    }

    struct Backfill: Codable, Equatable, Sendable {
        /// Oldest owner date the plan accepts; nil means no limit.
        let earliestDate: String?
    }

    let account: Account
    let plan: Plan?
    let storage: Storage?
    let backfill: Backfill?
    let openURL: URL?

    enum CodingKeys: String, CodingKey {
        case account, plan, storage, backfill
        // The decoder converts snake_case first: "open_url" arrives as "openUrl".
        case openURL = "openUrl"
    }
}

nonisolated struct MyselfMdConnectRequest: Encodable, Equatable, Sendable {
    struct Device: Encodable, Equatable, Sendable {
        let id: String
        let name: String
        let platform: String
    }

    struct Profile: Encodable, Equatable, Sendable {
        let id: String
        let name: String
        let schedule: String
    }

    let app: String
    let device: Device
    let profile: Profile
    let purchase: MyselfMdPurchaseProof
}

/// Proof of Health.md's own paid plan, required to connect (app API §2).
nonisolated enum MyselfMdPurchaseProof: Encodable, Equatable, Sendable {
    /// StoreKit 2 `Transaction.jwsRepresentation` of a Pro subscription or lifetime unlock.
    case transaction(jws: String)
    /// `AppTransaction` JWS of a paid download from before the app went freemium.
    case appTransaction(jws: String)
    /// A test purchase. Only a non-production server (Debug builds pointed at
    /// staging) accepts it; myself.md refuses it in production.
    case test(productID: String, reference: String)

    private enum CodingKeys: String, CodingKey {
        case store
        case signedTransaction = "signed_transaction"
        case appTransaction = "app_transaction"
        case productID = "product_id"
        case reference
        case expiresAt = "expires_at"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .transaction(let jws):
            try container.encode("app_store", forKey: .store)
            try container.encode(jws, forKey: .signedTransaction)
        case .appTransaction(let jws):
            try container.encode("app_store", forKey: .store)
            try container.encode(jws, forKey: .appTransaction)
        case .test(let productID, let reference):
            try container.encode("test", forKey: .store)
            try container.encode(productID, forKey: .productID)
            try container.encode(reference, forKey: .reference)
            try container.encodeNil(forKey: .expiresAt)
        }
    }
}

nonisolated struct MyselfMdConnection: Equatable, Sendable {
    let connectionID: String
    let uploadCredential: String
    let status: MyselfMdConnectionStatus
}

nonisolated enum MyselfMdAPIError: LocalizedError, Equatable, Sendable {
    /// No Health.md paid plan the server accepts (HTTP 402).
    case purchaseRequired
    /// The upload credential is unknown, revoked, replaced or idle for 30 days (HTTP 401).
    case signedOut
    /// The sign-in was refused or expired before connecting.
    case signInFailed
    /// A child whose parent or guardian hasn't given verified consent
    /// (HTTP 403 `consent_required`). Nothing is connected or stored until they approve.
    case guardianConsentRequired
    case cancelled
    case network(String)
    case invalidResponse(Int?)

    var errorDescription: String? {
        switch self {
        case .purchaseRequired:
            return String(localized: "Health.md Cloud needs a Health.md subscription or Lifetime purchase on this Apple Account.", comment: "Health.md Cloud connect error: no qualifying purchase")
        case .signedOut:
            return String(localized: "You're signed out of Health.md Cloud. Sign in again to keep sending.", comment: "Health.md Cloud error: credential no longer valid")
        case .signInFailed:
            return String(localized: "Signing in to Health.md Cloud didn't finish. Try again.", comment: "Health.md Cloud error: OAuth sign-in failed")
        case .guardianConsentRequired:
            return String(localized: "A parent or guardian needs to approve Health.md Cloud first. They can do it on Health.md Cloud's Family page, then connect again.", comment: "Health.md Cloud connect error: a child's parent or guardian hasn't approved yet")
        case .cancelled:
            return nil
        case .network(let description):
            return description
        case .invalidResponse:
            return String(localized: "Health.md Cloud sent a response Health.md couldn't read. Try again later.", comment: "Health.md Cloud error: unreadable response")
        }
    }
}

/// HTTP client for the connection routes. Stateless: callers pass the token
/// or credential for each call.
nonisolated struct MyselfMdAPIClient: Sendable {
    let baseURL: URL
    let session: URLSession

    init(baseURL: URL = MyselfMdService.baseURL, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.session = session
    }

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }()

    private struct ConnectResponse: Decodable {
        let connectionId: String
        let uploadCredential: String
        let status: MyselfMdConnectionStatus
    }

    /// `POST /v1/connections` with the short-lived OAuth access token.
    func connect(_ request: MyselfMdConnectRequest, accessToken: String) async throws -> MyselfMdConnection {
        var urlRequest = makeRequest(path: "/v1/connections", method: "POST", bearer: accessToken)
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = try JSONEncoder().encode(request)
        let (data, status) = try await send(urlRequest)
        switch status {
        case 200, 201:
            guard let response = try? Self.decoder.decode(ConnectResponse.self, from: data),
                  Self.isPlausibleCredential(response.uploadCredential) else {
                throw MyselfMdAPIError.invalidResponse(status)
            }
            return MyselfMdConnection(
                connectionID: response.connectionId,
                uploadCredential: response.uploadCredential,
                status: response.status
            )
        case 401: throw MyselfMdAPIError.signInFailed
        case 402: throw MyselfMdAPIError.purchaseRequired
        case 403 where Self.isConsentRequired(data): throw MyselfMdAPIError.guardianConsentRequired
        default: throw MyselfMdAPIError.invalidResponse(status)
        }
    }

    /// A `myselfmd.transport_error` body whose `error` is `consent_required`.
    static func isConsentRequired(_ body: Data) -> Bool {
        if case .consentRequired = AgentDataIngestStop.from(statusCode: 403, body: body) { return true }
        return false
    }

    /// `GET /v1/connection` with the upload credential.
    func status(credential: String) async throws -> MyselfMdConnectionStatus {
        let (data, status) = try await send(makeRequest(path: "/v1/connection", method: "GET", bearer: credential))
        switch status {
        case 200:
            guard let decoded = try? Self.decoder.decode(MyselfMdConnectionStatus.self, from: data) else {
                throw MyselfMdAPIError.invalidResponse(status)
            }
            return decoded
        case 401: throw MyselfMdAPIError.signedOut
        default: throw MyselfMdAPIError.invalidResponse(status)
        }
    }

    /// `PUT /v1/connection/purchase` after a renewal, restore or upgrade.
    func refreshPurchase(_ proof: MyselfMdPurchaseProof, credential: String) async throws {
        var request = makeRequest(path: "/v1/connection/purchase", method: "PUT", bearer: credential)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(proof)
        let (_, status) = try await send(request)
        switch status {
        case 200, 204: return
        case 401: throw MyselfMdAPIError.signedOut
        case 402: throw MyselfMdAPIError.purchaseRequired
        default: throw MyselfMdAPIError.invalidResponse(status)
        }
    }

    /// How myself.md answered a clinic connections report (`PUT /v1/connection/clinics`,
    /// myself.md `docs/cloud/clinic-connections.md`).
    enum ClinicReportAnswer: Equatable, Sendable {
        case stored
        /// 400 or 413: the body breaks the schema or size rules. Don't send this body again.
        case refused(status: Int, message: String?)
        /// 401: the credential is gone; stop until the person connects again.
        case signedOut
        /// 403 `wrong_app`: this credential can't report clinics.
        case wrongApp
    }

    /// `PUT /v1/connection/clinics`: replaces this connection's clinic list (an empty list
    /// removes it). Idempotent, so a network failure (thrown) is retried with the same body.
    /// Other statuses throw `invalidResponse` and are retried later like a network failure.
    func reportClinics(body: Data, credential: String) async throws -> ClinicReportAnswer {
        var request = makeRequest(path: "/v1/connection/clinics", method: "PUT", bearer: credential)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, status) = try await send(request)
        let error = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        switch status {
        case 200: return .stored
        case 400, 413: return .refused(status: status, message: error?["message"] as? String)
        case 401: return .signedOut
        case 403 where error?["error"] as? String == "wrong_app": return .wrongApp
        default: throw MyselfMdAPIError.invalidResponse(status)
        }
    }

    /// `DELETE /v1/connection`: stops uploads from this device and automation.
    /// Stored data stays on myself.md. A 401 means it is already gone.
    func disconnect(credential: String) async throws {
        let (_, status) = try await send(makeRequest(path: "/v1/connection", method: "DELETE", bearer: credential))
        guard status == 204 || status == 200 || status == 401 else {
            throw MyselfMdAPIError.invalidResponse(status)
        }
    }

    static func isPlausibleCredential(_ value: String) -> Bool {
        value.hasPrefix("mup_") && (8...256).contains(value.utf8.count)
            && value.utf8.allSatisfy { $0 > 0x20 && $0 < 0x7F }
    }

    private func makeRequest(path: String, method: String, bearer: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(String(path.dropFirst())))
        request.httpMethod = method
        request.timeoutInterval = 30
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func send(_ request: URLRequest) async throws -> (Data, Int) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw MyselfMdAPIError.invalidResponse(nil) }
            return (data, http.statusCode)
        } catch let error as MyselfMdAPIError {
            throw error
        } catch is CancellationError {
            throw MyselfMdAPIError.cancelled
        } catch let error as URLError {
            if error.code == .cancelled { throw MyselfMdAPIError.cancelled }
            throw MyselfMdAPIError.network(error.localizedDescription)
        }
    }
}
