import AuthenticationServices
import CryptoKit
import Foundation
import StoreKit
#if os(iOS)
import UIKit
#endif

// MARK: - Sign in (OAuth 2.0 authorization code + PKCE S256)

nonisolated struct MyselfMdAuthorizationRequest: Equatable, Sendable {
    let authorizationURL: URL
    let state: String
    let codeVerifier: String

    /// `providerHint` (`apple`, `google`) skips myself.md's provider chooser;
    /// the identity server ignores an unknown hint.
    static func make(authorizationEndpoint: URL, providerHint: String? = nil) -> MyselfMdAuthorizationRequest {
        let verifier = randomURLSafe(byteCount: 32)
        let state = randomURLSafe(byteCount: 16)
        var components = URLComponents(url: authorizationEndpoint, resolvingAgainstBaseURL: false)!
        components.queryItems = (components.queryItems ?? []) + [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: MyselfMdService.clientID),
            URLQueryItem(name: "redirect_uri", value: MyselfMdService.redirectURI),
            URLQueryItem(name: "scope", value: MyselfMdService.scope),
            URLQueryItem(name: "resource", value: MyselfMdService.resource),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: codeChallenge(for: verifier)),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ] + (providerHint.map { [URLQueryItem(name: "kc_idp_hint", value: $0)] } ?? [])
        return MyselfMdAuthorizationRequest(authorizationURL: components.url!, state: state, codeVerifier: verifier)
    }

    /// The authorization code from the redirect, after checking `state`.
    func code(from callback: URL) throws -> String {
        guard callback.absoluteString.hasPrefix(MyselfMdService.redirectURI),
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              items.first(where: { $0.name == "state" })?.value == state,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            throw MyselfMdAPIError.signInFailed
        }
        return code
    }

    static func codeChallenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    private static func randomURLSafe(byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        precondition(SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes) == errSecSuccess)
        return base64URL(Data(bytes))
    }

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

nonisolated struct MyselfMdOAuthClient: Sendable {
    let session: URLSession

    private struct Discovery: Decodable {
        let authorizationEndpoint: URL
        let tokenEndpoint: URL
    }

    private struct TokenResponse: Decodable {
        let accessToken: String
    }

    func endpoints() async throws -> (authorization: URL, token: URL) {
        let url = MyselfMdService.issuer.appendingPathComponent(".well-known/openid-configuration")
        let (data, response) = try await session.data(from: url)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let discovery = try? decoder.decode(Discovery.self, from: data),
              discovery.authorizationEndpoint.scheme == "https",
              discovery.tokenEndpoint.scheme == "https" else {
            throw MyselfMdAPIError.signInFailed
        }
        return (discovery.authorizationEndpoint, discovery.tokenEndpoint)
    }

    /// Exchanges the code for the 5-minute connect-only access token. The
    /// token is returned to the caller and never stored.
    func accessToken(code: String, verifier: String, tokenEndpoint: URL) async throws -> String {
        var request = URLRequest(url: tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var form = URLComponents()
        form.queryItems = [
            URLQueryItem(name: "grant_type", value: "authorization_code"),
            URLQueryItem(name: "code", value: code),
            URLQueryItem(name: "redirect_uri", value: MyselfMdService.redirectURI),
            URLQueryItem(name: "client_id", value: MyselfMdService.clientID),
            URLQueryItem(name: "code_verifier", value: verifier),
            URLQueryItem(name: "resource", value: MyselfMdService.resource),
        ]
        request.httpBody = Data((form.percentEncodedQuery ?? "").utf8)
        let (data, response) = try await session.data(for: request)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let token = try? decoder.decode(TokenResponse.self, from: data) else {
            throw MyselfMdAPIError.signInFailed
        }
        return token.accessToken
    }
}

@MainActor
protocol MyselfMdWebAuthorizing {
    func authorize(url: URL, callbackScheme: String) async throws -> URL
}

@MainActor
final class ASWebMyselfMdAuthorizer: NSObject, MyselfMdWebAuthorizing, ASWebAuthenticationPresentationContextProviding {
    nonisolated deinit {}
    private var session: ASWebAuthenticationSession?
    private let ephemeral: Bool

    /// `ephemeral` only for UI-test runs against staging, so every run signs in
    /// from scratch; the app itself reuses the browser's myself.md sign-in.
    init(ephemeral: Bool = false) {
        self.ephemeral = ephemeral
    }

    func authorize(url: URL, callbackScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callbackURL, error in
                self?.session = nil
                if let callbackURL {
                    continuation.resume(returning: callbackURL)
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    continuation.resume(throwing: MyselfMdAPIError.cancelled)
                } else {
                    continuation.resume(throwing: MyselfMdAPIError.signInFailed)
                }
            }
            session.presentationContextProvider = self
            // Reuse an existing myself.md browser sign-in (app API §1).
            session.prefersEphemeralWebBrowserSession = ephemeral
            self.session = session
            guard session.start() else {
                self.session = nil
                continuation.resume(throwing: MyselfMdAPIError.signInFailed)
                return
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if os(iOS)
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        #elseif os(macOS)
        return NSApplication.shared.keyWindow ?? ASPresentationAnchor()
        #else
        return ASPresentationAnchor()
        #endif
    }
}

// MARK: - Purchase proof

nonisolated enum MyselfMdPurchaseProofProvider {
    /// Health.md's paid products. myself.md accepts exactly these for `health_md`
    /// (core/cloud-apps.js on the myself.md `cloud` branch).
    static let productIDs: Set<String> = Set(HealthMdPurchaseOption.allCases.map(\.productID))
    /// Paid downloads from before Health.md went freemium (same cut-off as the claim flow).
    static let legacyPaidDownloadCutoff = Date(timeIntervalSince1970: 1_777_161_600)

    @MainActor
    static func currentProof() async throws -> MyselfMdPurchaseProof {
        var newest: (date: Date, jws: String)?
        for await result in Transaction.currentEntitlements {
            guard case .verified(let transaction) = result,
                  productIDs.contains(transaction.productID),
                  transaction.revocationDate == nil else { continue }
            // Family Sharing members' transactions count (FAMILY_SHARED is accepted).
            if newest == nil || transaction.purchaseDate > newest!.date {
                newest = (transaction.purchaseDate, result.jwsRepresentation)
            }
        }
        if let newest { return .transaction(jws: newest.jws) }
        if let result = try? await AppTransaction.shared,
           case .verified(let transaction) = result,
           transaction.originalPurchaseDate < legacyPaidDownloadCutoff {
            return .appTransaction(jws: result.jwsRepresentation)
        }
        throw MyselfMdAPIError.purchaseRequired
    }
}

// MARK: - Connect

/// Runs "Connect to myself.md" for one automation: sign in, prove the
/// purchase, create the connection and keep only its upload credential.
@MainActor
final class MyselfMdConnector {
    nonisolated deinit {}

    private let store: MyselfMdConnectionStore
    private let api: MyselfMdAPIClient
    private let oauth: MyselfMdOAuthClient
    private let authorizer: any MyselfMdWebAuthorizing
    private let purchaseProof: () async throws -> MyselfMdPurchaseProof

    init(
        store: MyselfMdConnectionStore = .shared,
        session: URLSession = MyselfMdTestServer.session ?? .shared,
        authorizer: (any MyselfMdWebAuthorizing)? = nil,
        purchaseProof: (() async throws -> MyselfMdPurchaseProof)? = nil
    ) {
        self.store = store
        self.api = MyselfMdAPIClient(session: session)
        self.oauth = MyselfMdOAuthClient(session: session)
        self.authorizer = authorizer ?? (
            MyselfMdTestServer.answersLocally ? MyselfMdTestServer.Authorizer()
                : ASWebMyselfMdAuthorizer(ephemeral: MyselfMdTestServer.isActive)
        )
        self.purchaseProof = purchaseProof ?? {
            if MyselfMdTestServer.answersLocally { return .transaction(jws: "synthetic.jws.test") }
            #if DEBUG
            // Debug builds pointed at staging: staging doesn't verify App Store
            // receipts, it takes a test purchase of the app's own product.
            // Release builds can't send a test purchase at all.
            if !MyselfMdService.usesProductionServer {
                return .test(productID: HealthMdPurchaseOption.individual.productID, reference: "healthmd-ios-debug")
            }
            #endif
            return try await MyselfMdPurchaseProofProvider.currentProof()
        }
    }

    func connect(
        profileID: UUID,
        profileName: String,
        scheduleDescription: String,
        historyRange: MyselfMdHistoryRange,
        providerHint: String? = nil
    ) async throws -> MyselfMdConnection {
        // Check the purchase first so a free user never sees a sign-in page.
        let proof = try await purchaseProof()
        let endpoints = try await oauth.endpoints()
        let request = MyselfMdAuthorizationRequest.make(
            authorizationEndpoint: endpoints.authorization,
            // Staging has no Apple or Google sign-in: show its provider
            // chooser (with Reviewer sign-in) instead of a provider that fails.
            providerHint: MyselfMdService.usesProductionServer ? providerHint : nil
        )
        let callback = try await authorizer.authorize(url: request.authorizationURL, callbackScheme: MyselfMdService.callbackScheme)
        let code = try request.code(from: callback)
        let accessToken = try await oauth.accessToken(code: code, verifier: request.codeVerifier, tokenEndpoint: endpoints.token)
        let connection = try await api.connect(
            MyselfMdConnectRequest(
                app: MyselfMdService.app,
                device: .init(id: store.deviceID, name: Self.deviceName, platform: "apple"),
                profile: .init(
                    id: profileID.uuidString.lowercased(),
                    name: String(profileName.prefix(80)),
                    schedule: String(scheduleDescription.prefix(120))
                ),
                purchase: proof
            ),
            accessToken: accessToken
        )
        try store.save(connection, profileID: profileID, historyRange: historyRange)
        return connection
    }

    func status(profileID: UUID) async throws -> MyselfMdConnectionStatus {
        guard let credential = store.credential(profileID: profileID) else { throw MyselfMdAPIError.signedOut }
        do {
            return try await api.status(credential: credential)
        } catch MyselfMdAPIError.signedOut {
            store.markSignedOut(profileID: profileID)
            throw MyselfMdAPIError.signedOut
        }
    }

    /// Forgets the connection on this device at once, then revokes the
    /// credential on myself.md. Data already sent stays on myself.md.
    func disconnect(profileID: UUID) async {
        let credential = store.credential(profileID: profileID)
        store.remove(profileID: profileID)
        if let credential {
            try? await api.disconnect(credential: credential)
        }
    }

    private static var deviceName: String {
        #if os(iOS)
        String(UIDevice.current.name.prefix(64))
        #else
        String((Host.current().localizedName ?? "Mac").prefix(64))
        #endif
    }
}
