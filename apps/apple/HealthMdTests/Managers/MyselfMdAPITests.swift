import XCTest
import CryptoKit
@testable import HealthMd

/// myself.md app API client (myself.md docs/cloud/app-api.md) over a stub
/// URLProtocol, the PKCE authorization request, and the connection store.
/// Synthetic accounts and credentials only.
final class MyselfMdAPITests: XCTestCase {

    // MARK: Stub transport

    final class Stub: URLProtocol {
        nonisolated(unsafe) static var responder: ((URLRequest, Data?) -> (Int, Data))?
        nonisolated(unsafe) static var requests: [(URLRequest, Data?)] = []

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let body = request.httpBody ?? request.httpBodyStream.map(Self.read)
            Self.requests.append((request, body))
            let (status, data) = Self.responder?(request, body) ?? (500, Data())
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}

        private static func read(_ stream: InputStream) -> Data {
            stream.open(); defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            return data
        }
    }

    private var client: MyselfMdAPIClient!

    override func setUp() {
        super.setUp()
        Stub.requests = []
        Stub.responder = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Stub.self]
        client = MyselfMdAPIClient(baseURL: URL(string: "https://myself.test")!, session: URLSession(configuration: configuration))
    }

    private static let statusJSON = """
    {"account":{"display_name":"Jordan","email":"j•••@example.com"},
     "plan":{"tier":"included","source_app":"health_md","active":true},
     "storage":{"used_bytes":10,"quota_bytes":100,"available_bytes":90},
     "backfill":{"earliest_date":"2025-01-01"},
     "open_url":"https://myself.md/cloud/apps"}
    """

    private func connectRequest() -> MyselfMdConnectRequest {
        MyselfMdConnectRequest(
            app: "health_md",
            device: .init(id: "device-1", name: "Test iPhone", platform: "apple"),
            profile: .init(id: "profile-1", name: "Daily", schedule: "Every morning"),
            purchase: .transaction(jws: "synthetic.jws")
        )
    }

    // MARK: Connect

    func testConnectSendsBearerAndBodyAndReturnsCredential() async throws {
        Stub.responder = { _, _ in
            (201, Data("""
            {"connection_id":"con_1","upload_credential":"mup_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG",
             "idle_expiry_days":90,"status":\(Self.statusJSON)}
            """.utf8))
        }
        let connection = try await client.connect(connectRequest(), accessToken: "access-token")

        XCTAssertEqual(connection.connectionID, "con_1")
        XCTAssertTrue(connection.uploadCredential.hasPrefix("mup_"))
        XCTAssertEqual(connection.status.account.email, "j•••@example.com")
        let (request, body) = try XCTUnwrap(Stub.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/connections")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(body)) as? [String: Any])
        XCTAssertEqual(json["app"] as? String, "health_md")
        XCTAssertEqual((json["device"] as? [String: Any])?["platform"] as? String, "apple")
        let purchase = try XCTUnwrap(json["purchase"] as? [String: Any])
        XCTAssertEqual(purchase["store"] as? String, "app_store")
        XCTAssertEqual(purchase["signed_transaction"] as? String, "synthetic.jws")
    }

    func testConnectMapsPurchaseRequiredAndRejectsImplausibleCredential() async throws {
        Stub.responder = { _, _ in (402, Data(#"{"error":"purchase_required"}"#.utf8)) }
        do {
            _ = try await client.connect(connectRequest(), accessToken: "t")
            XCTFail("expected purchaseRequired")
        } catch let error as MyselfMdAPIError {
            XCTAssertEqual(error, .purchaseRequired)
        }

        Stub.responder = { _, _ in
            (201, Data(#"{"connection_id":"c","upload_credential":"not-a-credential","status":\#(Self.statusJSON)}"#.utf8))
        }
        do {
            _ = try await client.connect(connectRequest(), accessToken: "t")
            XCTFail("expected invalidResponse")
        } catch let error as MyselfMdAPIError {
            XCTAssertEqual(error, .invalidResponse(201))
        }
    }

    func testConnectMapsGuardianConsentRequiredOnlyFromItsTransportError() async throws {
        Stub.responder = { _, _ in
            (403, Data(#"{"schema":"myselfmd.transport_error","schema_version":1,"error":"consent_required","reason":"guardian_consent_required","fix_url":"https://myself.md/cloud/family"}"#.utf8))
        }
        do {
            _ = try await client.connect(connectRequest(), accessToken: "t")
            XCTFail("expected guardianConsentRequired")
        } catch let error as MyselfMdAPIError {
            XCTAssertEqual(error, .guardianConsentRequired)
        }

        Stub.responder = { _, _ in (403, Data()) }
        do {
            _ = try await client.connect(connectRequest(), accessToken: "t")
            XCTFail("expected invalidResponse")
        } catch let error as MyselfMdAPIError {
            XCTAssertEqual(error, .invalidResponse(403), "a bare 403 is not consent")
        }
    }

    func testReleaseBuildsUseTheHealthMdCloudHost() {
        // Health.md Cloud (cloud.healthmd.app plan, H2): the same backend under Health.md's own host.
        XCTAssertEqual(MyselfMdService.productionServer.absoluteString, "https://cloud.healthmd.app")
        XCTAssertEqual(MyselfMdService.issuer.absoluteString, "https://cloud.healthmd.app/auth/realms/myselfmd")
        XCTAssertEqual(MyselfMdService.resource, "https://cloud.healthmd.app/v1")
        // Wire ids stay stable on purpose.
        XCTAssertEqual(MyselfMdService.clientID, "healthmd-phone")
        XCTAssertEqual(MyselfMdService.scope, "myselfmd.connect")
        XCTAssertEqual(MyselfMdService.redirectURI, "healthmd://myself-md/oauth")
    }

    func testWebLinksPointAtCloudPages() {
        // The server's fix_url / open_url use these pages (app-api.md); /apps is not a Cloud page.
        XCTAssertEqual(MyselfMdService.appsAndStorageURL.absoluteString, "https://cloud.healthmd.app/cloud/apps")
        XCTAssertEqual(MyselfMdService.familyURL.absoluteString, "https://cloud.healthmd.app/cloud/family")
    }

    func testDebugServerOverrideTakesOnlyABareHttpsOrigin() {
        let staging = "https://myself-md-staging.example.workers.dev"
        XCTAssertEqual(MyselfMdService.debugServerOverride(environment: ["MYSELFMD_SERVER": staging], arguments: [])?.absoluteString, staging)
        XCTAssertEqual(MyselfMdService.debugServerOverride(environment: [:], arguments: ["app", "--uitesting", "-MYSELFMD_SERVER", staging + "/"])?.absoluteString, staging)
        // The launch argument counts only in explicit UI-test launches.
        XCTAssertNil(MyselfMdService.debugServerOverride(environment: [:], arguments: ["app", "-MYSELFMD_SERVER", staging]))
        XCTAssertNil(MyselfMdService.debugServerOverride(environment: [:], arguments: ["app"]))
        for bad in ["http://myself-md-staging.example.workers.dev", "https://", "https://u:p@example.com",
                    "https://example.com/v1", "https://example.com?x=1", "myself.md"] {
            XCTAssertNil(MyselfMdService.serverOrigin(bad), bad)
        }
    }

    func testTestPurchaseEncodesTheStagingShape() throws {
        let data = try JSONEncoder().encode(MyselfMdPurchaseProof.test(productID: "com.codybontecou.obsidianhealth.unlock", reference: "r1"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(object["store"] as? String, "test")
        XCTAssertEqual(object["product_id"] as? String, "com.codybontecou.obsidianhealth.unlock")
        XCTAssertEqual(object["reference"] as? String, "r1")
        XCTAssertTrue(object["expires_at"] is NSNull)
        XCTAssertEqual(object.count, 4)
    }

    // MARK: Status / disconnect

    func testStatusDecodesAndMapsUnauthorizedToSignedOut() async throws {
        Stub.responder = { _, _ in (200, Data(Self.statusJSON.utf8)) }
        let status = try await client.status(credential: "mup_test_credential")
        XCTAssertEqual(status.storage?.availableBytes, 90)
        XCTAssertEqual(status.openURL, URL(string: "https://myself.md/cloud/apps"))
        XCTAssertEqual(Stub.requests.last?.0.value(forHTTPHeaderField: "Authorization"), "Bearer mup_test_credential")

        Stub.responder = { _, _ in (401, Data()) }
        do {
            _ = try await client.status(credential: "mup_test_credential")
            XCTFail("expected signedOut")
        } catch let error as MyselfMdAPIError {
            XCTAssertEqual(error, .signedOut)
        }
    }

    func testDisconnectTreatsUnauthorizedAsAlreadyGone() async throws {
        Stub.responder = { _, _ in (401, Data()) }
        try await client.disconnect(credential: "mup_test_credential")
        XCTAssertEqual(Stub.requests.last?.0.httpMethod, "DELETE")
        XCTAssertEqual(Stub.requests.last?.0.url?.path, "/v1/connection")
    }

    // MARK: Authorization request (PKCE)

    func testAuthorizationRequestUsesS256AndChecksState() throws {
        let request = MyselfMdAuthorizationRequest.make(
            authorizationEndpoint: URL(string: "https://myself.test/auth")!,
            providerHint: "apple"
        )
        let items = try XCTUnwrap(URLComponents(url: request.authorizationURL, resolvingAgainstBaseURL: false)?.queryItems)
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        XCTAssertEqual(value("client_id"), MyselfMdService.clientID)
        XCTAssertEqual(value("redirect_uri"), MyselfMdService.redirectURI)
        XCTAssertEqual(value("code_challenge_method"), "S256")
        XCTAssertEqual(value("kc_idp_hint"), "apple")
        let expected = MyselfMdAuthorizationRequest.base64URL(Data(SHA256.hash(data: Data(request.codeVerifier.utf8))))
        XCTAssertEqual(value("code_challenge"), expected)
        XCTAssertFalse(expected.contains("="))

        let good = URL(string: "\(MyselfMdService.redirectURI)?code=abc&state=\(request.state)")!
        XCTAssertEqual(try request.code(from: good), "abc")
        let forged = URL(string: "\(MyselfMdService.redirectURI)?code=abc&state=other")!
        XCTAssertThrowsError(try request.code(from: forged))
        let wrongApp = URL(string: "otherapp://cb?code=abc&state=\(request.state)")!
        XCTAssertThrowsError(try request.code(from: wrongApp))
    }

    // MARK: Connection store

    @MainActor
    func testStoreKeepsCredentialInKeychainAndRecordWithoutIt() throws {
        let suite = "MyselfMdAPITests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let keychain = FakeKeychainStore()
        let store = MyselfMdConnectionStore(userDefaults: defaults, keychain: keychain)
        let profileID = UUID()
        let status = try JSONDecoder.myselfMdSnakeCase.decode(MyselfMdConnectionStatus.self, from: Data(Self.statusJSON.utf8))
        let credential = "mup_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"

        try store.save(.init(connectionID: "con_1", uploadCredential: credential, status: status),
                       profileID: profileID, historyRange: .year)

        XCTAssertEqual(store.credential(profileID: profileID), credential)
        XCTAssertTrue(store.isReady(profileID: profileID))
        XCTAssertEqual(store.record(profileID: profileID)?.accountLabel, "j•••@example.com")
        let persisted = String(decoding: try XCTUnwrap(defaults.data(forKey: "myselfmd.connections.v1")), as: UTF8.self)
        XCTAssertFalse(persisted.contains("mup_"), "the credential never leaves the Keychain")

        store.markSignedOut(profileID: profileID)
        XCTAssertFalse(store.isReady(profileID: profileID))
        // Signing in again clears signed out and keeps the history choice.
        store.setHistoryRange(.everything, profileID: profileID)
        try store.save(.init(connectionID: "con_2", uploadCredential: credential, status: status),
                       profileID: profileID, historyRange: .none)
        XCTAssertTrue(store.isReady(profileID: profileID))
        XCTAssertEqual(store.record(profileID: profileID)?.historyRange, .everything)

        // A fresh store reads the same state; removing forgets both parts.
        let reloaded = MyselfMdConnectionStore(userDefaults: defaults, keychain: keychain)
        XCTAssertEqual(reloaded.record(profileID: profileID)?.connectionID, "con_2")
        reloaded.remove(profileID: profileID)
        XCTAssertNil(reloaded.record(profileID: profileID))
        XCTAssertNil(reloaded.credential(profileID: profileID))
    }
}

private extension JSONDecoder {
    static var myselfMdSnakeCase: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }
}
