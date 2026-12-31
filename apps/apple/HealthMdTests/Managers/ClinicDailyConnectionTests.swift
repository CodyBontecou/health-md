import CryptoKit
import XCTest
@testable import HealthMd

/// Clinic daily connection (packages/contracts/clinic-sponsorship/v1/daily-connection.md).
/// Fictional clinic and endpoints only.
final class ClinicPolicyVerifierTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Grant: Decodable { let clinicID: String; let destinationID: String; let policyVersion: Int }
        struct Case: Decodable { let id: String; let token: String; let expected: Expected? }
        struct Expected: Decodable, Equatable {
            let issuer, audience, clinicID, destinationID: String
            let policyVersion: Int
            let refreshRequests: Bool
            var api: String? = nil
            var returnURL: String? = nil
        }
        let schema: String
        let issuer: String
        let audience: String
        let key_id: String
        let grant: Grant
        let public_key_der: String
        let cases: [Case]
    }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Managers
            .deletingLastPathComponent() // HealthMdTests
            .deletingLastPathComponent() // apps/apple
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repository
            .appendingPathComponent("packages/contracts/clinic-sponsorship/v1/policy-fixtures.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    func testSharedPolicyFixturesVerifyExactlyAsTheContractSays() throws {
        let fixture = try fixture()
        XCTAssertEqual(fixture.schema, "healthmd.clinic_policy_verification.fixtures")
        XCTAssertEqual(fixture.audience, ClinicPolicyVerifier.audience)
        let verifier = ClinicPolicyVerifier(issuer: fixture.issuer,
            trustedKeys: [fixture.key_id: try XCTUnwrap(Data(base64Encoded: fixture.public_key_der))])
        let binding = ClinicPolicyBinding(clinicID: fixture.grant.clinicID,
            destinationID: fixture.grant.destinationID, policyVersion: fixture.grant.policyVersion)
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 25)
        XCTAssertEqual(fixture.cases.first { $0.id == "valid-return-link" }?.expected?.returnURL,
                       "https://portal.clinic.example/patients")
        for id in ["http-return-link", "userinfo-return-link", "query-return-link", "number-return-link", "long-return-link"] {
            XCTAssertNotNil(fixture.cases.first { $0.id == id }, id)
            XCTAssertNil(fixture.cases.first { $0.id == id }?.expected, "\(id): an invalid return link voids the policy")
        }
        for testCase in fixture.cases {
            let policy = verifier.verify(testCase.token, boundTo: binding)
            guard let expected = testCase.expected else {
                XCTAssertNil(policy, testCase.id)
                continue
            }
            let actual = try XCTUnwrap(policy, testCase.id)
            XCTAssertEqual(Fixture.Expected(issuer: actual.issuer, audience: actual.audience, clinicID: actual.clinicID,
                destinationID: actual.destinationID, policyVersion: actual.policyVersion,
                refreshRequests: actual.refreshRequests, api: actual.api, returnURL: actual.returnURL),
                expected, testCase.id)
        }
    }

    func testPreviewChecksSignatureAndClaimsButNotTheGrantBinding() throws {
        let fixture = try fixture()
        let verifier = ClinicPolicyVerifier(issuer: fixture.issuer,
            trustedKeys: [fixture.key_id: try XCTUnwrap(Data(base64Encoded: fixture.public_key_der))])
        let bindingOnly: Set<String> = ["other-clinic", "other-destination", "other-version"]
        for testCase in fixture.cases {
            let preview = verifier.verifyForPreview(testCase.token)
            if testCase.expected != nil || bindingOnly.contains(testCase.id) {
                XCTAssertNotNil(preview, testCase.id)
            } else {
                XCTAssertNil(preview, testCase.id)
            }
        }
    }

    func testOtherTrustRootsRejectEveryFixture() throws {
        let fixture = try fixture()
        let stranger = ClinicPolicyVerifier(issuer: fixture.issuer,
            trustedKeys: [fixture.key_id: P256.Signing.PrivateKey().publicKey.derRepresentation])
        let binding = ClinicPolicyBinding(clinicID: fixture.grant.clinicID,
            destinationID: fixture.grant.destinationID, policyVersion: fixture.grant.policyVersion)
        for testCase in fixture.cases { XCTAssertNil(stranger.verify(testCase.token, boundTo: binding), testCase.id) }
    }

    /// The phone's catalog and the contract's `data-types.json` name the same types, groups apart.
    func testTheCatalogIsTheContractsIPhoneTypes() throws {
        struct File: Decodable {
            struct Group: Decodable { let id: String; let `private`: Bool }
            struct Item: Decodable { let id, group: String; let ios: String? }
            let groups: [Group]; let types: [Item]
        }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/contracts/clinic-sponsorship/v1/data-types.json")
        let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
        let phone = file.types.filter { $0.ios != nil }
        XCTAssertEqual(phone.filter { $0.ios != $0.id }.map(\.id), [], "an id is the app's own metric id")
        XCTAssertEqual(Set(phone.map(\.id)), Set(ClinicDataCatalog.metrics.map(\.id)))
        let privateGroups = Set(file.groups.filter(\.private).map(\.id))
        XCTAssertEqual(Set(phone.filter { privateGroups.contains($0.group) }.map(\.id)),
                       Set(ClinicDataCatalog.metrics.map(\.id).filter(ClinicDataCatalog.isPrivate)))
        XCTAssertTrue(ClinicDataCatalog.isPrivate("something_new"), "an unknown type is never treated as ordinary")
    }
}

final class ClinicDataChoiceTests: XCTestCase {
    private func request(_ types: [String], revision: Int = 1, at: String = "07:00") -> ClinicDataRequest {
        ClinicDataRequest(revision: revision, types: types, sendAt: at)!
    }

    func testMalformedRequestsAreRefused() throws {
        XCTAssertNil(ClinicDataRequest(revision: 0, types: ["steps"], sendAt: "07:00"))
        XCTAssertNil(ClinicDataRequest(revision: 1, types: [], sendAt: "07:00"))
        XCTAssertNil(ClinicDataRequest(revision: 1, types: ["steps", "steps"], sendAt: "07:00"))
        XCTAssertNil(ClinicDataRequest(revision: 1, types: ["Steps!"], sendAt: "07:00"))
        XCTAssertNil(ClinicDataRequest(revision: 1, types: ["steps"], sendAt: "24:00"))
        // A malformed request never costs the grant or the preview.
        let reply = try JSONDecoder().decode(ClinicLicensingReply.self, from: Data(
            #"{"grant":"g","clinicName":"c","sponsorshipID":"s","request":{"revision":"x"}}"#.utf8))
        XCTAssertNil(reply.request)
    }

    func testTheReviewStartsWithWhatWasAskedButNeverPrivateOrUnknownTypes() {
        let asked = request(["steps", "symptom_headache", "android.hrv_rmssd", "from_the_future"])
        XCTAssertEqual(ClinicDataChoice.suggestedTypes(for: asked), ["steps"])
        let choice = ClinicDataChoice(types: ["steps", "weight"], sendAt: "07:30", request: asked)
        XCTAssertEqual(choice.types, ["steps", "weight"])
        XCTAssertEqual(choice.added, ["weight"])
        XCTAssertEqual(choice.declined, ["symptom_headache"], "types this iPhone lacks do not read as turned off")
    }

    func testAChangedRequestStopsDroppedTypesButKeepsWhatThePatientAdded() {
        let choice = ClinicDataChoice(types: ["steps", "sleep_total", "weight"], sendAt: "07:00",
                                      request: request(["steps", "sleep_total", "hrv"]))
        XCTAssertEqual(choice.declined, ["hrv"])
        let next = choice.following(request(["steps", "heart_rate_avg"], revision: 2))
        XCTAssertEqual(next.types, ["steps", "weight"])
        XCTAssertEqual(next.declined, [])
        // Asked for and dropped again: still the patient's own addition.
        let asked = ClinicDataChoice(types: ["steps", "weight"], sendAt: "07:00",
                                     request: request(["steps", "weight"], revision: 3), previous: next)
        XCTAssertEqual(asked.following(request(["steps"], revision: 4)).types, ["steps", "weight"])
    }

    func testTheSelectionReportIsTheContractsShape() throws {
        let answered = request(["steps", "hrv"], revision: 2)
        let report = ClinicSelectionReport(choice: ClinicDataChoice(types: ["steps"], sendAt: "07:30", request: answered),
                                           answered: answered)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(report)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["requestRevision", "types", "declined", "sendAt", "platform"])
        XCTAssertEqual(object["platform"] as? String, "ios")
        XCTAssertEqual(object["declined"] as? [String], ["hrv"])
    }

    /// Types with no daily summary carry their own records; everything else stays a summary.
    func testRecordOnlyTypesCarryOnlyTheirOwnRecords() throws {
        var snapshot = ExportSettingsSnapshot.from(AdvancedExportSettings(userDefaults: UserDefaults(suiteName: UUID().uuidString)!))
        snapshot.setMetricSelection(MetricSelectionSnapshot(enabledMetricIDs: ["steps", "electrocardiograms", "weight"],
                                                           enabledCategoryIDs: [], nativeDetailMetricIDs: ["steps", "weight"]))
        let restricted = try XCTUnwrap(ClinicDataChoice(types: ["steps", "electrocardiograms"], sendAt: "07:00", request: nil)
            .restrict(snapshot))
        XCTAssertEqual(restricted.metricSelection.enabledMetricIDs, ["steps", "electrocardiograms"])
        XCTAssertEqual(restricted.metricSelection.nativeDetailMetricIDs, ["electrocardiograms"])
        XCTAssertEqual(restricted.detailPolicy.nativeDetailMetricIDs, ["electrocardiograms"])
        XCTAssertFalse(restricted.detailPolicy.healthKitSourceArchive.includesCanonicalArchive)
    }
}

final class ClinicInvitationLinkTests: XCTestCase {
    private let code = "AbCdEfGhIjKlMnOpQrStUvWxYz012345_-"

    func testCustomSchemeAndFragmentLinksFillInTheCode() {
        XCTAssertEqual(ClinicInvitationLink.code(from: URL(string: "healthmd://clinic/join?code=\(code)")!), code)
        XCTAssertEqual(ClinicInvitationLink.code(from: URL(string: "https://healthmd.app/c/#\(code)")!), code)
        XCTAssertEqual(ClinicInvitationLink.code(from: URL(string: "https://HealthMD.app/c#\(code)")!), code)
    }

    func testEverythingElseIsNotAnInvitation() {
        for raw in [
            "https://healthmd.app/c/\(code)", // path form: the code stays in the fragment
            "http://healthmd.app/c/#\(code)",
            "https://healthmd.app.evil.example/c/#\(code)",
            "https://user@healthmd.app/c/#\(code)",
            "https://healthmd.app:8443/c/#\(code)",
            "https://healthmd.app/c/?x=1#\(code)",
            "https://healthmd.app/c/#short",
            "healthmd://clinic/join?code=\(code)&code=\(code)",
            "healthmd://clinic/join?code=\(code)&redeem=1",
            "healthmd://clinic/join?code=\(code)#x",
            "healthmd://clinic/redeem?code=\(code)",
            "healthmd://other/join?code=\(code)",
            "healthmd://clinic/join?code=\(code)%21",
        ] {
            XCTAssertNil(ClinicInvitationLink.code(from: URL(string: raw)!), raw)
        }
    }
}

final class ClinicLicensingPreviewDenialTests: XCTestCase {
    private func body(_ error: String) -> Data { Data("{\"error\":\"\(error)\"}".utf8) }

    func testPreviewRepliesMapToTheContractScreens() {
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 403, data: body("invitation_used")), .invitationUsed)
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 403, data: body("invitation_unavailable")), .inactive)
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 403, data: body("sponsorship_inactive")), .sponsorshipEnded)
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 401, data: body("unauthorized")), .inactive)
        XCTAssertNil(ClinicLicensingClient.denial(statusCode: 500, data: body("invitation_used")))
        XCTAssertNil(ClinicLicensingClient.denial(statusCode: 403, data: Data("{\"error\":\"invitation_used\",\"x\":1}".utf8)))
        XCTAssertNil(ClinicLicensingClient.denial(statusCode: 403, data: body("rate_limited")))
    }

    /// C1/S5: redeem with a stale `expectedPolicyVersion` answers 409 with the current policy.
    func testRedeemPolicyChangedMapsToReviewAgain() {
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 409, data: body("policy_changed")), .policyChanged)
        XCTAssertEqual(ClinicLicensingClient.denial(statusCode: 409,
            data: Data(#"{"error":"policy_changed","policy":"p2.k.e30.sig"}"#.utf8)), .policyChanged)
        XCTAssertNil(ClinicLicensingClient.denial(statusCode: 409, data: body("conflict")))
        XCTAssertNil(ClinicLicensingClient.denial(statusCode: 403, data: body("policy_changed")))
    }
}

/// S5: the consent digest matches the shared contract fixture (same canonical form as Android).
final class ClinicPolicyDigestFixtureTests: XCTestCase {
    func testDigestsAndRequestKeysMatchTheContractFixture() throws {
        struct Fixture: Decodable {
            struct Policy: Decodable { let refreshRequests: Bool; let api: String?; let returnURL: String? }
            struct Case: Decodable { let id: String; let policy: Policy; let canonical, digest: String }
            struct Key: Decodable { let invitationCode, requestKey: String }
            struct UploadKey: Decodable { let invitationCode, uploadKey: String }
            let schema: String; let cases: [Case]; let request_keys: [Key]; let upload_keys: [UploadKey]
        }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/contracts/clinic-sponsorship/v1/policy-digest-fixtures.json")
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertEqual(fixture.schema, "healthmd.clinic_policy_consent_digest.fixtures")
        XCTAssertFalse(fixture.cases.isEmpty)
        for item in fixture.cases {
            let policy = ClinicPolicy(issuer: "i", audience: ClinicPolicyVerifier.audience, clinicID: "c",
                destinationID: "d", policyVersion: 1, refreshRequests: item.policy.refreshRequests,
                api: item.policy.api, returnURL: item.policy.returnURL)
            XCTAssertEqual(policy.canonicalContent, item.canonical, item.id)
            XCTAssertEqual(policy.contentDigest, item.digest, item.id)
        }
        XCTAssertFalse(fixture.request_keys.isEmpty)
        for key in fixture.request_keys {
            XCTAssertEqual(ClinicRequestKey.derive(invitationCode: key.invitationCode), key.requestKey)
        }
        XCTAssertFalse(fixture.upload_keys.isEmpty)
        for key in fixture.upload_keys {
            XCTAssertEqual(ClinicRequestKey.deriveUpload(invitationCode: key.invitationCode), key.uploadKey)
        }
    }
}

// MARK: - Manager: preview, join, policy, end

@MainActor
final class ClinicDailyConnectionManagerTests: XCTestCase {
    // STATIC RETENTION JUSTIFICATION: see ExportProfileCoordinatorTests; MainActor deinit of
    // nested ObservableObjects aborts on older simulator runtimes.
    private static var retained: [AnyObject] = []

    private final class Memory: KeychainStoring, @unchecked Sendable {
        var values: [String: String] = [:]
        func readInt(key: String) -> Int { 0 }
        func readIntOrThrow(key: String) throws -> Int? { nil }
        func writeInt(key: String, value: Int) {}
        func readString(key: String) -> String? { values[key] }
        func readStringOrThrow(key: String) throws -> String? { values[key] }
        func writeString(key: String, value: String) { values[key] = value }
        func writeStringOrThrow(key: String, value: String) throws { values[key] = value }
        func remove(key: String) { values[key] = nil }
        func removeOrThrow(key: String) throws { values[key] = nil }
    }

    @MainActor private final class Service: ClinicLicensingServing {
        let key = P256.Signing.PrivateKey()
        var previewError: ClinicLicensingError?
        var redeemErrors: [ClinicLicensingError] = []
        var refreshError: ClinicLicensingError?
        var policyVersion = 1
        var policyClinicID = "example-clinic"
        var sendsPolicy = true
        var previewHost: String? = "intake.clinic.example"
        /// The clinic's own server in the signed policy; the preview may show another value.
        var previewAPI: String?
        var redeemedAPI: String?
        /// What licensing holds; nil when the clinic's own server holds it.
        var request: ClinicDataRequest? = ClinicDataRequest(revision: 1, types: ["sleep_total", "steps"], sendAt: "07:00")
        var clinicServerRequest: ClinicDataRequest?
        var reportError: ClinicLicensingError?
        private(set) var licensingReports: [ClinicSelectionReport] = []
        private(set) var clinicReports: [(ClinicSelectionReport, api: String, key: String)] = []
        private(set) var requestKeys: [String] = []
        /// Contract C1: answer redeem with 409 when `expectedPolicyVersion` differs.
        var enforcesExpectedVersion = true
        var redeemVersion: Int?
        var clinicName = "Example Clinic"
        var endpoint = "https://intake.clinic.example/healthmd"
        var issuedAt: Int64 = 1_000_000
        private(set) var redeemCount = 0
        private(set) var expectedVersions: [Int?] = []

        func preview(code: String) async throws -> ClinicInvitationPreview {
            if let previewError { throw previewError }
            return ClinicInvitationPreview(clinicName: clinicName, endpointHost: previewHost,
                                           expiresAtMilliseconds: 2_000_000,
                                           policy: sendsPolicy ? policy(api: previewAPI) : nil,
                                           request: sendsPolicy ? request : nil)
        }

        func redeem(code: String, installationID: String, enrollmentSecret: String,
                    expectedPolicyVersion: Int?) async throws -> ClinicLicensingReply {
            redeemCount += 1
            expectedVersions.append(expectedPolicyVersion)
            if !redeemErrors.isEmpty { throw redeemErrors.removeFirst() }
            if enforcesExpectedVersion, let expectedPolicyVersion, expectedPolicyVersion != (redeemVersion ?? policyVersion) {
                throw ClinicLicensingError.policyChanged
            }
            if let redeemVersion { policyVersion = redeemVersion }
            previewAPI = redeemedAPI
            return reply(installationID)
        }

        func refresh(token: String, installationID: String) async throws -> ClinicLicensingReply {
            if let refreshError { throw refreshError }
            return reply(installationID)
        }

        func disconnect(token: String, installationID: String) async throws {}

        private func reply(_ installationID: String) -> ClinicLicensingReply {
            ClinicLicensingReply(grant: sign("v1", [
                "issuer": "https://licensing.test.invalid", "audience": "healthmd-clinic-access",
                "installationID": installationID, "sponsorshipID": "s1", "clinicID": "example-clinic",
                "destinationID": "primary", "policyVersion": policyVersion,
                "endpoint": endpoint,
                "issuedAtMilliseconds": issuedAt, "expiresAtMilliseconds": issuedAt + 6 * 86_400_000,
            ]), clinicName: clinicName, sponsorshipID: "s1", refreshToken: nil,
                policy: sendsPolicy ? policy(api: redeemedAPI) : nil, request: sendsPolicy ? request : nil)
        }

        func select(token: String, installationID: String, selection: ClinicSelectionReport) async throws {
            if let reportError { throw reportError }
            licensingReports.append(selection)
        }

        func clinicRequest(api: String, key: String) async throws -> ClinicDataRequest {
            requestKeys.append(key)
            guard let clinicServerRequest else { throw ClinicLicensingError.unavailable }
            return clinicServerRequest
        }

        func report(_ selection: ClinicSelectionReport, api: String, key: String) async throws {
            if let reportError { throw reportError }
            clinicReports.append((selection, api, key))
        }

        func policy(api: String?) -> String {
            var claims: [String: Any] = ["issuer": "https://licensing.test.invalid", "audience": "healthmd-clinic-policy",
                "clinicID": policyClinicID, "destinationID": "primary", "policyVersion": policyVersion, "refreshRequests": true]
            if let api { claims["api"] = api }
            return sign("p2", claims)
        }

        private func sign(_ version: String, _ claims: [String: Any]) -> String {
            func b64(_ data: Data) -> String {
                data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
                    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            }
            let content = "\(version).k1.\(b64(try! JSONSerialization.data(withJSONObject: claims)))"
            return "\(content).\(b64(try! key.signature(for: Data(content.utf8)).rawRepresentation))"
        }
    }

    private let code = "uitest-ok-editable-000000000000000000"
    private var notifications: [String] = []
    private var now: Int64 = 1_000_500

    private var applied: [ClinicSponsorshipStatus] = []

    private func make(_ service: Service, keychain: Memory = Memory()) throws -> ClinicSponsorshipManager {
        let configuration = try ClinicLicensingConfiguration(baseURL: URL(string: "https://licensing.test.invalid/")!,
            issuer: "https://licensing.test.invalid", audience: "healthmd-clinic-access",
            trustedKeys: ["k1": service.key.publicKey.derRepresentation])
        let manager = ClinicSponsorshipManager(configuration: configuration, keychain: keychain, client: service,
            clock: { [unowned self] in self.now },
            postNotification: { [unowned self] title, body, _ in self.notifications.append(title); self.bodies.append(body) },
            applyStatus: { [unowned self] in self.applied.append($0) })
        Self.retained.append(manager)
        return manager
    }

    private var bodies: [String] = []

    /// The real path: preview, then agree to exactly what the preview showed.
    @discardableResult
    private func join(_ manager: ClinicSponsorshipManager, _ code: String) async -> ClinicJoinResult {
        guard case .ready(let preview) = await manager.preview(code: code) else { return .failed }
        return await manager.join(preview, choosing: asked(preview))
    }

    private func asked(_ preview: ClinicJoinPreview) -> ClinicDataChoice {
        ClinicDataChoice(types: preview.request.map(ClinicDataChoice.suggestedTypes) ?? [],
                         sendAt: preview.request?.sendAt ?? "07:00", request: preview.request)
    }

    private static let endpoint = "https://intake.clinic.example/healthmd"
    private static let api = "https://api.clinic.example/healthmd/"

    func testPreviewCreatesNothingAndMapsDenials() async throws {
        let service = Service()
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("expected a preview") }
        XCTAssertEqual(preview.clinicName, "Example Clinic")
        XCTAssertEqual(preview.request?.types, ["sleep_total", "steps"])
        XCTAssertEqual(preview.endpointHost, "intake.clinic.example")
        XCTAssertFalse(manager.status.active)
        XCTAssertFalse(manager.status.enrollmentPending)
        XCTAssertEqual(service.redeemCount, 0, "a preview never redeems")

        service.previewError = .invitationUsed
        do { let result = await manager.preview(code: code); XCTAssertEqual(result, .used) }
        service.previewError = .inactive
        do { let result = await manager.preview(code: code); XCTAssertEqual(result, .expired) }
        service.previewError = .unavailable
        do { let result = await manager.preview(code: code); XCTAssertEqual(result, .offline) }
        do { let result = await manager.preview(code: "short"); XCTAssertEqual(result, .expired) }
    }

    func testPreviewHostIsDisplayOnlyAndFallsBackWhenMissingOrOdd() async throws {
        let service = Service()
        let manager = try make(service)
        for (raw, shown) in [(nil, nil), ("", nil), ("Intake.Clinic.Example:8443", "intake.clinic.example:8443"),
                             ("intake.clinic.example/path", nil), ("user@intake.clinic.example", nil),
                             ("intake clinic", nil), ("-bad.example", nil)] as [(String?, String?)] {
            service.previewHost = raw
            guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("preview") }
            XCTAssertEqual(preview.endpointHost, shown, raw ?? "nil")
        }
        // Old services omit the field entirely.
        let old = try JSONDecoder().decode(ClinicInvitationPreview.self,
            from: Data(#"{"clinicName":"Example Clinic","expiresAtMilliseconds":1,"policy":null}"#.utf8))
        XCTAssertNil(old.endpointHost)
        let current = try JSONDecoder().decode(ClinicInvitationPreview.self,
            from: Data(#"{"clinicName":"Example Clinic","endpointHost":"intake.clinic.example","expiresAtMilliseconds":1}"#.utf8))
        XCTAssertEqual(current.endpointHost, "intake.clinic.example")
    }

    func testAgreeRedeemsAppliesTheBoundPolicyAndRecordsConsent() async throws {
        let manager = try make(Service())
        do { let result = await join(manager, code); XCTAssertEqual(result, .joined) }
        XCTAssertTrue(manager.status.active)
        XCTAssertTrue(manager.status.sharingAuthorized)
        XCTAssertEqual(manager.status.choice?.types, ["sleep_total", "steps"])
        XCTAssertEqual(manager.status.choice?.sendAt, "07:00")
        XCTAssertNil(manager.status.pendingRequest)
        XCTAssertEqual(manager.status.endpointHost, "intake.clinic.example")
    }

    func testAPolicyForAnotherGrantIsNeverApplied() async throws {
        let service = Service()
        service.policyClinicID = "another-clinic"
        let manager = try make(service)
        do { let result = await join(manager, code); XCTAssertEqual(result, .joinedWithoutPolicy) }
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.policy)
        XCTAssertFalse(manager.status.sharingAuthorized, "no policy: daily sending stays paused")
    }

    func testOfflineRedeemKeepsTheInvitationAndRetryFinishes() async throws {
        let service = Service()
        service.redeemErrors = [.unavailable]
        let manager = try make(service)
        do { let result = await join(manager, code); XCTAssertEqual(result, .pending) }
        XCTAssertTrue(manager.status.enrollmentPending)
        do { let result = await manager.retryPendingEnrollment(); XCTAssertEqual(result, .joined) }
        XCTAssertFalse(manager.status.enrollmentPending)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    func testSharingOffThenOnNeedsANewChoice() async throws {
        let manager = try make(Service())
        _ = await join(manager, code)
        try manager.setSharingAuthorized(false)
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertNotNil(manager.status.policy, "sharing off keeps the clinic's policy")
        try manager.setSharingAuthorized(true)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    func testAPolicyChangeAsksForConsentAgain() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.policyVersion = 2
        await manager.refresh()
        XCTAssertEqual(manager.status.policy?.policyVersion, 2)
        XCTAssertFalse(manager.status.sharingAuthorized, "consent binds the policy version")
    }

    func testRefreshDeniedEndsSponsorshipAndKeepsOnlyTheReason() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        await manager.recordClinicDelivery(endpoint: "https://intake.clinic.example/healthmd", succeeded: true, notify: true)
        XCTAssertNotNil(manager.status.lastSentAt)
        XCTAssertEqual(notifications, ["Health.md"], "S11: lock-screen safe, no clinic name")
        await manager.recordClinicDelivery(endpoint: "https://intake.clinic.example/healthmd", succeeded: true,
                                           missedLabResults: true, notify: true)
        XCTAssertEqual(bodies.last, ClinicSponsorshipManager.missedLabResultsMessage, "never reported as everything sent")

        service.refreshError = .inactive
        await manager.refresh()
        XCTAssertFalse(manager.status.active)
        XCTAssertNil(manager.status.policy)
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertEqual(manager.status.endedClinicName, "Example Clinic")
        XCTAssertEqual(notifications.last, "Health.md")
        XCTAssertFalse((notifications + bodies).contains { $0.contains("Example Clinic") }, "S11")
        manager.dismissEnded()
        XCTAssertNil(manager.status.endedClinicName)
    }

    /// Owner decision 2026-12-27: the 14 days after `sponsorship_inactive` are a wording-only
    /// "connection ends" notice; they never unlock the patient's own exports.
    func testSponsorshipInactiveShowsTheConnectionEndsNoticeForFourteenDays() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.refreshError = .sponsorshipEnded
        let learned = now
        await manager.refresh()
        XCTAssertFalse(manager.status.active, "sending stops at once")
        XCTAssertNil(manager.status.policy)
        let end = try XCTUnwrap(manager.status.graceEndsAt)
        XCTAssertEqual(Int64(end.timeIntervalSince1970 * 1_000), learned + 14 * 86_400_000)
        XCTAssertEqual(manager.status.graceClinicName, "Example Clinic")
        XCTAssertEqual(notifications.last, "Health.md")
        XCTAssertEqual(bodies.last, "Nothing more is sent. Open Health.md to see your plan.")
        XCTAssertFalse(bodies.contains { $0.localizedCaseInsensitiveContains("free") }, "no free access is promised")
        XCTAssertFalse((notifications + bodies).contains { $0.contains("Example Clinic") }, "S11")

        // Closing the notice keeps the grace.
        manager.dismissEnded()
        XCTAssertNil(manager.status.endedClinicName)
        XCTAssertNotNil(manager.status.graceEndsAt)

        // Day 13: still in grace. Then the clock is set back to day 1: never extended past the cap.
        now = learned + 13 * 86_400_000
        manager.dismissEnded()
        XCTAssertNotNil(manager.status.graceEndsAt)
        now = learned + 86_400_000
        manager.dismissEnded()
        XCTAssertEqual(manager.status.graceEndsAt, end, "a clock set back never moves the end")
        // A clock before the moment the phone learned it counts as over.
        now = learned - 1
        manager.dismissEnded()
        XCTAssertNil(manager.status.graceEndsAt)
        // After 14 days: no notice.
        now = learned + 14 * 86_400_000
        manager.dismissEnded()
        XCTAssertNil(manager.status.graceEndsAt)
    }

    func testAClockSetBackAfterTheGraceDoesNotReopenIt() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.refreshError = .sponsorshipEnded
        let learned = now
        await manager.refresh()
        now = learned + 15 * 86_400_000
        manager.dismissEnded()
        XCTAssertNil(manager.status.graceEndsAt)
        now = learned + 2 * 86_400_000
        manager.dismissEnded()
        XCTAssertNil(manager.status.graceEndsAt, "the highest time seen is kept")
    }

    func testOtherDefinitiveRefreshDenialsAndPatientDisconnectHaveNoGrace() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.refreshError = .inactive
        await manager.refresh()
        XCTAssertNil(manager.status.graceEndsAt)

        let other = try make(Service())
        _ = await join(other, code)
        try await other.disconnect()
        XCTAssertNil(other.status.graceEndsAt)
    }

    func testRejoiningAfterTheClinicEndedItClearsTheGrace() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.refreshError = .sponsorshipEnded
        await manager.refresh()
        XCTAssertNotNil(manager.status.graceEndsAt)
        service.refreshError = nil
        _ = await join(manager, "uitest-ok-locked-00000000000000000000")
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.graceEndsAt)
        XCTAssertNil(manager.status.endedClinicName)
    }

    func testANetworkOutageDuringRefreshKeepsAccess() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await join(manager, code)
        service.refreshError = .unavailable
        await manager.refresh()
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.endedClinicName)
    }

    func testPatientDisconnectLeavesNoEndedNotice() async throws {
        let manager = try make(Service())
        _ = await join(manager, code)
        try await manager.disconnect()
        XCTAssertFalse(manager.status.active)
        XCTAssertNil(manager.status.endedClinicName)
    }

    // MARK: - Review fixes (2026-12-27): each reproduces a finding before its fix.

    /// S1, the key scenario: a paid user whose clinic ended access, in a background export with
    /// no view, makes no request to the clinic endpoint, and never sends with personal access.
    func testPaidUserAfterTheClinicEndedAccessMakesNoRequestToTheClinicEndpoint() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        let endpoint = URL(string: "https://intake.clinic.example/healthmd")!
        service.refreshError = .sponsorshipEnded
        await manager.refresh()
        XCTAssertFalse(manager.status.active)
        XCTAssertTrue(manager.isClinicEndpoint(endpoint.absoluteString), "remembered after access ends")

        // Production decision and context, built on this manager, for a paying person.
        let decision = await APIExportClient.authorization(endpoint, clinic: manager) { true }
        XCTAssertNotEqual(decision, .allowedPersonal, "never personal access for a clinic endpoint")
        XCTAssertFalse(decision.isAllowed)
        XCTAssertTrue(APIExportClient.clinicContext(endpoint, clinic: manager).managed)

        ExternalIntegrationURLProtocolStub.reset()
        defer { ExternalIntegrationURLProtocolStub.reset() }
        final class Count: @unchecked Sendable { var value = 0 }
        let requests = Count()
        ExternalIntegrationURLProtocolStub.setHandler { _ in
            requests.value += 1
            return (HTTPURLResponse(url: endpoint, statusCode: 202, httpVersion: nil, headerFields: nil)!, Data())
        }
        let client = APIExportClient(session: .externalIntegrationTestSession(),
            authorizeAccess: { url in await APIExportClient.authorization(url, clinic: manager) { true } },
            clinicContext: { url in APIExportClient.clinicContext(url, clinic: manager) })
        let destination = APIExportDestinationSnapshot(endpointURL: endpoint,
            authorizationHeaderValue: "Bearer personal-secret", displayName: "Clinic",
            redactedEndpointDescription: endpoint.absoluteString)
        do { _ = try await client.upload(payload: Data("{}".utf8), destination: destination); XCTFail("must refuse") }
        catch APIExportClientError.accessDenied {}
        XCTAssertEqual(requests.value, 0, "no request reaches the clinic endpoint")

        // The patient leaving is the same: still clinic-bound, still refused.
        let other = try make(Service())
        await join(other, code)
        try await other.disconnect()
        let left = await APIExportClient.authorization(endpoint, clinic: other) { true }
        XCTAssertFalse(left.isAllowed)
    }

    /// S1: a personal endpoint is unaffected by the clinic.
    func testPersonalEndpointsKeepPersonalAccess() async throws {
        let manager = try make(Service())
        await join(manager, code)
        let personal = URL(string: "https://api.example.com/healthmd")!
        XCTAssertFalse(manager.isClinicEndpoint(personal.absoluteString))
        let decision = await APIExportClient.authorization(personal, clinic: manager) { true }
        XCTAssertEqual(decision, .allowedPersonal)
    }

    /// S2: the status reaches the outside-view hook when access ends, with no view involved.
    func testAccessEndingReachesTheOutsideViewHookWithoutAView() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        XCTAssertEqual(applied.last?.managedProfileMaySend, true)
        service.refreshError = .inactive
        await manager.refresh()
        let last = try XCTUnwrap(applied.last)
        XCTAssertFalse(last.active)
        XCTAssertFalse(last.hasMembership, "access ended: the hook clears the managed profile")

        let other = try make(Service())
        await join(other, code)
        try await other.disconnect()
        XCTAssertEqual(applied.last?.hasMembership, false, "the patient left")
    }

    /// S5: join sends the previewed policy version; a 409 shows the new policy and records nothing.
    func testAPolicyChangedBetweenPreviewAndAgreeShowsTheNewPolicy() async throws {
        let service = Service()
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("preview") }
        service.redeemVersion = 2
        service.redeemedAPI = Self.api
        service.previewAPI = Self.api
        service.policyVersion = 2
        let result = await manager.join(preview, choosing: asked(preview))
        XCTAssertEqual(service.expectedVersions, [1])
        guard case .policyChanged(let fresh) = result else { return XCTFail("expected the new policy, got \(result)") }
        XCTAssertEqual(fresh.policy?.api, Self.api)
        XCTAssertFalse(manager.status.active, "a 409 creates nothing")
        XCTAssertFalse(manager.status.enrollmentPending)

        do { let joined = await manager.join(fresh, choosing: asked(fresh)); XCTAssertEqual(joined, .joined) }
        XCTAssertEqual(service.expectedVersions, [1, 2])
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    /// S5: an older service that ignores the version: the redeemed content differs from the
    /// preview, so no consent is recorded until the patient agrees to the new policy.
    func testRedeemedContentDifferentFromThePreviewRecordsNoConsent() async throws {
        let service = Service()
        service.enforcesExpectedVersion = false
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("preview") }
        service.redeemedAPI = Self.api
        let result = await manager.join(preview, choosing: asked(preview))
        guard case .policyChanged(let changed) = result else { return XCTFail("expected review again, got \(result)") }
        XCTAssertTrue(manager.status.active)
        XCTAssertFalse(manager.status.sharingAuthorized, "no consent for a policy the patient did not see")
        XCTAssertEqual(changed.policy?.api, Self.api)

        // Agreeing to an outdated copy is refused; agreeing to the shown one records consent.
        guard case .policyChanged = manager.agreeAgain(preview, choosing: asked(preview)) else { return XCTFail("outdated copy accepted") }
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertEqual(manager.agreeAgain(changed, choosing: asked(changed)), .joined)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    /// S5: the endpoint host shown in the preview must be the grant's.
    func testARedeemToAnotherHostThanThePreviewRecordsNoConsent() async throws {
        let service = Service()
        service.previewHost = "other.clinic.example"
        let manager = try make(service)
        let result = await join(manager, code)
        guard case .policyChanged = result else { return XCTFail("expected review again, got \(result)") }
        XCTAssertFalse(manager.status.sharingAuthorized)
    }

    /// S5: consent binds the policy's content too: a same-version change asks again.
    func testASameVersionContentChangeAsksForConsentAgain() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        XCTAssertTrue(manager.status.sharingAuthorized)
        service.redeemedAPI = Self.api
        await manager.refresh()
        XCTAssertEqual(manager.status.policy?.api, Self.api)
        XCTAssertEqual(manager.status.policy?.policyVersion, 1)
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertFalse(manager.authorizeCached(endpoint: "https://intake.clinic.example/healthmd").isAllowed)
        try manager.setSharingAuthorized(true, agreedPolicyDigest: manager.status.policy?.contentDigest)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    /// The phone was off for longer than a grant lasts: nothing goes out until it is renewed, and the
    /// renewal is the same connection, so consent and a typed clinic token stay. A new policy asks again.
    func testARenewalAfterALapseKeepsConsentOnlyForTheSameBinding() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        try manager.setUploadAuthorization("Bearer clinic-issued")
        let endpoint = service.endpoint

        now += 8 * 86_400_000
        service.refreshError = .unavailable
        await manager.refresh()
        XCTAssertTrue(manager.status.grantLapsed)
        let offline = await manager.authorizeExport(endpoint: endpoint)
        XCTAssertFalse(offline)

        service.refreshError = nil
        service.issuedAt = now - 500
        let renewed = await manager.authorizeExport(endpoint: endpoint)
        XCTAssertTrue(renewed)
        XCTAssertTrue(manager.status.managedProfileMaySend)
        XCTAssertEqual(manager.uploadAuthorization(endpoint: endpoint), "Bearer clinic-issued")

        now += 8 * 86_400_000
        service.issuedAt = now - 500
        service.policyVersion = 2
        await manager.refresh()
        XCTAssertTrue(manager.status.active)
        XCTAssertFalse(manager.status.sharingAuthorized, "a new policy needs fresh consent")
        XCTAssertFalse(manager.status.grantLapsed)
    }

    // MARK: Requests (revision 3)

    func testPatientSendsExactlyWhatTheyChose() async throws {
        let service = Service()
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("preview") }
        let mine = ClinicDataChoice(types: ["steps", "weight"], sendAt: "09:15", request: preview.request)
        do { let result = await manager.join(preview, choosing: mine); XCTAssertEqual(result, .joined) }
        XCTAssertEqual(manager.sendChoice(endpoint: Self.endpoint)?.types, ["steps", "weight"])
        XCTAssertNil(manager.sendChoice(endpoint: "https://other.example/healthmd"))
        await manager.reportSelection()
        XCTAssertEqual(service.licensingReports.last?.declined, ["sleep_total"])
        XCTAssertEqual(service.licensingReports.last?.sendAt, "09:15")

        // Everything off: nothing may be sent, and nothing falls back to another selection.
        try manager.choose(types: [], sendAt: "09:15")
        XCTAssertFalse(manager.status.managedProfileMaySend)
        XCTAssertNil(manager.sendChoice(endpoint: Self.endpoint))
        XCTAssertFalse(manager.authorizeCached(endpoint: Self.endpoint).isAllowed)
        XCTAssertTrue(manager.status.sharingAuthorized == false || manager.status.choice?.types == [])
    }

    func testJoiningNeedsAtLeastOneType() async throws {
        let service = Service()
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("preview") }
        let none = ClinicDataChoice(types: [], sendAt: "07:00", request: preview.request)
        do { let result = await manager.join(preview, choosing: none); XCTAssertEqual(result, .failed) }
        XCTAssertEqual(service.redeemCount, 0)
    }

    func testANewRequestWaitsWhileApprovedTypesKeepSending() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        service.request = ClinicDataRequest(revision: 2, types: ["steps", "hrv", "symptom_headache"], sendAt: "08:00")
        await manager.refresh()
        XCTAssertEqual(manager.sendChoice(endpoint: Self.endpoint)?.types, ["steps"], "dropped sleep stops, nothing new starts")
        XCTAssertEqual(manager.status.choice?.sendAt, "07:00")
        XCTAssertEqual(manager.status.pendingRequest?.newTypes, ["hrv", "symptom_headache"])
        XCTAssertEqual(manager.status.pendingRequest?.newTime, "08:00")
        XCTAssertTrue(manager.status.sharingAuthorized, "a request never touches consent")
        XCTAssertEqual(notifications, ["Health.md"])
        XCTAssertEqual(service.licensingReports.last?.requestRevision, 1, "not answered yet")
        await manager.refresh()
        XCTAssertEqual(notifications.count, 1, "the same request is announced once")

        // An unrelated edit does not answer it.
        try manager.choose(types: ["steps", "weight"], sendAt: "07:00")
        XCTAssertEqual(manager.status.pendingRequest?.newTypes, ["hrv", "symptom_headache"])
        XCTAssertEqual(manager.status.choice?.declined, [])

        let pending = try XCTUnwrap(manager.status.pendingRequest)
        try manager.choose(types: ["steps", "weight", "hrv"], sendAt: "08:00", answering: pending.request)
        XCTAssertNil(manager.status.pendingRequest)
        XCTAssertEqual(manager.status.choice?.types, ["hrv", "steps", "weight"])
        XCTAssertEqual(manager.status.choice?.declined, ["symptom_headache"])
        await manager.reportSelection()
        XCTAssertEqual(service.licensingReports.last?.requestRevision, 2)

        // Fewer types and the same time: nothing to decide.
        service.request = ClinicDataRequest(revision: 3, types: ["hrv"], sendAt: "08:00")
        await manager.refresh()
        XCTAssertNil(manager.status.pendingRequest)
        XCTAssertEqual(manager.status.choice?.types, ["hrv", "weight"], "the patient's own addition stays")
        XCTAssertEqual(service.licensingReports.last?.requestRevision, 3)
    }

    /// The clinic can tell whose data arrived: every send carries this patient's own key.
    func testUploadsCarryThePatientsOwnKey() async throws {
        let service = Service()
        let manager = try make(service)
        do { let result = await join(manager, code); XCTAssertEqual(result, .joined) }
        let endpoint = try XCTUnwrap(URL(string: Self.endpoint))
        let key = "Bearer " + ClinicRequestKey.deriveUpload(invitationCode: code)
        XCTAssertEqual(APIExportClient.clinicContext(endpoint, clinic: manager).authorization, key)
        XCTAssertNil(manager.uploadAuthorization(endpoint: "https://other.example/upload"), "only the clinic gets it")
        await manager.refresh()
        XCTAssertEqual(manager.uploadAuthorization(endpoint: Self.endpoint), key, "a refresh keeps it")

        try manager.setUploadAuthorization("Bearer synthetic-clinic-token")
        XCTAssertEqual(manager.uploadAuthorization(endpoint: Self.endpoint), "Bearer synthetic-clinic-token")
        try manager.setUploadAuthorization("")
        XCTAssertEqual(manager.uploadAuthorization(endpoint: Self.endpoint), key)
    }

    func testTheClinicsOwnServerHoldsTheRequest() async throws {
        let service = Service()
        service.request = nil
        service.previewAPI = Self.api; service.redeemedAPI = Self.api
        let manager = try make(service)
        do { let result = await manager.preview(code: code)
            XCTAssertEqual(result, .requestUnavailable(clinicName: "Example Clinic"), "joining waits and says so") }

        service.clinicServerRequest = ClinicDataRequest(revision: 1, types: ["steps"], sendAt: "07:00")
        do { let result = await join(manager, code); XCTAssertEqual(result, .joined) }
        await manager.reportSelection()
        XCTAssertEqual(service.requestKeys.last, ClinicRequestKey.derive(invitationCode: code))
        XCTAssertEqual(service.clinicReports.last?.api, Self.api)
        XCTAssertEqual(service.clinicReports.last?.key, ClinicRequestKey.derive(invitationCode: code))
        XCTAssertTrue(service.licensingReports.isEmpty, "Health.md never receives the selection")

        // The server goes down: approved types keep sending.
        service.clinicServerRequest = nil
        let allowed = await manager.authorizeExport(endpoint: Self.endpoint)
        XCTAssertTrue(allowed)
        XCTAssertEqual(manager.sendChoice(endpoint: Self.endpoint)?.types, ["steps"])
    }

    func testAFailedReportIsSentAgainWithTheNextRefresh() async throws {
        let service = Service()
        service.reportError = .unavailable
        let manager = try make(service)
        await join(manager, code)
        await manager.refresh()
        XCTAssertTrue(service.licensingReports.isEmpty)
        XCTAssertTrue(manager.status.managedProfileMaySend, "a failed report never stops sending")
        service.reportError = nil
        await manager.refresh()
        XCTAssertEqual(service.licensingReports.count, 1)
        await manager.refresh()
        XCTAssertEqual(service.licensingReports.count, 1, "reported once")
    }

    func testAnotherEndpointStartsFromNothing() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        service.endpoint = "https://intake.clinic.example/moved"
        await manager.refresh()
        XCTAssertNil(manager.status.choice)
        XCTAssertFalse(manager.status.managedProfileMaySend)
        XCTAssertEqual(manager.status.pendingRequest?.newTypes, ["sleep_total", "steps"])
    }

    func testSendsThatFindNoDataSaySoUntilOneSucceeds() async throws {
        let manager = try make(Service())
        await join(manager, code)
        await manager.recordClinicDelivery(endpoint: Self.endpoint, succeeded: false, foundNoData: true, notify: false)
        let since = try XCTUnwrap(manager.status.noDataSince)
        await manager.recordClinicDelivery(endpoint: Self.endpoint, succeeded: false, foundNoData: true, notify: false)
        XCTAssertEqual(manager.status.noDataSince, since)
        await manager.recordClinicDelivery(endpoint: Self.endpoint, succeeded: true, notify: false)
        XCTAssertNil(manager.status.noDataSince)
    }

    /// S9: a member never joins a second clinic, even with an expired grant; nothing is redeemed.
    func testJoiningASecondClinicWhileAMemberIsBlocked() async throws {
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        service.clinicName = "Second Example Clinic"
        guard case .ready(let second) = await manager.preview(code: "uitest-ok-second-0000000000000000000") else {
            return XCTFail("preview")
        }
        do { let joined = await manager.join(second, choosing: asked(second)); XCTAssertEqual(joined, .alreadyMember(clinicName: "Example Clinic")) }
        XCTAssertEqual(service.redeemCount, 1)
        XCTAssertEqual(manager.status.clinicName, "Example Clinic")

        // The grant expires (offline for days): still a member, still blocked.
        now += 8 * 86_400_000
        service.refreshError = .unavailable
        await manager.refresh()
        XCTAssertFalse(manager.status.active)
        XCTAssertTrue(manager.status.hasMembership)
        do { let joined = await manager.join(second, choosing: asked(second)); XCTAssertEqual(joined, .alreadyMember(clinicName: "Example Clinic")) }
        XCTAssertEqual(service.redeemCount, 1)
    }

    /// S3: "Use clinic destination" is v1 only, also when a revision-2 policy fails to verify.
    func testRevisionTwoClinicsNeverOfferTheClinicDestination() async throws {
        let service = Service()
        service.policyClinicID = "another-clinic" // a policy is offered but never verifies
        let manager = try make(service)
        await join(manager, code)
        XCTAssertTrue(manager.status.revision2)
        XCTAssertThrowsError(try manager.requestClinicDestination())
    }

    /// Owner decision 2026-12-27 (reverses S7): neither an active sponsorship nor the 14-day
    /// notice after it is paid access for the patient's own exports. With the free export used,
    /// a person without a purchase cannot export, whatever the clinic state.
    func testASponsorshipNeverGivesPersonalExportAccess() async throws {
        let purchases = PurchaseManager(keychain: FakeKeychainStore(), defaults: FakeUserDefaults())
        LifecycleHarness.retain(purchases)
        purchases.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let service = Service()
        let manager = try make(service)
        await join(manager, code)
        XCTAssertTrue(manager.status.active)
        XCTAssertFalse(purchases.isUnlocked)
        XCTAssertFalse(purchases.canExport, "an active sponsorship covers sending to the clinic only")
        service.refreshError = .sponsorshipEnded
        await manager.refresh()
        XCTAssertNotNil(manager.status.graceEndsAt, "the notice is shown")
        XCTAssertFalse(purchases.isUnlocked)
        XCTAssertFalse(purchases.canExport, "the notice unlocks nothing")
    }
}

// MARK: - Universal links

#if os(iOS)
@MainActor
final class ClinicJoinRouterTests: XCTestCase {
    private let code = "AbCdEfGhIjKlMnOpQrStUvWxYz012345_-"

    private func activity(_ url: String, type: String = NSUserActivityTypeBrowsingWeb) -> NSUserActivity {
        let activity = NSUserActivity(activityType: type)
        activity.webpageURL = URL(string: url)
        return activity
    }

    func testUniversalLinkWithTheCodeInTheFragmentOpensTheJoinPreview() {
        let router = ClinicJoinRouter(isAvailable: { true })
        XCTAssertTrue(router.handle(userActivity: activity("https://healthmd.app/c/#\(code)")))
        XCTAssertEqual(router.request?.code, code)
    }

    func testOtherActivitiesAndPathCodesAreIgnored() {
        let router = ClinicJoinRouter(isAvailable: { true })
        XCTAssertFalse(router.handle(userActivity: activity("https://healthmd.app/c/\(code)")))
        XCTAssertFalse(router.handle(userActivity: activity("https://healthmd.app/c/#\(code)", type: "com.example.other")))
        XCTAssertNil(router.request)
    }

    /// S12: with clinic access off (Release), a join link opens no flow but says why.
    func testClinicAccessOffShowsANoticeInsteadOfTheFlow() {
        let router = ClinicJoinRouter(isAvailable: { false })
        XCTAssertFalse(router.showsUnavailable)
        XCTAssertTrue(router.handle(userActivity: activity("https://healthmd.app/c/#\(code)")))
        XCTAssertNil(router.request)
        XCTAssertTrue(router.showsUnavailable)
    }

    func testTheAppDeclaresTheHealthmdAppLinksDomain() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("HealthMd/HealthMd.entitlements")
        let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
            as? [String: Any])
        XCTAssertEqual(plist["com.apple.developer.associated-domains"] as? [String], ["applinks:healthmd.app"])
    }
}
#endif

// MARK: - Managed clinic profile

#if os(iOS)
@MainActor
final class ClinicManagedProfileTests: XCTestCase {
    // STATIC RETENTION JUSTIFICATION: see ExportProfileCoordinatorTests.
    private static var retained: [AnyObject] = []

    private var defaults: UserDefaults!
    private var suite: String!

    override func setUp() {
        super.setUp()
        suite = "ClinicManagedProfileTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func coordinator() -> (ExportProfileCoordinator, AdvancedExportSettings) {
        let keychain = FakeKeychainStore()
        let settings = AdvancedExportSettings(userDefaults: defaults)
        let vault = VaultManager(defaults: SystemUserDefaults(defaults: defaults),
            bookmarkResolver: PathMappingBookmarkResolver(), identityProbe: FakeVaultFolderIdentityProbe())
        let coordinator = ExportProfileCoordinator(
            profileStore: ExportProfileStore(userDefaults: defaults),
            destinationStore: ProfileDestinationStore(userDefaults: defaults, keychain: keychain),
            scheduledEntryStore: ScheduledExportEntryStore(userDefaults: defaults),
            settings: settings, vaultManager: vault,
            apiExportSettings: APIExportSettings(userDefaults: defaults, keychain: keychain),
            initialTarget: .localIPhoneFolder)
        Self.retained += [coordinator, settings, vault]
        return (coordinator, settings)
    }

    private func policy(refresh: Bool = true) -> ClinicPolicy {
        ClinicPolicy(issuer: "i", audience: ClinicPolicyVerifier.audience, clinicID: "example-clinic",
            destinationID: "primary", policyVersion: 1, refreshRequests: refresh)
    }

    private static let chosen: Set<String> = ["sleep_total", "heart_rate_avg", "steps"]

    private func choice(_ types: Set<String> = ClinicManagedProfileTests.chosen, at: String = "07:30") -> ClinicDataChoice {
        ClinicDataChoice(types: types, sendAt: at, request: nil)
    }

    private func status(_ policy: ClinicPolicy?, choice: ClinicDataChoice? = nil, sharing: Bool = true,
                        active: Bool = true) -> ClinicSponsorshipStatus {
        ClinicSponsorshipStatus(configured: true, active: active, clinicName: "Example Clinic",
            endpoint: active ? "https://intake.clinic.example/healthmd" : nil, sharingAuthorized: sharing, policy: policy,
            choice: choice ?? (policy == nil ? nil : self.choice()))
    }

    func testCreatesOneManagedProfileForTheChoiceOnly() throws {
        let (coordinator, settings) = coordinator()
        let ownActive = coordinator.profileStore.activeProfileID
        let policy = policy()
        XCTAssertTrue(ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator,
                                                     settings: settings, defaults: defaults))
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        let profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
        XCTAssertEqual(profile.target, .apiEndpoint)
        XCTAssertEqual(profile.settings.exportFormats, [.json])
        XCTAssertEqual(profile.settings.metricSelection.enabledMetricIDs,
                       Self.chosen)
        XCTAssertEqual(coordinator.destinationStore.apiEndpoint(id: profile.apiEndpointID)?.endpointURLString,
                       "https://intake.clinic.example/healthmd")
        let entry = try XCTUnwrap(coordinator.scheduledEntryStore.entry(profileID: id))
        XCTAssertTrue(entry.isEnabled)
        XCTAssertEqual(entry.frequency, .daily)
        XCTAssertEqual([entry.preferredHour, entry.preferredMinute], [7, 30])
        XCTAssertEqual(coordinator.profileStore.activeProfileID, ownActive, "the patient's own automation stays active")

        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        XCTAssertEqual(coordinator.profileStore.profiles.filter { $0.target == .apiEndpoint }.count, 1)
    }

    func testTheProfileFollowsThePatientsChoice() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy()
        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        ClinicManagedProfile.reconcile(status: status(policy, choice: choice(["steps", "weight"], at: "09:15")),
                                       coordinator: coordinator, settings: settings, defaults: defaults)
        XCTAssertEqual(coordinator.profileStore.profile(id: id)?.settings.metricSelection.enabledMetricIDs, ["steps", "weight"])
        let entry = try XCTUnwrap(coordinator.scheduledEntryStore.entry(profileID: id))
        XCTAssertEqual([entry.preferredHour, entry.preferredMinute], [9, 15])
        // Everything off pauses it.
        ClinicManagedProfile.reconcile(status: status(policy, choice: choice([])), coordinator: coordinator,
                                       settings: settings, defaults: defaults)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, false)
    }

    /// A choice of lab results only keeps the daily schedule and stores no daily types, so the profile
    /// can never send the raw records or anything else.
    func testLabResultsOnlyKeepsTheScheduleAndSelectsNoDailyTypes() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy(), labs = choice([LabResults.metricID])
        for choice in [labs, choice(["steps", LabResults.metricID]), labs] {
            ClinicManagedProfile.reconcile(status: status(policy, choice: choice), coordinator: coordinator,
                                           settings: settings, defaults: defaults)
            let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
            let profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
            XCTAssertEqual(profile.settings.metricSelection.enabledMetricIDs, choice.dailyTypes)
            XCTAssertTrue(profile.settings.metricSelection.nativeDetailMetricIDs.isEmpty)
            XCTAssertEqual(profile.settings.detailPolicy, .summary)
            XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, true)
        }
    }

    func testSharingOffPausesAndTheEndRemovesTheProfile() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy()
        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        ClinicManagedProfile.reconcile(status: status(policy, sharing: false), coordinator: coordinator,
                                       settings: settings, defaults: defaults)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, false)
        ClinicManagedProfile.reconcile(status: status(nil), coordinator: coordinator, settings: settings, defaults: defaults)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, false, "no policy: paused")

        ClinicManagedProfile.reconcile(status: status(nil, active: false), coordinator: coordinator,
                                       settings: settings, defaults: defaults)
        XCTAssertNil(coordinator.profileStore.profile(id: id))
        XCTAssertNil(ClinicManagedProfile.profileID(defaults: defaults))
        XCTAssertFalse(coordinator.destinationStore.apiEndpoints.contains {
            $0.endpointURLString == "https://intake.clinic.example/healthmd"
        })
    }

    // MARK: - Review fixes (2026-12-27)

    private func stores() -> (ExportProfileStore, ScheduledExportEntryStore, ProfileDestinationStore) {
        let keychain = FakeKeychainStore()
        let result = (ExportProfileStore(userDefaults: defaults), ScheduledExportEntryStore(userDefaults: defaults),
                      ProfileDestinationStore(userDefaults: defaults, keychain: keychain))
        Self.retained += [result.0, result.1, result.2]
        return result
    }

    private func ended() -> ClinicSponsorshipStatus {
        ClinicSponsorshipStatus(configured: true, active: false, clinicName: nil, endpoint: nil)
    }

    /// S2: when access ends, the manager's hook pauses the managed profile and clears its clinic
    /// endpoint with plain stores (no coordinator, no view), even when it is the only profile.
    func testAccessEndingPausesAndClearsTheOnlyProfileWithoutAView() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy()
        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        // Make it the only profile: the patient's own default goes away.
        for other in coordinator.profileStore.profiles where other.id != id { _ = coordinator.deleteProfile(id: other.id) }
        XCTAssertEqual(coordinator.profileStore.profiles.map(\.id), [id])

        let (profiles, entries, destinations) = stores()
        XCTAssertTrue(ClinicManagedProfile.applyOutsideViews(ended(), defaults: defaults, profiles: profiles,
                                                             entries: entries, destinations: destinations))
        XCTAssertEqual(entries.entry(profileID: id)?.isEnabled, false)
        let fresh = ProfileDestinationStore(userDefaults: defaults, keychain: FakeKeychainStore())
        Self.retained.append(fresh)
        XCTAssertNil(fresh.apiEndpoint(id: profiles.profile(id: id)?.apiEndpointID), "clinic endpoint cleared")
        // The binding now resolves to nothing: never another URL.
        XCTAssertNil(ExportIntentRunner.resolveAPIDestination(for: try XCTUnwrap(profiles.profile(id: id)),
            destinationStore: fresh, legacyDestination: nil))
    }

    /// An expired grant with a live membership keeps the schedule: pausing it would cancel the
    /// background wake-up whose send renews the grant. (Sends without a grant are refused.)
    func testAnExpiredGrantKeepsTheScheduleAndItsEnabledPeriod() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy()
        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        let (profiles, entries, destinations) = stores()
        var expired = ClinicSponsorshipStatus(configured: true, active: false, clinicName: "Example Clinic")
        expired.hasMembership = true
        let before = try XCTUnwrap(entries.entry(profileID: id))
        XCTAssertTrue(before.isEnabled && before.catchUpMissedDays)
        ClinicManagedProfile.applyOutsideViews(expired, defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        XCTAssertNotNil(destinations.apiEndpoint(id: profiles.profile(id: id)?.apiEndpointID))
        // The foreground reconcile keeps it too and never removes a member's profile.
        ClinicManagedProfile.reconcile(status: expired, coordinator: coordinator, settings: settings, defaults: defaults)
        XCTAssertNotNil(coordinator.profileStore.profile(id: id))
        ClinicManagedProfile.applyOutsideViews(status(policy), defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        XCTAssertEqual(entries.entry(profileID: id), before, "same enabled period, so missed days stay due")

        // Sharing off still pauses, and turning it on again starts a new period.
        ClinicManagedProfile.applyOutsideViews(status(policy, sharing: false), defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        XCTAssertEqual(entries.entry(profileID: id)?.isEnabled, false)
        ClinicManagedProfile.applyOutsideViews(status(policy), defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        XCTAssertNotEqual(entries.entry(profileID: id)?.enabledAt, before.enabledAt)
    }

    /// S4: the managed profile never inherits the patient's advanced settings, and a clinic send
    /// is narrowed to the policy whatever the profile holds.
    func testClinicSendsCarryOnlyTheChoice() throws {
        let (coordinator, settings) = coordinator()
        settings.includeMetadata = true
        var snapshot = ExportSettingsSnapshot.from(settings)
        snapshot.includeMetadata = true
        snapshot.individualTracking.globalEnabled = true
        snapshot.generateRangeSummary = true
        snapshot.detailPolicy = .lossless
        snapshot.setMetricSelection(MetricSelectionSnapshot(enabledMetricIDs: ["steps", "weight", "sleep_total", "blood_glucose"],
            enabledCategoryIDs: ["activity", "bodyMeasurements", "sleep"], nativeDetailMetricIDs: ["steps"]))
        let policy = policy()
        let choice = choice()
        let restricted = try XCTUnwrap(choice.restrict(snapshot))
        XCTAssertEqual(restricted.metricSelection.enabledMetricIDs, ["steps", "sleep_total"])
        XCTAssertTrue(restricted.metricSelection.nativeDetailMetricIDs.isEmpty)
        XCTAssertFalse(restricted.includeMetadata)
        XCTAssertFalse(restricted.individualTracking.globalEnabled)
        XCTAssertFalse(restricted.generateRangeSummary)
        XCTAssertEqual(restricted.detailPolicy, .summary)
        XCTAssertEqual(restricted.exportFormats, [.json])
        XCTAssertEqual(restricted.externalProviderCaptureAuthority?.connections.isEmpty, true, "no connected-app records")
        // Nothing the patient chose: refused, not widened.
        snapshot.setMetricSelection(MetricSelectionSnapshot(enabledMetricIDs: ["weight"], enabledCategoryIDs: []))
        XCTAssertNil(choice.restrict(snapshot))

        ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator, settings: settings, defaults: defaults)
        let profile = try XCTUnwrap(coordinator.profileStore.profile(id: try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))))
        XCTAssertFalse(profile.settings.includeMetadata, "the managed profile does not inherit includeMetadata")
        XCTAssertTrue(profile.settings.metricSelection.enabledMetricIDs.isSubset(of: Self.chosen))
    }

    /// S4 at send time: the runner refuses or narrows a clinic send before any capture.
    func testTheRunnerRefusesARevisionTwoClinicSendWithoutAPolicy() async throws {
        let destination = APIExportDestinationSnapshot(endpointURL: URL(string: "https://intake.clinic.example/healthmd")!,
            authorizationHeaderValue: nil, displayName: "Clinic", redactedEndpointDescription: "intake.clinic.example")
        let settings = AdvancedExportSettings(userDefaults: defaults)
        Self.retained.append(settings)
        var uploads = 0
        let result = await APIEndpointExportRunner.export(dates: [Date()], healthKitManager: HealthKitManager.shared,
            settings: settings, destination: destination, clinicSendScope: { _ in .refused },
            upload: { _, _ in uploads += 1; return APIExportUploadResult(statusCode: 202, responseBodyPreview: nil) })
        XCTAssertEqual(result.successCount, 0)
        XCTAssertEqual(uploads, 0)
    }

    /// S3: a refresh request sends only the managed profile, never the first profile that
    /// happens to use the clinic endpoint; a v1 clinic keeps the first match.
    func testRefreshRequestsSendOnlyTheManagedProfile() throws {
        let (profiles, _, destinations) = stores()
        let endpoint = destinations.upsertAPIEndpoint(name: "Clinic", endpointURLString: "https://intake.clinic.example/healthmd",
                                                      bearerToken: nil)
        let own = profiles.add(name: "Mine", settings: ExportSettingsSnapshot.from(AdvancedExportSettings(userDefaults: defaults)),
                               target: .apiEndpoint)
        _ = profiles.setAPIEndpointBinding(profileID: own.id, endpointID: endpoint.id)
        let managed = profiles.add(name: "Example Clinic", settings: own.settings, target: .apiEndpoint)
        _ = profiles.setAPIEndpointBinding(profileID: managed.id, endpointID: endpoint.id)
        let withPolicy = status(policy())
        XCTAssertEqual(ClinicSyncDoorbellManager.clinicProfile(endpoint: endpoint.endpointURLString, status: withPolicy,
            profiles: profiles, destinations: destinations, managedProfileID: managed.id)?.id, managed.id)
        XCTAssertNil(ClinicSyncDoorbellManager.clinicProfile(endpoint: endpoint.endpointURLString, status: withPolicy,
            profiles: profiles, destinations: destinations, managedProfileID: nil), "no managed profile: nothing")
        var failedVerification = status(nil)
        failedVerification.revision2 = true
        XCTAssertNil(ClinicSyncDoorbellManager.clinicProfile(endpoint: endpoint.endpointURLString, status: failedVerification,
            profiles: profiles, destinations: destinations, managedProfileID: nil))
        XCTAssertEqual(ClinicSyncDoorbellManager.clinicProfile(endpoint: endpoint.endpointURLString, status: status(nil),
            profiles: profiles, destinations: destinations, managedProfileID: nil)?.id, own.id, "v1 clinic")
    }

    /// S6: refresh requests follow `policy.refreshRequests`.
    func testRefreshRequestsFollowThePolicy() {
        XCTAssertTrue(ClinicSyncDoorbellManager.allowsRequests(status(policy())))
        XCTAssertFalse(ClinicSyncDoorbellManager.allowsRequests(status(policy(refresh: false))))
        XCTAssertFalse(ClinicSyncDoorbellManager.allowsRequests(status(policy(), sharing: false)))
        var unverified = status(nil)
        unverified.revision2 = true
        XCTAssertFalse(ClinicSyncDoorbellManager.allowsRequests(unverified))
        XCTAssertTrue(ClinicSyncDoorbellManager.allowsRequests(status(nil)), "v1 clinic keeps the v1 doorbell")
    }

    /// S8: below the UI, the managed profile's schedule turns on only while the clinic allows it,
    /// and its settings never carry metrics outside the policy.
    func testStoreGuardsLockTheManagedProfile() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy()
        ClinicManagedProfile.reconcile(status: status(policy, sharing: false), coordinator: coordinator,
                                       settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        UserDefaults.standard.set(id.uuidString, forKey: ClinicManagedProfile.profileIDKey)
        ClinicManagedProfile.installStoreGuards()
        defer {
            ScheduledExportEntryStore.enableGuard = nil
            ExportProfileStore.settingsGuard = nil
            UserDefaults.standard.removeObject(forKey: ClinicManagedProfile.profileIDKey)
        }
        // The guard decides on the last status the manager applied: sharing off.
        let (profiles, entries, destinations) = stores()
        ClinicManagedProfile.applyOutsideViews(status(policy, sharing: false), defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        coordinator.scheduledEntryStore.update(profileID: id) { $0.isEnabled = true }
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, false, "a toggle can't turn it on")
        var entry = try XCTUnwrap(coordinator.scheduledEntryStore.entry(profileID: id))
        entry.isEnabled = true
        coordinator.scheduledEntryStore.upsert(entry)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, false)

        var widened = try XCTUnwrap(coordinator.profileStore.profile(id: id)).settings
        widened.setMetricSelection(MetricSelectionSnapshot(enabledMetricIDs: ["steps", "weight", "blood_glucose"],
                                                           enabledCategoryIDs: []))
        coordinator.profileStore.updateSettings(id: id, settings: widened)
        let stored = try XCTUnwrap(coordinator.profileStore.profile(id: id)).settings.metricSelection.enabledMetricIDs
        XCTAssertEqual(stored, ["steps"], "metrics the patient did not choose are never added")

        // Sharing back on: the schedule may run again.
        ClinicManagedProfile.applyOutsideViews(status(policy), defaults: defaults, profiles: profiles,
                                               entries: entries, destinations: destinations)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.isEnabled, true)
    }
}

@MainActor
final class ClinicFocusedModeTests: XCTestCase {
    func testOnlySomeoneNewFromAClinicLinkIsFocused() {
        let defaults = UserDefaults(suiteName: "ClinicFocusedModeTests.\(UUID().uuidString)")!
        let mode = ClinicFocusedMode(defaults: defaults)
        mode.joined(hasCompletedOnboarding: true, hasOwnAccess: false)
        XCTAssertFalse(mode.isOn, "someone who already used Health.md keeps the full app")
        mode.joined(hasCompletedOnboarding: false, hasOwnAccess: true)
        XCTAssertFalse(mode.isOn)
        mode.joined(hasCompletedOnboarding: false, hasOwnAccess: false)
        XCTAssertTrue(ClinicFocusedMode(defaults: defaults).isOn, "kept across launches")
        mode.leave()
        XCTAssertFalse(ClinicFocusedMode(defaults: defaults).isOn)
    }
}
#endif
