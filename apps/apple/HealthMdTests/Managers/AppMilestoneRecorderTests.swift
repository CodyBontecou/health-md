import XCTest
@testable import HealthMd

/// Anonymous onboarding milestones (docs/analytics/app-milestones.md).
@MainActor
final class AppMilestoneRecorderTests: XCTestCase {
    private final class SentBodies {
        var bodies: [Data] = []
        var statuses: [Int?] = []
        func next() -> Int? { statuses.isEmpty ? 204 : statuses.removeFirst() }
    }

    private func makeRecorder(
        delivery: AppMilestoneRecorder.Delivery = .production,
        version: String? = "4.1.2",
        state: AppMilestoneState = AppMilestoneState(),
        region: AppMilestoneRegionRule? = .optOut,
        lookup: AppMilestoneRegionLookup? = nil,
        sent: SentBodies = SentBodies()
    ) -> (AppMilestoneRecorder, InMemoryAppMilestoneStateStore) {
        let store = InMemoryAppMilestoneStateStore(state)
        let recorder = AppMilestoneRecorder(
            delivery: delivery,
            version: version,
            store: store,
            sender: { body in
                sent.bodies.append(body)
                return sent.next()
            },
            regionLookup: lookup,
            regionOverride: lookup == nil ? region : nil
        )
        return (recorder, store)
    }

    // MARK: Consent

    func testConsentBasisForEveryRegionAndChoice() {
        let rules: [AppMilestoneRegionRule?] = [.optOut, .optIn, nil]
        for rule in rules {
            XCTAssertEqual(AppMilestoneConsent.basis(rule: rule, choice: .allowed), "explicit")
            XCTAssertNil(AppMilestoneConsent.basis(rule: rule, choice: .declined))
        }
        XCTAssertEqual(AppMilestoneConsent.basis(rule: .optOut, choice: .undecided), "default")
        XCTAssertNil(AppMilestoneConsent.basis(rule: .optIn, choice: .undecided))
        // An unknown region (failed lookup) is opt-in.
        XCTAssertNil(AppMilestoneConsent.basis(rule: nil, choice: .undecided))
    }

    func testWelcomePresentation() {
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: .optOut, regionResolved: true, choice: .undecided), .notice)
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: .optIn, regionResolved: true, choice: .undecided), .prompt)
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: nil, regionResolved: true, choice: .undecided), .prompt)
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: nil, regionResolved: false, choice: .undecided), .none)
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: .optIn, regionResolved: true, choice: .allowed), .none)
        XCTAssertEqual(AppMilestoneConsent.welcome(rule: .optOut, regionResolved: true, choice: .declined), .none)
    }

    func testRegionResponseParsing() {
        XCTAssertEqual(AppMilestoneRegionRule.parse(Data(#"{"rule":"opt-in"}"#.utf8)), .optIn)
        XCTAssertEqual(AppMilestoneRegionRule.parse(Data(#"{"rule":"opt-out"}"#.utf8)), .optOut)
        XCTAssertNil(AppMilestoneRegionRule.parse(Data(#"{"rule":"maybe"}"#.utf8)))
        XCTAssertNil(AppMilestoneRegionRule.parse(Data("not json".utf8)))
    }

    func testOptInRegionRecordsNothingUntilAllow() async {
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(region: .optIn, sent: sent)
        XCTAssertFalse(recorder.isSharing)
        XCTAssertEqual(recorder.welcomePresentation, .prompt)
        recorder.record(.onboardingStep, "welcome")
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
        XCTAssertTrue(recorder.recordedKeys.isEmpty)

        recorder.allow()
        XCTAssertEqual(recorder.consentBasis, "explicit")
        XCTAssertEqual(recorder.welcomePresentation, .none)
        recorder.record(.onboardingStep, "packs")
        XCTAssertEqual(recorder.pendingEvents, [AppMilestoneEvent(.onboardingStep, "packs")])
        await recorder.flush()
        XCTAssertEqual(sent.bodies.count, 1)
    }

    func testDeclineClearsQueueAndStopsRecording() {
        let (recorder, store) = makeRecorder(region: .optOut)
        recorder.record(.onboardingStep, "welcome")
        XCTAssertEqual(recorder.pendingEvents.count, 1)
        recorder.decline()
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
        XCTAssertEqual(store.state.choice, .declined)
        XCTAssertTrue(store.state.queue.isEmpty)
        recorder.record(.onboardingStep, "packs")
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
        // Turning it back on in Settings is an explicit choice.
        recorder.setSharing(true)
        XCTAssertEqual(recorder.consentBasis, "explicit")
    }

    func testMilestonesReachedDuringRegionLookupFollowTheAnswer() async {
        let (optOut, _) = makeRecorder(lookup: { .optOut })
        optOut.record(.onboardingStep, "welcome")
        XCTAssertTrue(optOut.pendingEvents.isEmpty)
        await optOut.resolveRegionIfNeeded()
        XCTAssertEqual(optOut.pendingEvents, [AppMilestoneEvent(.onboardingStep, "welcome")])

        let (failed, store) = makeRecorder(lookup: { nil })
        failed.record(.onboardingStep, "welcome")
        await failed.resolveRegionIfNeeded()
        XCTAssertTrue(failed.pendingEvents.isEmpty)
        XCTAssertEqual(failed.welcomePresentation, .prompt)
        // A failed lookup is not cached.
        XCTAssertNil(store.state.regionRule)
    }

    func testSuccessfulRegionLookupIsCached() async {
        let (recorder, store) = makeRecorder(lookup: { .optIn })
        await recorder.resolveRegionIfNeeded()
        XCTAssertEqual(store.state.regionRule, .optIn)
        let reloaded = AppMilestoneRecorder(delivery: .production, version: "4.1", store: store, regionLookup: { XCTFail("asked again"); return nil })
        await reloaded.resolveRegionIfNeeded()
        XCTAssertEqual(reloaded.regionRule, .optIn)
    }

    // MARK: Once per install and queue

    func testEachPairIsRecordedOncePerInstall() async {
        let sent = SentBodies()
        let (recorder, store) = makeRecorder(sent: sent)
        recorder.record(.dailyOffer, "trial")
        recorder.record(.dailyOffer, "trial")
        recorder.record(.dailyOffer, "loading")
        XCTAssertEqual(recorder.pendingEvents.count, 2)
        await recorder.flush()
        XCTAssertTrue(recorder.pendingEvents.isEmpty)

        recorder.record(.dailyOffer, "trial")
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
        // A new launch reads the same install state.
        let relaunched = AppMilestoneRecorder(delivery: .production, version: "4.1.2", store: store, regionOverride: .optOut)
        relaunched.record(.dailyOffer, "trial")
        XCTAssertTrue(relaunched.pendingEvents.isEmpty)
        XCTAssertEqual(store.state.recorded, ["daily_offer|trial", "daily_offer|loading"])
    }

    func testQueueIsCappedAtFifty() {
        var state = AppMilestoneState()
        state.queue = (0..<AppMilestoneRecorder.queueLimit).map { AppMilestoneEvent(name: "synthetic", label: "\($0)") }
        let (recorder, _) = makeRecorder(state: state)
        recorder.record(.firstExport)
        XCTAssertEqual(recorder.pendingEvents.count, 50)
        // Not marked as recorded, so it can still be counted once the queue drains.
        XCTAssertFalse(recorder.recordedKeys.contains("first_export|"))
    }

    func testUnknownPairsAreNotAllowed() {
        XCTAssertTrue(AppMilestoneEvent(.firstExport).isAllowed)
        XCTAssertTrue(AppMilestoneEvent(.healthAccess, "granted").isAllowed)
        XCTAssertFalse(AppMilestoneEvent(.firstExport, "x").isAllowed)
        XCTAssertFalse(AppMilestoneEvent(.paywallView, "onboarding").isAllowed)
        XCTAssertFalse(AppMilestoneEvent(name: "install", label: "").isAllowed)
    }

    // MARK: Delivery

    func testPayloadHasExactlyTheContractKeys() async throws {
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(version: "4.1", sent: sent)
        recorder.record(.onboardingStep, "daily")
        recorder.record(.firstExport)
        await recorder.flush()

        let body = try XCTUnwrap(sent.bodies.first)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["consent", "platform", "version", "events"])
        XCTAssertEqual(json["consent"] as? String, "default")
        XCTAssertEqual(json["platform"] as? String, "ios")
        XCTAssertEqual(json["version"] as? String, "4.1")
        let events = try XCTUnwrap(json["events"] as? [[String: Any]])
        XCTAssertEqual(events.count, 2)
        for event in events { XCTAssertEqual(Set(event.keys), ["name", "label"]) }
        XCTAssertEqual(events[0]["name"] as? String, "onboarding_step")
        XCTAssertEqual(events[0]["label"] as? String, "daily")
        XCTAssertEqual(events[1]["name"] as? String, "first_export")
        XCTAssertEqual(events[1]["label"] as? String, "")
    }

    func testResponseHandling() async {
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(sent: sent)
        recorder.record(.onboardingStep, "welcome")

        sent.statuses = [500]
        await recorder.flush()
        XCTAssertEqual(recorder.pendingEvents.count, 1, "server error keeps the queue")

        sent.statuses = [nil]
        await recorder.flush()
        XCTAssertEqual(recorder.pendingEvents.count, 1, "no response keeps the queue")

        sent.statuses = [400]
        await recorder.flush()
        XCTAssertTrue(recorder.pendingEvents.isEmpty, "400 drops the batch")

        recorder.record(.onboardingStep, "packs")
        sent.statuses = [204]
        await recorder.flush()
        XCTAssertTrue(recorder.pendingEvents.isEmpty, "204 clears the batch")
        XCTAssertEqual(sent.bodies.count, 4)
    }

    func testBatchesHoldAtMostTwentyEvents() async throws {
        var state = AppMilestoneState()
        state.queue = (0..<25).map { AppMilestoneEvent(name: "synthetic", label: "\($0)") }
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(state: state, sent: sent)
        await recorder.flush()
        XCTAssertEqual(sent.bodies.count, 2)
        let first = try JSONDecoder().decode(AppMilestonePayload.self, from: sent.bodies[0])
        let second = try JSONDecoder().decode(AppMilestonePayload.self, from: sent.bodies[1])
        XCTAssertEqual(first.events.count, 20)
        XCTAssertEqual(second.events.count, 5)
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
    }

    func testSuffixedVersionIsNeverSent() async {
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(version: "4.1.2-e2e", sent: sent)
        recorder.record(.onboardingStep, "welcome")
        await recorder.flush()
        XCTAssertTrue(sent.bodies.isEmpty)
    }

    func testLogOnlyDeliveryNeverCallsTheSender() async {
        let sent = SentBodies()
        let (recorder, _) = makeRecorder(delivery: .logOnly, sent: sent)
        recorder.record(.onboardingStep, "welcome")
        await recorder.flush()
        XCTAssertTrue(sent.bodies.isEmpty)
        XCTAssertEqual(recorder.lastLoggedPayload?.events, [AppMilestoneEvent(.onboardingStep, "welcome")])
        XCTAssertTrue(recorder.pendingEvents.isEmpty)
    }

    func testDisabledDeliveryRecordsNothing() async {
        let sent = SentBodies()
        let (recorder, store) = makeRecorder(delivery: .disabled, sent: sent)
        recorder.record(.onboardingStep, "welcome")
        recorder.allow()
        await recorder.flush()
        XCTAssertTrue(sent.bodies.isEmpty)
        XCTAssertEqual(store.state, AppMilestoneState())
        XCTAssertEqual(recorder.welcomePresentation, .none)
    }

    func testVersionFilter() {
        XCTAssertEqual(AppMilestoneLabels.sendableVersion("4.1"), "4.1")
        XCTAssertEqual(AppMilestoneLabels.sendableVersion("4.1.2"), "4.1.2")
        XCTAssertEqual(AppMilestoneLabels.sendableVersion("100.200.300"), "100.200.300")
        for bad in ["4", "4.1.2.3", "4.1-e2e", "4.1.2-debug", "v4.1", "1000.1", "4.1 ", "", "4..1"] {
            XCTAssertNil(AppMilestoneLabels.sendableVersion(bad), bad)
        }
        XCTAssertNil(AppMilestoneLabels.sendableVersion(nil))
    }

    // MARK: Storage

    func testFileStoreRoundTripsAndIsExcludedFromBackup() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("AppMilestoneTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = FileAppMilestoneStateStore(directory: directory)
        XCTAssertEqual(store.load(), AppMilestoneState())

        var state = AppMilestoneState()
        state.regionRule = .optOut
        state.choice = .allowed
        state.recorded = ["first_export|"]
        state.queue = [AppMilestoneEvent(.firstExport)]
        store.save(state)
        XCTAssertEqual(FileAppMilestoneStateStore(directory: directory).load(), state)

        let values = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
        let fileValues = try store.fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(fileValues.isExcludedFromBackup, true)
    }

    // MARK: Label mappings

    func testPaywallContextLabels() {
        let expected: [PaywallContext: String] = [
            .export: "export",
            .exportQuota: "export",
            .schedule: "schedule",
            .settings: "settings",
            .upgradePrompt: "upgrade_prompt",
            .onboarding: "other",
            .shortcut: "other",
            .macTarget: "other",
            .restore: "other",
        ]
        XCTAssertEqual(Set(expected.keys), Set(PaywallContext.allCases))
        for (context, label) in expected {
            XCTAssertEqual(AppMilestoneLabels.paywallView(context), label, context.rawValue)
            XCTAssertTrue(AppMilestoneEvent(.paywallView, label).isAllowed)
        }
    }

    func testPaywallPlanLabels() {
        let expected: [HealthMdPurchaseOption: String] = [
            .weekly: "weekly",
            .yearly: "yearly",
            .individual: "lifetime",
            .family: "family_lifetime",
            .familyUpgrade: "family_upgrade",
            .familyWeekly: "family_weekly",
            .familyYearly: "family_yearly",
        ]
        XCTAssertEqual(Set(expected.keys), Set(HealthMdPurchaseOption.allCases))
        for (option, label) in expected {
            XCTAssertEqual(AppMilestoneLabels.paywallTap(option), label)
            XCTAssertTrue(AppMilestoneEvent(.paywallTap, label).isAllowed)
        }
    }

    func testDailyOfferLabels() {
        func label(_ full: Bool, _ billing: Bool, _ price: Bool, _ trial: Bool) -> String {
            AppMilestoneLabels.dailyOffer(fullAccess: full, billingUnavailable: billing, hasStorePrice: price, trialEligible: trial)
        }
        XCTAssertEqual(label(true, true, false, true), "enable")
        XCTAssertEqual(label(false, true, false, true), "billing_unavailable")
        XCTAssertEqual(label(false, false, false, true), "loading")
        XCTAssertEqual(label(false, false, true, true), "trial")
        XCTAssertEqual(label(false, false, true, false), "subscribe")
    }

    func testOnboardingPurchaseAndHealthLabels() {
        XCTAssertEqual(AppMilestoneLabels.onboardingPurchase(buysLifetime: true, trialEligible: true), "lifetime")
        XCTAssertEqual(AppMilestoneLabels.onboardingPurchase(buysLifetime: false, trialEligible: true), "trial")
        XCTAssertEqual(AppMilestoneLabels.onboardingPurchase(buysLifetime: false, trialEligible: false), "subscribe")
        XCTAssertEqual(AppMilestoneLabels.healthAccess(requestCompleted: true), "granted")
        XCTAssertEqual(AppMilestoneLabels.healthAccess(requestCompleted: false), "denied")
    }
}
