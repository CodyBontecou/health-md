import Foundation

/// In-process synthetic myself.md for UI tests and Argent e2e runs. Active only
/// in Debug UI-test launches with `-UITEST_MYSELFMD_SCENARIO`; it never reaches
/// the network and every value it returns is made up.
///
/// The `staging` scenario keeps the synthetic Health side (header-only day
/// documents, synthetic first record, test keychain) but talks to the real
/// non-production server named by `-MYSELFMD_SERVER`, with the real sign-in.
enum MyselfMdTestServer {
    static var isActive: Bool { TestMode.myselfMdScenario != nil }
    /// Whether myself.md's answers come from this file instead of a server.
    static var answersLocally: Bool { isActive && TestMode.myselfMdScenario != "staging" }

    /// A session whose requests to myself.md are answered locally, or nil when
    /// the synthetic server is off or the run uses staging.
    static let session: URLSession? = {
        guard answersLocally else { return nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: configuration)
    }()

    /// Synthetic first Health record for "Also send history: Everything":
    /// 45 days ago, so the whole history is short and made up.
    static var firstRecordDate: Date? {
        guard isActive else { return nil }
        return Calendar.current.date(byAdding: .day, value: -45, to: Calendar.current.startOfDay(for: Date()))
    }

    /// Replaces HealthKit capture in UI-test runs: one daily JSON document per
    /// date carrying only the schema header and date, so the upload path, the
    /// stub server's answers and Recent runs are real while no health value is
    /// read or sent. nil when the synthetic server is off.
    @MainActor
    static var materializer: AgentDataGatewayExportRunner.Materializer? {
        guard isActive else { return nil }
        return { dates, stagingVault, settings, _ in
            guard let root = stagingVault.vaultURL else {
                throw CocoaError(.fileNoSuchFile)
            }
            for date in dates {
                let url = ExportPathPlanner.aggregateFileURL(
                    vaultURL: root,
                    healthSubfolder: stagingVault.healthSubfolder,
                    settings: settings,
                    date: date,
                    format: .json
                )
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                let document: [String: Any] = [
                    "schema": HealthMdExportSchema.identifier,
                    "schema_version": HealthMdExportSchema.version,
                    "date": APIExportClient.dayString(from: date, timeZone: settings.exportTimeZoneOverride ?? .current),
                ]
                try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys]).write(to: url)
            }
            return ExportOrchestrator.ExportResult(
                successCount: dates.count, totalCount: dates.count, failedDateDetails: [],
                formatsPerDate: 1, looseAggregateFileCount: dates.count,
                isFileCategoryBreakdownComplete: true, completedDates: dates
            )
        }
    }

    /// Unsigned simulator builds have no Keychain entitlement, so UI-test runs
    /// keep the synthetic upload credential in their own defaults domain
    /// instead. nil (use the Keychain) when the synthetic server is off.
    static var keychain: (any KeychainStoring)? {
        isActive ? DefaultsKeychain() : nil
    }

    final class DefaultsKeychain: KeychainStoring, @unchecked Sendable {
        private let defaults = UserDefaults(suiteName: "com.codybontecou.healthmd.myselfmd.uitest")!

        func readInt(key: String) -> Int { defaults.integer(forKey: key) }
        func readIntOrThrow(key: String) throws -> Int? { defaults.object(forKey: key) as? Int }
        func writeInt(key: String, value: Int) { defaults.set(value, forKey: key) }
        func readString(key: String) -> String? { defaults.string(forKey: key) }
        func readStringOrThrow(key: String) throws -> String? { defaults.string(forKey: key) }
        func writeString(key: String, value: String) { defaults.set(value, forKey: key) }
        func writeStringOrThrow(key: String, value: String) throws { defaults.set(value, forKey: key) }
        func remove(key: String) { defaults.removeObject(forKey: key) }
        func removeOrThrow(key: String) throws { defaults.removeObject(forKey: key) }
    }

    /// Skips the browser: returns the redirect a successful sign-in would.
    @MainActor
    final class Authorizer: MyselfMdWebAuthorizing {
        nonisolated deinit {}
        func authorize(url: URL, callbackScheme: String) async throws -> URL {
            let state = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first { $0.name == "state" }?.value ?? ""
            return URL(string: "\(MyselfMdService.redirectURI)?code=synthetic-code&state=\(state)")!
        }
    }

    /// Synthetic account status; storage is full only in the storage_full scenario.
    static var syntheticStatus: String {
        let full = TestMode.myselfMdScenario == "storage_full"
        let used = full ? 1_000_000_000 : 120_000_000
        return syntheticStatusTemplate
            .replacingOccurrences(of: "{USED}", with: String(used))
            .replacingOccurrences(of: "{AVAILABLE}", with: String(1_000_000_000 - used))
            .replacingOccurrences(of: "{ORIGIN}", with: origin)
    }

    /// The server origin this build uses (production or the debug override), without a slash.
    static var origin: String {
        var value = MyselfMdService.baseURL.absoluteString
        while value.hasSuffix("/") { value.removeLast() }
        return value
    }

    private static let syntheticStatusTemplate = """
    {"connection":{"id":"c_synthetic","app":"health_md","device_name":"iPhone","profile_name":"Daily","last_upload_at":null,"idle_expires_at":"2027-01-21T07:00:12Z"},\
    "account":{"display_name":"Jordan","email":"j•••@example.com"},\
    "plan":{"tier":"included","source_app":"health_md","active":true},\
    "app_purchase":{"verified":true,"expires_at":null},\
    "storage":{"used_bytes":{USED},"quota_bytes":1000000000,"available_bytes":{AVAILABLE}},\
    "backfill":{"earliest_date":null},"sharing":null,"open_url":"{ORIGIN}/cloud/apps"}
    """

    final class StubProtocol: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.host == MyselfMdService.baseURL.host
        }

        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            let (status, body) = Self.response(for: request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json", "Cache-Control": "no-store"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }

        override func stopLoading() {}

        private static func response(for request: URLRequest) -> (Int, String) {
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            let scenario = TestMode.myselfMdScenario ?? "connected"
            switch (method, path) {
            case ("GET", let p) where p.hasSuffix("/.well-known/openid-configuration"):
                // Same host as the server this build uses, so the sign-in stays on this stub.
                return (200, #"{"authorization_endpoint":"{ORIGIN}/auth/realms/myselfmd/protocol/openid-connect/auth","token_endpoint":"{ORIGIN}/auth/realms/myselfmd/protocol/openid-connect/token"}"#
                    .replacingOccurrences(of: "{ORIGIN}", with: origin))
            case ("POST", let p) where p.hasSuffix("/openid-connect/token"):
                return (200, #"{"access_token":"synthetic-access-token","token_type":"Bearer","expires_in":600}"#)
            case ("POST", "/v1/connections") where scenario == "consent_required_connect":
                return (403, transportError("consent_required", "guardian_consent_required"))
            case ("POST", "/v1/connections"):
                return (201, #"{"connection_id":"c_synthetic","upload_credential":"mup_syntheticSYNTHETICsyntheticSYNTHETIC0123","idle_expiry_days":30,"account":{"display_name":"Jordan","email":"j•••@example.com"},"status":"# + syntheticStatus + "}")
            case ("GET", "/v1/connection"):
                return scenario == "signed_out" ? (401, transportError("unauthorized", "signed_out")) : (200, syntheticStatus)
            case ("DELETE", "/v1/connection"):
                return (204, "")
            case ("PUT", "/v1/connection/purchase"):
                return (204, "")
            case ("PUT", "/v1/connection/clinics"):
                return scenario == "signed_out" ? (401, transportError("unauthorized", "signed_out"))
                    : (200, #"{"connection_id":"c_synthetic","clinics":1,"reported_at":"2026-12-26T09:30:00.000Z"}"#)
            case ("POST", "/v1/ingest"):
                switch scenario {
                case "signed_out": return (401, transportError("unauthorized", "signed_out"))
                case "storage_full": return (403, transportError("quota_exceeded", "storage_full"))
                case "consent_required", "consent_required_connect":
                    return (403, transportError("consent_required", "guardian_consent_required"))
                case "history_limit" where request.value(forHTTPHeaderField: "Myselfmd-Upload") == "backfill":
                    return (403, transportError("history_limit", "history_limit"))
                default: return (200, acceptedReceipt)
                }
            default:
                return (404, #"{"error":"not_found"}"#)
            }
        }

        private static func transportError(_ error: String, _ reason: String) -> String {
            let fixURL = error == "consent_required" ? "\(origin)/cloud/family" : "\(origin)/cloud/apps"
            return #"{"schema":"myselfmd.transport_error","schema_version":1,"error":"\#(error)","reason":"\#(reason)","fix_url":"\#(fixURL)"}"#
        }

        private static let syntheticRevision = String(repeating: "0", count: 63) + "1"
        private static var acceptedReceipt: String {
            """
            {"schema":"healthmd.agent_ingest_response","schema_version":1,"outcome":"accepted",\
            "stored":{"revision_id":"\(syntheticRevision)","byte_count":1,"completeness":{"type":"complete"}},\
            "partition":{"owner_date":"2026-12-20","authoritative":{"revision_id":"\(syntheticRevision)",\
            "completeness":{"type":"complete"}},"complete_revision_present":true,"partial_revision_present":false}}
            """
        }
    }
}
