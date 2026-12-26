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
            let data: [String]
            let sendAt: String
            let patientMayChange, refreshRequests: Bool
            let locale: String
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
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 27)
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
                data: actual.data.map(\.rawValue), sendAt: actual.sendAt, patientMayChange: actual.patientMayChange,
                refreshRequests: actual.refreshRequests, locale: actual.locale, returnURL: actual.returnURL),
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

    func testDataTypesMapToRegisteredAppleMetrics() {
        let registered = Set(HealthMetrics.all.map(\.id))
        for type in ClinicPolicyDataType.allCases {
            XCTAssertFalse(type.appleMetricIDs.isEmpty, type.rawValue)
            XCTAssertTrue(type.appleMetricIDs.isSubset(of: registered), type.rawValue)
            #if os(iOS)
            XCTAssertNotNil(HealthMetricCategory(rawValue: type.appleCategoryID), type.rawValue)
            #endif
        }
        // HRV keeps its platform identity: Apple sends SDNN only.
        XCTAssertEqual(ClinicPolicyDataType.heartRateVariability.appleMetricIDs, ["hrv"])
        XCTAssertEqual(ClinicPolicyDataType(rawValue: "body_mass")?.appleMetricIDs, ["weight"])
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
        var patientMayChange = true
        var sendsPolicy = true
        var previewHost: String? = "intake.clinic.example"
        private(set) var redeemCount = 0

        func preview(code: String) async throws -> ClinicInvitationPreview {
            if let previewError { throw previewError }
            return ClinicInvitationPreview(clinicName: "Example Clinic", endpointHost: previewHost,
                                           expiresAtMilliseconds: 2_000_000,
                                           policy: sendsPolicy ? policy() : nil)
        }

        func redeem(code: String, installationID: String, enrollmentSecret: String) async throws -> ClinicLicensingReply {
            redeemCount += 1
            if !redeemErrors.isEmpty { throw redeemErrors.removeFirst() }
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
                "endpoint": "https://intake.clinic.example/healthmd",
                "issuedAtMilliseconds": 1_000_000, "expiresAtMilliseconds": 1_000_000 + 6 * 86_400_000,
            ]), clinicName: "Example Clinic", sponsorshipID: "s1", refreshToken: nil,
                policy: sendsPolicy ? policy() : nil)
        }

        func policy() -> String {
            sign("p1", ["issuer": "https://licensing.test.invalid", "audience": "healthmd-clinic-policy",
                        "clinicID": policyClinicID, "destinationID": "primary", "policyVersion": policyVersion,
                        "data": ["sleep", "steps"], "sendAt": "07:00", "patientMayChange": patientMayChange,
                        "refreshRequests": true, "locale": "en"])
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

    private func make(_ service: Service, keychain: Memory = Memory()) throws -> ClinicSponsorshipManager {
        let configuration = try ClinicLicensingConfiguration(baseURL: URL(string: "https://licensing.test.invalid/")!,
            issuer: "https://licensing.test.invalid", audience: "healthmd-clinic-access",
            trustedKeys: ["k1": service.key.publicKey.derRepresentation])
        let manager = ClinicSponsorshipManager(configuration: configuration, keychain: keychain, client: service,
            clock: { [unowned self] in self.now },
            postNotification: { [unowned self] title, _, _ in self.notifications.append(title) })
        Self.retained.append(manager)
        return manager
    }

    func testPreviewCreatesNothingAndMapsDenials() async throws {
        let service = Service()
        let manager = try make(service)
        guard case .ready(let preview) = await manager.preview(code: code) else { return XCTFail("expected a preview") }
        XCTAssertEqual(preview.clinicName, "Example Clinic")
        XCTAssertEqual(preview.policy?.data, [.sleep, .steps])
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
        do { let result = await manager.join(code: code); XCTAssertEqual(result, .joined) }
        XCTAssertTrue(manager.status.active)
        XCTAssertTrue(manager.status.sharingAuthorized)
        XCTAssertEqual(manager.status.policy?.sendAt, "07:00")
        XCTAssertEqual(manager.status.endpointHost, "intake.clinic.example")
    }

    func testAPolicyForAnotherGrantIsNeverApplied() async throws {
        let service = Service()
        service.policyClinicID = "another-clinic"
        let manager = try make(service)
        do { let result = await manager.join(code: code); XCTAssertEqual(result, .joinedWithoutPolicy) }
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.policy)
        XCTAssertFalse(manager.status.sharingAuthorized, "no policy: daily sending stays paused")
    }

    func testOfflineRedeemKeepsTheInvitationAndRetryFinishes() async throws {
        let service = Service()
        service.redeemErrors = [.unavailable]
        let manager = try make(service)
        do { let result = await manager.join(code: code); XCTAssertEqual(result, .pending) }
        XCTAssertTrue(manager.status.enrollmentPending)
        do { let result = await manager.retryPendingEnrollment(); XCTAssertEqual(result, .joined) }
        XCTAssertFalse(manager.status.enrollmentPending)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    func testSharingOffThenOnNeedsANewChoice() async throws {
        let manager = try make(Service())
        _ = await manager.join(code: code)
        try manager.setSharingAuthorized(false)
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertNotNil(manager.status.policy, "sharing off keeps the clinic's policy")
        try manager.setSharingAuthorized(true)
        XCTAssertTrue(manager.status.sharingAuthorized)
    }

    func testAPolicyChangeAsksForConsentAgain() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
        service.policyVersion = 2
        await manager.refresh()
        XCTAssertEqual(manager.status.policy?.policyVersion, 2)
        XCTAssertFalse(manager.status.sharingAuthorized, "consent binds the policy version")
    }

    func testRefreshDeniedEndsSponsorshipAndKeepsOnlyTheReason() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
        await manager.recordClinicDelivery(endpoint: "https://intake.clinic.example/healthmd", succeeded: true, notify: true)
        XCTAssertNotNil(manager.status.lastSentAt)
        XCTAssertEqual(notifications, ["Sent to Example Clinic"])

        service.refreshError = .inactive
        await manager.refresh()
        XCTAssertFalse(manager.status.active)
        XCTAssertNil(manager.status.policy)
        XCTAssertFalse(manager.status.sharingAuthorized)
        XCTAssertEqual(manager.status.endedClinicName, "Example Clinic")
        XCTAssertEqual(notifications.last, "Example Clinic ended your access")
        manager.dismissEnded()
        XCTAssertNil(manager.status.endedClinicName)
    }

    func testSponsorshipInactiveKeepsClinicPaidAccessForFourteenDays() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
        service.refreshError = .sponsorshipEnded
        let learned = now
        await manager.refresh()
        XCTAssertFalse(manager.status.active, "sending stops at once")
        XCTAssertNil(manager.status.policy)
        let end = try XCTUnwrap(manager.status.graceEndsAt)
        XCTAssertEqual(Int64(end.timeIntervalSince1970 * 1_000), learned + 14 * 86_400_000)
        XCTAssertTrue(manager.status.hasClinicPaidAccess)
        XCTAssertEqual(manager.status.graceClinicName, "Example Clinic")
        XCTAssertEqual(notifications.last, "Example Clinic ended your access")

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
        XCTAssertFalse(manager.status.hasClinicPaidAccess)
        // After 14 days: free plan.
        now = learned + 14 * 86_400_000
        manager.dismissEnded()
        XCTAssertNil(manager.status.graceEndsAt)
    }

    func testAClockSetBackAfterTheGraceDoesNotReopenIt() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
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
        _ = await manager.join(code: code)
        service.refreshError = .inactive
        await manager.refresh()
        XCTAssertNil(manager.status.graceEndsAt)

        let other = try make(Service())
        _ = await other.join(code: code)
        try await other.disconnect()
        XCTAssertNil(other.status.graceEndsAt)
        XCTAssertFalse(other.status.hasClinicPaidAccess)
    }

    func testJoinDateIsSetOnJoiningAndKeptByRefreshes() async throws {
        let service = Service()
        let manager = try make(service)
        let joinedAt = now
        _ = await manager.join(code: code)
        XCTAssertEqual(manager.status.joinedAt, Date(timeIntervalSince1970: Double(joinedAt) / 1_000))
        now = joinedAt + 3_600_000
        await manager.refresh()
        XCTAssertTrue(manager.status.active)
        XCTAssertEqual(manager.status.joinedAt, Date(timeIntervalSince1970: Double(joinedAt) / 1_000))
    }

    func testRejoiningClearsTheGrace() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
        service.refreshError = .sponsorshipEnded
        await manager.refresh()
        XCTAssertNotNil(manager.status.graceEndsAt)
        service.refreshError = nil
        _ = await manager.join(code: "uitest-ok-locked-00000000000000000000")
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.graceEndsAt)
        XCTAssertNil(manager.status.endedClinicName)
    }

    func testANetworkOutageDuringRefreshKeepsAccess() async throws {
        let service = Service()
        let manager = try make(service)
        _ = await manager.join(code: code)
        service.refreshError = .unavailable
        await manager.refresh()
        XCTAssertTrue(manager.status.active)
        XCTAssertNil(manager.status.endedClinicName)
    }

    func testPatientDisconnectLeavesNoEndedNotice() async throws {
        let manager = try make(Service())
        _ = await manager.join(code: code)
        try await manager.disconnect()
        XCTAssertFalse(manager.status.active)
        XCTAssertNil(manager.status.endedClinicName)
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

    func testClinicAccessOffSwallowsTheLinkWithoutOpening() {
        let router = ClinicJoinRouter(isAvailable: { false })
        XCTAssertTrue(router.handle(userActivity: activity("https://healthmd.app/c/#\(code)")))
        XCTAssertNil(router.request)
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

    private func policy(mayChange: Bool, version: Int = 1) -> ClinicPolicy {
        ClinicPolicy(issuer: "i", audience: ClinicPolicyVerifier.audience, clinicID: "example-clinic",
            destinationID: "primary", policyVersion: version, data: [.sleep, .heartRate, .steps], sendAt: "07:30",
            patientMayChange: mayChange, refreshRequests: true, locale: "en")
    }

    private func status(_ policy: ClinicPolicy?, sharing: Bool = true, active: Bool = true) -> ClinicSponsorshipStatus {
        ClinicSponsorshipStatus(configured: true, active: active, clinicName: "Example Clinic",
            endpoint: active ? "https://intake.clinic.example/healthmd" : nil, sharingAuthorized: sharing, policy: policy)
    }

    func testCreatesOneManagedProfileForThePolicyOnly() throws {
        let (coordinator, settings) = coordinator()
        let ownActive = coordinator.profileStore.activeProfileID
        let policy = policy(mayChange: false)
        XCTAssertTrue(ClinicManagedProfile.reconcile(status: status(policy), coordinator: coordinator,
                                                     settings: settings, defaults: defaults))
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        let profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
        XCTAssertEqual(profile.target, .apiEndpoint)
        XCTAssertEqual(profile.settings.exportFormats, [.json])
        XCTAssertEqual(profile.settings.metricSelection.enabledMetricIDs,
                       ClinicPolicyDataType.appleMetricIDs(for: policy.data))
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

    func testLockedPolicyUndoesPatientChangesAndEditableKeepsTurnedOffTypes() throws {
        let (coordinator, settings) = coordinator()
        let editable = policy(mayChange: true)
        ClinicManagedProfile.reconcile(status: status(editable), coordinator: coordinator, settings: settings, defaults: defaults)
        ClinicManagedProfile.setTypes([.steps], policy: editable, coordinator: coordinator, defaults: defaults)
        ClinicManagedProfile.setTime(hour: 9, minute: 15, policy: editable, coordinator: coordinator, defaults: defaults)
        ClinicManagedProfile.reconcile(status: status(editable), coordinator: coordinator, settings: settings, defaults: defaults)
        let id = try XCTUnwrap(ClinicManagedProfile.profileID(defaults: defaults))
        var profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
        XCTAssertEqual(ClinicManagedProfile.enabledTypes(of: profile, policy: editable), [.steps])
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.preferredHour, 9)

        // Types outside the policy can never be added.
        ClinicManagedProfile.setTypes([.steps, .bodyMass], policy: editable, coordinator: coordinator, defaults: defaults)
        profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
        XCTAssertTrue(profile.settings.metricSelection.enabledMetricIDs.isDisjoint(with: ["weight"]))

        let locked = policy(mayChange: false, version: 2)
        ClinicManagedProfile.reconcile(status: status(locked), coordinator: coordinator, settings: settings, defaults: defaults)
        profile = try XCTUnwrap(coordinator.profileStore.profile(id: id))
        XCTAssertEqual(ClinicManagedProfile.enabledTypes(of: profile, policy: locked), locked.data)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.preferredHour, 7)
        ClinicManagedProfile.setTime(hour: 10, minute: 0, policy: locked, coordinator: coordinator, defaults: defaults)
        XCTAssertEqual(coordinator.scheduledEntryStore.entry(profileID: id)?.preferredHour, 7, "locked: time is fixed")
    }

    func testSharingOffPausesAndTheEndRemovesTheProfile() throws {
        let (coordinator, settings) = coordinator()
        let policy = policy(mayChange: true)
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
}
#endif
