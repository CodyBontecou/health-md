#if os(iOS)
import XCTest
@testable import HealthMd

/// Cloud clinic report (myself.md `docs/cloud/clinic-connections.md`): exact body, when it is
/// sent, and how answers are handled. Synthetic clinic and account only; no health values.
@MainActor
final class ClinicCloudReportTests: XCTestCase {
    private let utc = TimeZone(identifier: "UTC")!
    private let joined = Date(timeIntervalSince1970: 1_796_169_600) // 2026-12-02T00:00:00Z
    private let sent = Date(timeIntervalSince1970: 1_798_096_725) // 2026-12-24T07:18:45Z

    private func policy(returnURL: String? = "https://app.clinic.example", refresh: Bool = true) -> ClinicPolicy {
        ClinicPolicy(issuer: "https://licensing.example", audience: "com.codybontecou.obsidianhealth",
                     clinicID: "clinic_example", destinationID: "dest_1", policyVersion: 1,
                     data: [.sleep, .heartRate, .heartRateVariability, .steps, .workouts], sendAt: "07:00",
                     patientMayChange: true, refreshRequests: refresh, locale: "en", returnURL: returnURL)
    }

    private func activeStatus(policy: ClinicPolicy? = nil, sharing: Bool = true, lastSent: Date? = nil) -> ClinicSponsorshipStatus {
        ClinicSponsorshipStatus(configured: true, active: true, clinicName: "Example Clinic",
                                endpoint: "https://intake.clinic.example/healthmd", sharingAuthorized: sharing,
                                policy: policy ?? self.policy(), lastSentAt: lastSent, joinedAt: joined)
    }

    private func input(returnURL: String? = "https://app.clinic.example") -> ClinicCloudReportInput {
        ClinicCloudReportInput(clinicID: "clinic_example", clinicName: "Example Clinic",
                               endpointHost: "intake.clinic.example", joinedAt: joined,
                               data: [.sleep, .heartRate, .heartRateVariability, .steps, .workouts],
                               sendHour: 7, sendMinute: 0, sharingOn: true, freshDataOnRequest: true,
                               lastSentAt: sent, returnURL: returnURL)
    }

    // MARK: Body

    func testBodyMatchesTheServerSchemaExactly() throws {
        let entry = try XCTUnwrap(ClinicCloudReport.entry(input(), timeZone: utc))
        let body = try XCTUnwrap(ClinicCloudReport.body([entry]))
        XCTAssertEqual(String(decoding: body, as: UTF8.self), """
        {"clinics":[{"clinic_id":"clinic_example","clinic_name":"Example Clinic","data":["sleep","heart_rate",\
        "heart_rate_variability","steps","workouts"],"endpoint_host":"intake.clinic.example",\
        "fresh_data_on_request":true,"grace_ends_on":null,"joined_on":"2026-12-02",\
        "last_sent_hour":"2026-12-24T07:00:00Z","return_url":"https://app.clinic.example/","send_at":"07:00",\
        "sharing":"on"}]}
        """)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["clinics"])
        let item = try XCTUnwrap((object["clinics"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(item.keys), ["clinic_id", "clinic_name", "endpoint_host", "joined_on", "data", "send_at",
                                        "sharing", "fresh_data_on_request", "last_sent_hour", "grace_ends_on", "return_url"])
    }

    func testNullsBeforeTheFirstSendAndWithoutAReturnLink() throws {
        var value = input(returnURL: nil)
        value.lastSentAt = nil
        let body = String(decoding: try XCTUnwrap(ClinicCloudReport.body([try XCTUnwrap(ClinicCloudReport.entry(value, timeZone: utc))])), as: UTF8.self)
        XCTAssertTrue(body.contains(#""last_sent_hour":null"#))
        XCTAssertTrue(body.contains(#""return_url":null"#))
        XCTAssertTrue(body.contains(#""grace_ends_on":null"#))
        XCTAssertEqual(String(decoding: try XCTUnwrap(ClinicCloudReport.body([])), as: UTF8.self), #"{"clinics":[]}"#)
    }

    func testReturnLinkIsWrittenAsURLHref() {
        XCTAssertEqual(ClinicCloudReport.returnHref("https://App.Clinic.Example"), "https://app.clinic.example/")
        XCTAssertEqual(ClinicCloudReport.returnHref("https://app.clinic.example:443/patients"), "https://app.clinic.example/patients")
        XCTAssertEqual(ClinicCloudReport.returnHref("https://app.clinic.example:8443/a/b/"), "https://app.clinic.example:8443/a/b/")
        for bad in ["http://app.clinic.example/", "https://user@app.clinic.example/", "https://app.clinic.example/?q=1",
                    "https://app.clinic.example/#x", "https://10.0.0.1/", "https://app.1/", "https://app.clinic.example/" + String(repeating: "a", count: 512)] {
            XCTAssertNil(ClinicCloudReport.returnHref(bad), bad)
        }
    }

    func testPausedAndGraceEntries() throws {
        var value = input()
        value.sharingOn = false
        let paused = try XCTUnwrap(ClinicCloudReport.entry(value, timeZone: utc))
        XCTAssertEqual(paused.sharing, "paused")
        let grace = ClinicCloudReport.graceEntry(try XCTUnwrap(ClinicCloudReport.entry(input(), timeZone: utc)),
                                                 graceEndsAt: Date(timeIntervalSince1970: 1_799_366_400), timeZone: utc)
        XCTAssertEqual(grace.sharing, "paused")
        XCTAssertEqual(grace.graceEndsOn, "2027-01-08")
        XCTAssertFalse(grace.freshDataOnRequest)
        XCTAssertEqual(grace.lastSentHour, "2026-12-24T07:00:00Z")
    }

    func testDatesUseThePhonesDayAndTheUTCHour() throws {
        let losAngeles = TimeZone(identifier: "America/Los_Angeles")!
        let entry = try XCTUnwrap(ClinicCloudReport.entry(input(), timeZone: losAngeles))
        XCTAssertEqual(entry.joinedOn, "2026-12-01", "joined_on is the phone's local date")
        XCTAssertEqual(entry.lastSentHour, "2026-12-24T07:00:00Z", "last_sent_hour is UTC, hour precision")
    }

    func testValuesOutsideTheRulesAreNotReported() {
        var value = input()
        value.clinicID = "clinic example"
        XCTAssertNil(ClinicCloudReport.entry(value))
        value = input(); value.data = []
        XCTAssertNil(ClinicCloudReport.entry(value))
        value = input(); value.endpointHost = "intake.clinic.example:8443"
        XCTAssertNil(ClinicCloudReport.entry(value))
        value = input(); value.clinicName = "  " + String(repeating: "x", count: 100)
        XCTAssertEqual(ClinicCloudReport.entry(value)?.clinicName.count, 80)
        value = input(); value.data = [.steps, .steps, .sleep]
        XCTAssertEqual(ClinicCloudReport.entry(value)?.data, ["steps", "sleep"])
    }

    // MARK: When it sends

    private final class Harness {
        var status: ClinicSponsorshipStatus
        var enabled = true
        var answers: [Result<MyselfMdAPIClient.ClinicReportAnswer, Error>] = []
        var sent: [(body: String, credential: String)] = []
        init(status: ClinicSponsorshipStatus) { self.status = status }
    }

    private var suite = ""
    private var defaults: UserDefaults!
    private var store: MyselfMdConnectionStore!
    private var storeKeychain: FakeKeychainStore!

    override func setUp() async throws {
        suite = "ClinicCloudReportTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        storeKeychain = FakeKeychainStore()
        store = MyselfMdConnectionStore(userDefaults: defaults, keychain: storeKeychain)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
    }

    private func reporter(_ harness: Harness, keychain: FakeKeychainStore = FakeKeychainStore()) -> ClinicCloudReporter {
        ClinicCloudReporter(
            store: store, defaults: defaults, keychain: keychain,
            send: { body, credential in
                harness.sent.append((String(decoding: body, as: UTF8.self), credential))
                let answer = harness.answers.isEmpty ? .success(.stored) : harness.answers.removeFirst()
                return try answer.get()
            },
            isEnabled: { harness.enabled }, clinicStatus: { harness.status }, freshDataOnRequest: { true },
            retryDelays: [.zero, .zero], sleep: { _ in })
    }

    @discardableResult
    private func connect(_ id: String, profileID: UUID = UUID()) throws -> UUID {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let status = try decoder.decode(MyselfMdConnectionStatus.self,
            from: Data(#"{"account":{"display_name":"Jordan","email":"j•••@example.com"}}"#.utf8))
        try store.save(.init(connectionID: id, uploadCredential: "mup_synthetic_\(id)_0123456789", status: status),
                       profileID: profileID, historyRange: .none)
        return profileID
    }

    func testAPhoneNotConnectedToTheCloudNeverReports() async {
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertTrue(harness.sent.isEmpty)
    }

    func testClinicAccessOffNeverReports() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        harness.enabled = false
        await reporter(harness).report()
        XCTAssertTrue(harness.sent.isEmpty)
    }

    func testReportsOnceAfterConnectingAndAgainOnlyWhenSomethingChanges() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 1)
        XCTAssertEqual(harness.sent.first?.credential, "mup_synthetic_con_1_0123456789")
        XCTAssertTrue(harness.sent[0].body.contains(#""last_sent_hour":null"#))
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 1, "an unchanged list is not sent again")

        harness.status = activeStatus(lastSent: sent) // after a send
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2)
        XCTAssertTrue(harness.sent[1].body.contains(#""last_sent_hour":"2026-12-24T07:00:00Z""#))

        harness.status = activeStatus(sharing: false, lastSent: sent) // sharing off
        await reporter.report()
        XCTAssertTrue(harness.sent[2].body.contains(#""sharing":"paused""#))
    }

    func testNoClinicAndNothingReportedBeforeSendsNothing() async throws {
        try connect("con_1")
        let harness = Harness(status: ClinicSponsorshipStatus(configured: true))
        await reporter(harness).report()
        XCTAssertTrue(harness.sent.isEmpty)
    }

    func testTheClinicEndingItReportsTheGraceThenClearsTheList() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus(lastSent: sent))
        let reporter = reporter(harness)
        await reporter.report()

        harness.status = ClinicSponsorshipStatus(configured: true, endedClinicName: "Example Clinic", endedAt: sent,
            graceClinicName: "Example Clinic", graceEndsAt: Date(timeIntervalSince1970: 1_799_366_400))
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2)
        XCTAssertTrue(harness.sent[1].body.contains(#""sharing":"paused""#))
        XCTAssertTrue(harness.sent[1].body.contains(#""clinic_id":"clinic_example""#))
        XCTAssertFalse(harness.sent[1].body.contains(#""grace_ends_on":null"#))

        harness.status = ClinicSponsorshipStatus(configured: true) // grace over
        await reporter.report()
        XCTAssertEqual(harness.sent.last?.body, #"{"clinics":[]}"#)
    }

    func testARefusedBodyIsNotSentAgain() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        harness.answers = [.success(.refused(status: 400, message: "data: unknown type"))]
        let reporter = reporter(harness)
        await reporter.report()
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 1, "400: don't resend that body")
        harness.status = activeStatus(lastSent: sent)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2, "a different body is sent")
    }

    func testSignedOutStopsUntilThePersonConnectsAgain() async throws {
        let profileID = try connect("con_1")
        let harness = Harness(status: activeStatus())
        harness.answers = [.success(.signedOut)]
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertFalse(store.isReady(profileID: profileID))
        harness.status = activeStatus(lastSent: sent)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 1, "401: no more reports")

        try connect("con_1", profileID: profileID) // connects again
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2)
    }

    func testWrongAppStopsForThatConnection() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        harness.answers = [.success(.wrongApp)]
        let reporter = reporter(harness)
        await reporter.report()
        harness.status = activeStatus(lastSent: sent)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 1)
    }

    func testANetworkFailureIsRetriedWithTheSameBody() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        harness.answers = [.failure(MyselfMdAPIError.network("offline")), .failure(MyselfMdAPIError.invalidResponse(503)), .success(.stored)]
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 3)
        XCTAssertEqual(Set(harness.sent.map(\.body)).count, 1)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 3, "stored after the retry")
    }

    func testOnlyTheOldestConnectionCarriesTheList() async throws {
        let first = try connect("con_a")
        try connect("con_b")
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertEqual(harness.sent.map(\.credential), ["mup_synthetic_con_a_0123456789"])

        // The carrier disconnects: the next one reports the list.
        store.remove(profileID: first)
        await reporter.report()
        XCTAssertEqual(harness.sent.last?.credential, "mup_synthetic_con_b_0123456789")
        XCTAssertTrue(harness.sent.last?.body.contains("clinic_example") == true)
    }

    // MARK: Review fixes (S13)

    /// A connection that is only not ready (credential unreadable before first unlock) keeps what
    /// it stored; only a removed connection is forgotten.
    func testANotReadyConnectionKeepsItsStoredState() async throws {
        let first = try connect("con_a")
        try connect("con_b")
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        XCTAssertEqual(harness.sent.map(\.credential), ["mup_synthetic_con_a_0123456789"])

        let key = "credential.\(first.uuidString.lowercased())"
        let credential = try XCTUnwrap(storeKeychain.stringStorage[key])
        storeKeychain.stringStorage[key] = nil // not ready for a while
        await reporter.report()
        XCTAssertEqual(harness.sent.last?.credential, "mup_synthetic_con_b_0123456789", "the next one carries it")

        storeKeychain.stringStorage[key] = credential // ready again
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 3)
        XCTAssertEqual(harness.sent.last?.credential, "mup_synthetic_con_b_0123456789")
        XCTAssertEqual(harness.sent.last?.body, #"{"clinics":[]}"#, "con_b is cleared; con_a still has it stored")
    }

    /// After leaving, the empty list goes out once even where this phone has no record of a
    /// report (the state was lost), and not again after that.
    func testLeavingAlwaysSendsTheEmptyListOnce() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        defaults.removeObject(forKey: ClinicCloudReporter.stateKey) // e.g. lost with a restore
        harness.status = ClinicSponsorshipStatus(configured: true) // left
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2)
        XCTAssertEqual(harness.sent.last?.body, #"{"clinics":[]}"#)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2, "once")
    }

    /// A failed clear is tried again at the next trigger.
    func testAFailedClearAfterLeavingIsRetried() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        let reporter = reporter(harness)
        await reporter.report()
        defaults.removeObject(forKey: ClinicCloudReporter.stateKey)
        harness.status = ClinicSponsorshipStatus(configured: true)
        harness.answers = Array(repeating: .failure(MyselfMdAPIError.network("offline")), count: 3)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 4)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 5)
        XCTAssertEqual(harness.sent.last?.body, #"{"clinics":[]}"#)
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 5)
    }

    /// Still a member but the grant lapsed: the clinic stays listed, paused, not removed.
    func testAnExpiredGrantWithAMembershipReportsPaused() async throws {
        try connect("con_1")
        let keychain = FakeKeychainStore()
        let harness = Harness(status: activeStatus(lastSent: sent))
        let reporter = reporter(harness, keychain: keychain)
        await reporter.report()
        var lapsed = ClinicSponsorshipStatus(configured: true, active: false, clinicName: "Example Clinic")
        lapsed.hasMembership = true
        harness.status = lapsed
        await reporter.report()
        XCTAssertEqual(harness.sent.count, 2)
        let body = try XCTUnwrap(harness.sent.last?.body)
        XCTAssertTrue(body.contains(#""clinic_id":"clinic_example""#))
        XCTAssertTrue(body.contains(#""sharing":"paused""#))
        XCTAssertTrue(body.contains(#""fresh_data_on_request":false"#))
        XCTAssertTrue(body.contains(#""grace_ends_on":null"#))

        harness.status = activeStatus(lastSent: sent) // renewed
        await reporter.report()
        XCTAssertTrue(harness.sent.last?.body.contains(#""sharing":"on""#) == true)
    }

    /// A change during a running report never cancels it: it finishes (retries included) and
    /// the change is reported after.
    func testANewChangeDoesNotCancelARunningReport() async throws {
        try connect("con_1")
        let harness = Harness(status: activeStatus())
        let gate = AsyncGate()
        let reporter = ClinicCloudReporter(
            store: store, defaults: defaults, keychain: FakeKeychainStore(),
            send: { body, credential in
                harness.sent.append((String(decoding: body, as: UTF8.self), credential))
                if harness.sent.count == 1 { await gate.wait() }
                return .stored
            },
            isEnabled: { harness.enabled }, clinicStatus: { harness.status }, freshDataOnRequest: { true },
            retryDelays: [.zero], sleep: { _ in })
        reporter.setNeedsReport()
        for _ in 0..<200 where harness.sent.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(harness.sent.count, 1, "the first report is running")
        harness.status = activeStatus(lastSent: sent)
        reporter.setNeedsReport() // used to cancel the running report
        await gate.open()
        for _ in 0..<200 where harness.sent.count < 2 { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(harness.sent.count, 2)
        XCTAssertTrue(harness.sent[1].body.contains("2026-12-24T07:00:00Z"))
    }

    // MARK: Client over a local stub

    func testClientSendsAPutWithTheUploadCredentialAndMapsAnswers() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MyselfMdAPITests.Stub.self]
        let client = MyselfMdAPIClient(baseURL: URL(string: "https://myself.test")!, session: URLSession(configuration: configuration))
        MyselfMdAPITests.Stub.requests = []
        let body = try XCTUnwrap(ClinicCloudReport.body([try XCTUnwrap(ClinicCloudReport.entry(input(), timeZone: utc))]))
        let cases: [(Int, String, MyselfMdAPIClient.ClinicReportAnswer)] = [
            (200, #"{"connection_id":"c","clinics":1,"reported_at":"2026-12-26T09:30:00.000Z"}"#, .stored),
            (400, #"{"error":"invalid_request","message":"bad"}"#, .refused(status: 400, message: "bad")),
            (413, #"{"error":"too_large","message":"big"}"#, .refused(status: 413, message: "big")),
            (401, #"{"schema":"myselfmd.transport_error","error":"unauthorized","reason":"signed_out"}"#, .signedOut),
            (403, #"{"error":"wrong_app","message":"no"}"#, .wrongApp),
        ]
        for (status, answer, expected) in cases {
            MyselfMdAPITests.Stub.responder = { _, _ in (status, Data(answer.utf8)) }
            let result = try await client.reportClinics(body: body, credential: "mup_synthetic_0123456789")
            XCTAssertEqual(result, expected, "\(status)")
        }
        MyselfMdAPITests.Stub.responder = { _, _ in (500, Data()) }
        do {
            _ = try await client.reportClinics(body: body, credential: "mup_synthetic_0123456789")
            XCTFail("500 is retried later")
        } catch {}
        let (request, sentBody) = try XCTUnwrap(MyselfMdAPITests.Stub.requests.first)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.url?.absoluteString, "https://myself.test/v1/connection/clinics")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer mup_synthetic_0123456789")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(sentBody, body)
    }
}
#endif

private actor AsyncGate {
    private var opened = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        if opened { return }
        await withCheckedContinuation { waiters.append($0) }
    }
    func open() {
        opened = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}
