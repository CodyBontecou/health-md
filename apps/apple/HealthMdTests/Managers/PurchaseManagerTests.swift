import XCTest
@testable import HealthMd

@MainActor
final class PurchaseManagerTests: XCTestCase {
    private var keychain: FakeKeychainStore!
    private var defaults: FakeUserDefaults!

    override func setUp() {
        super.setUp()
        keychain = FakeKeychainStore()
        defaults = FakeUserDefaults()
    }

    private func makeManager() -> PurchaseManager {
        let manager = PurchaseManager(keychain: keychain, defaults: defaults)
        LifecycleHarness.retain(manager)
        return manager
    }

    func testSubscribersSwitchToMatchingLifetimeAndLifetimeOwnersAreNotOffered() {
        let cases: [(String, HealthMdPurchaseOption?)] = [
            (HealthMdPurchaseOption.weekly.productID, .individual),
            (HealthMdPurchaseOption.yearly.productID, .individual),
            (HealthMdPurchaseOption.familyWeekly.productID, .family),
            (HealthMdPurchaseOption.familyYearly.productID, .family),
            (HealthMdPurchaseOption.individual.productID, nil),
            (HealthMdPurchaseOption.family.productID, nil),
        ]
        for (productID, expected) in cases {
            let manager = makeManager()
            manager.recordStoreKitEntitlementForTesting(productID: productID)
            XCTAssertEqual(manager.lifetimeSwitchOption, expected, productID)
        }
        XCTAssertNil(makeManager().lifetimeSwitchOption)
    }

    func testSwitchedLifetimeWithRenewingSubscriptionPromptsToCancelAfterPurchase() {
        // #777's cancel step: Lifetime owned while the old subscription still renews.
        for (sub, lifetime) in [(HealthMdPurchaseOption.weekly, HealthMdPurchaseOption.individual),
                                (.yearly, .individual), (.familyWeekly, .family), (.familyYearly, .family)] {
            XCTAssertTrue(LifetimeCancelPolicy.warnsBeforePurchase(lifetime, renewingSubscriptionProductID: sub.productID), sub.rawValue)
            XCTAssertEqual(
                LifetimeCancelPolicy.prompt(unlockedProductID: lifetime.productID,
                                            renewingSubscriptionProductID: sub.productID,
                                            afterPurchase: true, noticeAlreadyShown: false),
                .afterPurchase, sub.rawValue)
            // The matching Lifetime is the only one-time option offered to this subscriber.
            let manager = makeManager()
            manager.recordStoreKitEntitlementForTesting(productID: sub.productID)
            XCTAssertEqual(manager.lifetimeSwitchOption, lifetime)
        }
        // Lifetime owners are never offered subscriptions.
        XCTAssertFalse(LifetimeCancelPolicy.isOffered(.yearly, unlockedProductID: HealthMdPurchaseOption.individual.productID))
    }

    func testRenewalLabelSaysRenewsOnlyWhenAutoRenewIsOn() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let locale = Locale(identifier: "en_US")
        let on = SubscriptionRenewal(willAutoRenew: true, date: date).label(locale: locale)
        let off = SubscriptionRenewal(willAutoRenew: false, date: date).label(locale: locale)
        XCTAssertTrue(on.hasPrefix("Renews "), on)
        XCTAssertTrue(off.hasPrefix("Ends "), off)
        XCTAssertFalse(off.contains("Renews"))
    }

    func testLegacyCutoffIsUnchangedAndStrict() {
        let cutoff = PurchaseManager.grandfatherCutoffDate
        XCTAssertTrue(PurchaseManager.isLegacyUnlock(originalPurchaseDate: cutoff.addingTimeInterval(-1)))
        XCTAssertFalse(PurchaseManager.isLegacyUnlock(originalPurchaseDate: cutoff))
        XCTAssertFalse(PurchaseManager.isLegacyUnlock(originalPurchaseDate: cutoff.addingTimeInterval(1)))
    }

    func testFirstExportIsFreeAndFurtherExportsRequireAccess() {
        let manager = makeManager()
        XCTAssertEqual(PurchaseManager.freeExportLimit, 1)
        XCTAssertEqual(manager.freeExportsRemaining, 1)
        XCTAssertTrue(manager.canExportFree)
        XCTAssertTrue(manager.canExport)
        manager.recordExportUse()
        XCTAssertEqual(manager.freeExportsUsed, 1)
        XCTAssertFalse(manager.canExport)
        XCTAssertFalse(manager.canExport(jobID: UUID()))
        XCTAssertNil(manager.pendingUpgradePrompt)
    }

    func testDurableExportConsumesOneFreeActionAndCannotBeReplayedForFree() throws {
        let id = UUID()
        let manager = makeManager()
        XCTAssertTrue(manager.canExport(jobID: id))
        try manager.recordExportUse(jobID: id)
        try manager.recordExportUse(jobID: id)
        XCTAssertEqual(manager.freeExportsUsed, 1)
        XCTAssertFalse(makeManager().canExport(jobID: id))
        XCTAssertFalse(makeManager().canExport(jobID: UUID()))
    }

    func testSetupSaveLeavesTheFreeExportForAfterSetup() throws {
        let manager = makeManager()
        XCTAssertTrue(manager.setupExportAvailable)
        try manager.recordSetupExportUse()
        manager.closeSetupExport()
        XCTAssertEqual(manager.freeExportsRemaining, 1)
        XCTAssertFalse(manager.setupExportAvailable)
        manager.recordExportUse()
        XCTAssertFalse(manager.canExport)
    }

    func testRepeatingSetupSpendsTheFreeExportAndNeverAddsOne() throws {
        // Saved, then the app was closed before setup finished: the next save is the free export.
        try makeManager().recordSetupExportUse()
        let relaunched = makeManager()
        XCTAssertFalse(relaunched.setupExportAvailable)
        try relaunched.recordSetupExportUse()
        XCTAssertFalse(relaunched.canExport)
        // Replaying clears hasCompletedOnboarding; the Keychain marker still holds.
        relaunched.closeSetupExport()
        defaults.set(false, forKey: "hasCompletedOnboarding")
        let replayed = makeManager()
        try replayed.recordSetupExportUse()
        XCTAssertFalse(replayed.setupExportAvailable)
        XCTAssertFalse(replayed.canExport)
    }

    func testSetupFinishedWithoutSavingClosesTheSetupAllowance() throws {
        makeManager().closeSetupExport()
        let replayed = makeManager()
        XCTAssertFalse(replayed.setupExportAvailable)
        try replayed.recordSetupExportUse()
        XCTAssertFalse(replayed.canExport)
    }

    func testSetupFinishedBeforeTheUpdateGetsNoSetupAllowance() {
        defaults.set(true, forKey: "hasCompletedOnboarding")
        XCTAssertFalse(makeManager().setupExportAvailable)
        defaults.set(false, forKey: "hasCompletedOnboarding")
        XCTAssertFalse(makeManager().setupExportAvailable, "Replaying setup must not reopen it")
    }

    func testUsedFreeExportGetsNoSetupAllowance() {
        let manager = makeManager()
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        XCTAssertFalse(manager.setupExportAvailable)
    }

    func testDriveSetupSaveIsNotChargedAgainWhenReconciled() throws {
        let id = UUID()
        try makeManager().recordSetupExportUse(jobID: id)
        let relaunched = makeManager()
        relaunched.closeSetupExport()
        try relaunched.recordExportUse(jobID: id)
        XCTAssertEqual(relaunched.freeExportsRemaining, 1)
        try relaunched.recordExportUse(jobID: UUID())
        XCTAssertFalse(relaunched.canExport)
    }

    func testHistoricalUsageIsPreservedButNeverGrantsAccess() {
        let manager = makeManager()
        manager.setFreeExportsUsed(8)
        manager.recordExportUse()
        XCTAssertEqual(manager.freeExportsUsed, 8)
        XCTAssertEqual(manager.freeExportsRemaining, 0)
        XCTAssertFalse(manager.canExport)
        manager.resetFreeExports()
        XCTAssertEqual(manager.freeExportsUsed, 0)
        XCTAssertTrue(manager.canExport)
    }

    func testOldDurableQuotaReceiptCannotBypassPaywall() {
        let id = UUID()
        keychain.writeString(key: "directExportUseIDs", value: id.uuidString.lowercased())
        XCTAssertFalse(makeManager().canExport(jobID: id))
    }

    private func makeScheduledManager(
        reliable: @escaping @MainActor () -> Bool,
        foreground: @escaping @MainActor () -> Bool = { true },
        refresh: @escaping @MainActor (PurchaseManager) -> Void
    ) -> PurchaseManager {
        let manager = PurchaseManager(
            keychain: keychain,
            defaults: defaults,
            statusRefresher: { refresh($0) },
            entitlementReadIsReliable: reliable,
            entitlementReadIsInForeground: foreground
        )
        LifecycleHarness.retain(manager)
        return manager
    }

    func testScheduledAccessAwaitsEntitlementRefreshBeforeQuotaCheck() async {
        let manager = makeScheduledManager(reliable: { false }) {
            $0.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        }
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        XCTAssertFalse(manager.isUnlocked, "A background launch starts locked until StoreKit resolves")
        let decision = await manager.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
    }

    func testScheduledAccessHonorsLastKnownLifetimeWhenBackgroundReadFails() async {
        var storeKitReadable = true
        let manager = makeScheduledManager(reliable: { storeKitReadable }) { manager in
            if storeKitReadable {
                manager.recordStoreKitEntitlementForTesting(productID: PurchaseManager.familyProductID)
            } else {
                manager.setUnlocked(false)
            }
        }
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let first = await manager.scheduledExportAccess(jobID: nil)
        XCTAssertEqual(first, .allowed)

        storeKitReadable = false
        // The persisted entitlement survives a relaunch into the background.
        let relaunched = makeScheduledManager(reliable: { false }) { $0.setUnlocked(false) }
        let decision = await relaunched.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
        try? relaunched.recordExportUse(jobID: UUID())
        relaunched.recordExportUse()
        XCTAssertEqual(relaunched.freeExportsUsed, PurchaseManager.freeExportLimit,
                       "A known owner is never charged a free export")
    }

    func testScheduledAccessIsUnresolvedRatherThanLimitedWhenReadIsUnreliable() async {
        let manager = makeScheduledManager(reliable: { false }) { $0.setUnlocked(false) }
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await manager.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .entitlementUnresolved)
    }

    /// #414: Shortcuts run their own refresh, then read this decision. It must
    /// apply the scheduled-admission rules without refreshing again.
    func testExportAccessDecisionAppliesAdmissionRulesWithoutRefreshing() {
        var refreshes = 0
        var reliable = false
        let manager = makeScheduledManager(reliable: { reliable }) { _ in refreshes += 1 }
        manager.setUnlocked(false)
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)

        XCTAssertEqual(manager.exportAccessDecision(), .entitlementUnresolved,
                       "No reliable read yet: a paid owner must not be told they hit the limit")
        reliable = true
        XCTAssertEqual(manager.exportAccessDecision(), .limitReached)
        reliable = false
        manager.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        manager.setUnlocked(false)
        XCTAssertEqual(manager.exportAccessDecision(), .allowed, "A cached Lifetime entitlement admits the run")
        XCTAssertEqual(refreshes, 0)
    }

    func testReliableNegativeReadRevokesLastKnownEntitlement() async {
        let owner = makeScheduledManager(reliable: { true }) {
            $0.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        }
        _ = await owner.scheduledExportAccess(jobID: nil)
        XCTAssertTrue(owner.hasValidLastKnownEntitlement())

        // A locked-device read that finds nothing keeps the cached entitlement...
        let locked = makeScheduledManager(reliable: { false }) { $0.concludeNoEntitlementForTesting() }
        locked.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let lockedDecision = await locked.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(lockedDecision, .allowed)

        // ...but a refund observed by a reliable read on an unlocked device revokes it.
        let refunded = makeScheduledManager(reliable: { true }) {
            $0.concludeNoEntitlementForTesting(cachedEntitlementRevoked: true)
        }
        let decision = await refunded.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertFalse(refunded.hasValidLastKnownEntitlement())
    }

    /// Regression: a lifetime owner got "Free Export Limit Reached" from a
    /// scheduled export when StoreKit returned no entitlements on a background
    /// launch of an unlocked device, and the empty read erased the cache.
    func testReliableEmptyReadWithoutRevocationKeepsLifetimeOwner() async {
        for product in [PurchaseManager.productID, PurchaseManager.familyProductID, PurchaseManager.familyUpgradeProductID] {
            keychain = FakeKeychainStore()
            makeManager().recordStoreKitEntitlementForTesting(productID: product)

            let relaunched = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
            relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
            let decision = await relaunched.scheduledExportAccess(jobID: UUID())

            XCTAssertEqual(decision, .allowed, product)
            XCTAssertTrue(relaunched.isUnlocked, product)
            XCTAssertTrue(relaunched.canExport, product)
            XCTAssertTrue(relaunched.hasValidLastKnownEntitlement(), "\(product): an empty read must not erase the cache")
        }
    }

    func testReliableEmptyReadKeepsLegacyOwner() async {
        makeManager().recordLegacyUnlockForTesting()
        let relaunched = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await relaunched.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
        XCTAssertTrue(relaunched.isLegacyUser)
        XCTAssertTrue(relaunched.hasValidLastKnownEntitlement())
    }

    func testReliableEmptyReadKeepsAnUnexpiredSubscription() async {
        makeManager().recordStoreKitEntitlementForTesting(
            productID: HealthMdPurchaseOption.yearly.productID,
            expirationDate: Date().addingTimeInterval(86_400))
        let relaunched = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await relaunched.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
        XCTAssertTrue(relaunched.isUnlocked)
        XCTAssertEqual(relaunched.unlockedProductID, HealthMdPurchaseOption.yearly.productID)
        XCTAssertTrue(relaunched.hasValidLastKnownEntitlement(), "An empty read must not erase the cache")
    }

    func testReliableRevocationEndsAnUnexpiredSubscription() async {
        makeManager().recordStoreKitEntitlementForTesting(
            productID: HealthMdPurchaseOption.yearly.productID,
            expirationDate: Date().addingTimeInterval(86_400))
        let refunded = makeScheduledManager(reliable: { true }) {
            $0.concludeNoEntitlementForTesting(cachedEntitlementRevoked: true)
        }
        refunded.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await refunded.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertFalse(refunded.isUnlocked)
        XCTAssertFalse(refunded.hasValidLastKnownEntitlement())
    }

    func testLockedReadDefersRevocationUntilAReliableRead() async {
        makeManager().recordStoreKitEntitlementForTesting(
            productID: HealthMdPurchaseOption.yearly.productID,
            expirationDate: Date().addingTimeInterval(86_400))
        let locked = makeScheduledManager(reliable: { false }) {
            $0.concludeNoEntitlementForTesting(cachedEntitlementRevoked: true)
        }
        locked.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await locked.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
        XCTAssertTrue(locked.hasValidLastKnownEntitlement())
    }

    func testOnlyARevocationOfTheCachedPeriodEndsASubscription() {
        let end = Date()
        // Lifetime: any revocation of the product ends it.
        XCTAssertTrue(PurchaseManager.revocationEndsCachedTerm(cachedExpiresAt: nil, revokedExpiresAt: nil))
        // The cached period itself was refunded.
        XCTAssertTrue(PurchaseManager.revocationEndsCachedTerm(cachedExpiresAt: end, revokedExpiresAt: end))
        // An earlier period was refunded before a resubscribe.
        XCTAssertFalse(PurchaseManager.revocationEndsCachedTerm(
            cachedExpiresAt: end, revokedExpiresAt: end.addingTimeInterval(-30 * 86_400)))
        XCTAssertFalse(PurchaseManager.revocationEndsCachedTerm(cachedExpiresAt: end, revokedExpiresAt: nil))
    }

    func testExpiredSubscriptionIsNotALastKnownEntitlement() async {
        let now = Date()
        let manager = makeScheduledManager(reliable: { false }) {
            $0.recordStoreKitEntitlementForTesting(
                productID: HealthMdPurchaseOption.yearly.productID,
                expirationDate: now.addingTimeInterval(60))
        }
        _ = await manager.scheduledExportAccess(jobID: nil)
        XCTAssertTrue(manager.hasValidLastKnownEntitlement(now: now))
        XCTAssertFalse(manager.hasValidLastKnownEntitlement(now: now.addingTimeInterval(120)))
    }

    func testUnreliableEmptyReadKeepsAnUnlockedOwnerUnlockedForEveryCaller() {
        let owner = makeManager()
        owner.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        owner.setFreeExportsUsed(PurchaseManager.freeExportLimit)

        // A locked background refresh in a later launch finds nothing in StoreKit.
        let relaunched = makeScheduledManager(reliable: { false }) { _ in }
        relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        relaunched.concludeNoEntitlementForTesting()

        // Shortcuts, Direct and API-endpoint paths only read canExport after
        // refreshStatus(), so the restore must land in the published state.
        XCTAssertTrue(relaunched.isUnlocked)
        XCTAssertTrue(relaunched.canExport)
        XCTAssertEqual(relaunched.unlockedProductID, PurchaseManager.productID)
    }

    func testUnreliableEmptyReadRestoresLegacyOwner() {
        makeManager().recordLegacyUnlockForTesting()
        let relaunched = makeScheduledManager(reliable: { false }) { _ in }
        relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        relaunched.concludeNoEntitlementForTesting()
        XCTAssertTrue(relaunched.isUnlocked)
        XCTAssertTrue(relaunched.isLegacyUser)
        XCTAssertTrue(relaunched.canExport)
    }

    func testUnreliableEmptyReadWithoutCacheStaysLocked() {
        let manager = makeScheduledManager(reliable: { false }) { _ in }
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        manager.concludeNoEntitlementForTesting()
        XCTAssertFalse(manager.isUnlocked)
        XCTAssertFalse(manager.canExport)
    }

    func testUnreliableReadDoesNotRestoreAnExpiredSubscription() async {
        makeManager().recordStoreKitEntitlementForTesting(
            productID: HealthMdPurchaseOption.weekly.productID,
            expirationDate: Date().addingTimeInterval(-60))
        let relaunched = makeScheduledManager(reliable: { false }) { $0.concludeNoEntitlementForTesting() }
        relaunched.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await relaunched.scheduledExportAccess(jobID: UUID())
        XCTAssertFalse(relaunched.isUnlocked)
        // The subscription may have renewed; only a reliable read can say no.
        XCTAssertEqual(decision, .entitlementUnresolved)
    }

    func testFreeUserConfirmedByAReliableReadSeesTheLimitWhileLocked() async {
        let unlockedRead = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        unlockedRead.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let first = await unlockedRead.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(first, .limitReached)

        // Later runs while locked keep reporting the limit instead of deferring forever.
        let locked = makeScheduledManager(reliable: { false }) { $0.concludeNoEntitlementForTesting() }
        let decision = await locked.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
    }

    /// #414: a lifetime owner got a "no access" notice, then "Export Completed".
    /// The first background run after updating has no cached entitlement, and
    /// StoreKit can return nothing on a background launch of an unlocked
    /// device. That read must defer, not report the limit or record "none".
    func testBackgroundEmptyReadWithoutCacheDefersAndRecordsNothing() async {
        let background = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        background.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await background.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .entitlementUnresolved)
        XCTAssertTrue(background.isEntitlementAbsenceUnconfirmed)

        // A later background run must still defer: nothing proved absence.
        let again = makeScheduledManager(reliable: { false }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        let secondDecision = await again.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(secondDecision, .entitlementUnresolved,
                       "A background empty read must not be recorded as a confirmed \"none\"")

        // The deferred export then runs once StoreKit reports the lifetime purchase.
        let resolved = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        }
        let resolvedDecision = await resolved.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(resolvedDecision, .allowed)
        XCTAssertFalse(resolved.isEntitlementAbsenceUnconfirmed)
    }

    /// The foreground state is captured when the read starts: a refresh begun
    /// in a background launch must not record "none" because the app came to
    /// the foreground before StoreKit answered.
    func testRefreshStartedInBackgroundStaysABackgroundRead() async {
        var foreground = false
        let manager = PurchaseManager(
            keychain: keychain,
            defaults: defaults,
            entitlementReadIsReliable: { true },
            entitlementReadIsInForeground: { foreground },
            refreshWork: { manager, _, _ in
                foreground = true
                manager.concludeNoEntitlementForTesting()
            }
        )
        LifecycleHarness.retain(manager)
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)

        let decision = await manager.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .entitlementUnresolved)

        // Nothing was recorded, so a later background run still defers.
        let later = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        let laterDecision = await later.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(laterDecision, .entitlementUnresolved)

        // A refresh that starts in the foreground does prove absence.
        let foregroundDecision = await manager.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(foregroundDecision, .limitReached)
    }

    /// Resolution order: refresh first, then the cached entitlement, and only
    /// then a limit, which needs a reliable foreground read or a recorded "none".
    func testScheduledAccessResolutionOrder() async {
        var events: [String] = []
        let manager = makeScheduledManager(
            reliable: { events.append("reliable"); return true },
            foreground: { events.append("foreground"); return true }
        ) { manager in
            events.append("refresh")
            manager.concludeNoEntitlementForTesting()
        }
        manager.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await manager.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertEqual(events.first, "refresh", "Admission must not read access before the refresh")
    }

    func testFreeUserConfirmedInForegroundSeesTheLimitInBackground() async {
        let foreground = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        foreground.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let first = await foreground.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(first, .limitReached)

        let background = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        let decision = await background.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertFalse(background.isEntitlementAbsenceUnconfirmed)
    }

    func testBackgroundReadStillHonorsARevocation() async {
        makeManager().recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        let refunded = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting(cachedEntitlementRevoked: true)
        }
        refunded.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await refunded.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertFalse(refunded.hasValidLastKnownEntitlement())
    }

    func testBackgroundEmptyReadKeepsCachedLifetimeOwner() async {
        makeManager().recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)
        let background = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        background.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await background.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .allowed)
        XCTAssertTrue(background.canExport)
        XCTAssertFalse(background.isEntitlementAbsenceUnconfirmed)
    }

    /// #526: the skip reason is logged so a deferred scheduled export can be
    /// explained from diagnostics.
    func testUnresolvedCauseNamesLockedDeviceAndBackgroundRead() async {
        let locked = makeScheduledManager(reliable: { false }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        locked.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let lockedDecision = await locked.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(lockedDecision, .entitlementUnresolved)
        XCTAssertEqual(locked.entitlementUnresolvedCause, .protectedDataUnavailable)
        XCTAssertTrue(locked.entitlementResolutionDiagnostic.contains("unresolved_cause=protected_data_unavailable"))
        XCTAssertTrue(locked.entitlementResolutionDiagnostic.contains("protected_data=unavailable"))

        let background = makeScheduledManager(reliable: { true }, foreground: { false }) {
            $0.concludeNoEntitlementForTesting()
        }
        let backgroundDecision = await background.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(backgroundDecision, .entitlementUnresolved)
        XCTAssertEqual(background.entitlementUnresolvedCause, .backgroundRead)
        XCTAssertEqual(background.freeExportsUsed, PurchaseManager.freeExportLimit,
                       "A deferred attempt records no quota use")
    }

    func testKnownLimitHasNoUnresolvedCause() async {
        let free = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        free.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        let decision = await free.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .limitReached)
        XCTAssertNil(free.entitlementUnresolvedCause)
        XCTAssertTrue(free.entitlementResolutionDiagnostic.contains("last_known=confirmed_none"))
    }

    /// #526: with the iPhone locked, the Keychain items holding the cached
    /// entitlement and the free-export ledger can be unreadable too. A paid
    /// owner must not be told the free exports are used up.
    func testUnreadableKeychainWhileLockedNeverReportsTheLimitToAnOwner() async {
        let store = LockableKeychainStore(base: keychain)
        let foreground = PurchaseManager(keychain: store, defaults: defaults)
        LifecycleHarness.retain(foreground)
        foreground.setFreeExportsUsed(PurchaseManager.freeExportLimit)
        foreground.recordStoreKitEntitlementForTesting(productID: PurchaseManager.productID)

        store.isLocked = true
        let background = PurchaseManager(
            keychain: store,
            defaults: defaults,
            statusRefresher: { $0.concludeNoEntitlementForTesting() },
            entitlementReadIsReliable: { false },
            entitlementReadIsInForeground: { false }
        )
        LifecycleHarness.retain(background)
        let decision = await background.scheduledExportAccess(jobID: UUID())
        XCTAssertNotEqual(decision, .limitReached)
        try? background.recordExportUse(jobID: UUID())
        background.recordExportUse()

        store.isLocked = false
        XCTAssertEqual(keychain.storage["freeExportsUsed"], PurchaseManager.freeExportLimit)
        XCTAssertTrue(background.hasValidLastKnownEntitlement(),
                      "A locked read must not overwrite the cached entitlement")
    }

    /// #587: an unreadable free-export ledger fails closed. A free user who
    /// has used the allowance is never admitted while the Keychain is locked,
    /// and recording a use reports the failure instead of dropping it or
    /// overwriting the stored ledger.
    func testUnreadableLedgerWhileLockedNeverAdmitsAnExhaustedFreeUser() async {
        let store = LockableKeychainStore(base: keychain)
        let earlierID = UUID().uuidString.lowercased()
        keychain.writeInt(key: "freeExportsUsed", value: 3)
        keychain.writeString(key: "directExportUseIDs", value: earlierID)

        store.isLocked = true
        let locked = PurchaseManager(
            keychain: store,
            defaults: defaults,
            statusRefresher: { $0.concludeNoEntitlementForTesting() },
            entitlementReadIsReliable: { false },
            entitlementReadIsInForeground: { false }
        )
        LifecycleHarness.retain(locked)
        XCTAssertFalse(locked.canExport)
        XCTAssertEqual(locked.freeExportsRemaining, 0)
        let decision = await locked.scheduledExportAccess(jobID: UUID())
        XCTAssertEqual(decision, .entitlementUnresolved,
                       "An unreadable ledger defers the export instead of admitting it")
        XCTAssertThrowsError(try locked.recordExportUse(jobID: UUID()))
        locked.recordExportUse()

        store.isLocked = false
        XCTAssertEqual(keychain.storage["freeExportsUsed"], 3)
        XCTAssertEqual(keychain.stringStorage["directExportUseIDs"], earlierID)
    }

    func testMissingLedgerItemsStillLeaveTheFreeAllowance() {
        let store = LockableKeychainStore(base: keychain)
        let manager = PurchaseManager(keychain: store, defaults: defaults)
        LifecycleHarness.retain(manager)
        XCTAssertEqual(manager.freeExportsUsed, 0)
        XCTAssertTrue(manager.canExport)
    }

    func testPurchaseAfterConfirmedNoneReplacesTheMarker() async {
        let free = makeScheduledManager(reliable: { true }) { $0.concludeNoEntitlementForTesting() }
        _ = await free.scheduledExportAccess(jobID: nil)
        free.recordStoreKitEntitlementForTesting(productID: PurchaseManager.familyProductID)
        XCTAssertTrue(free.hasValidLastKnownEntitlement())
    }

    func testEveryLifetimeProductAndLegacyOwnerRetainsAccess() {
        for product in [PurchaseManager.productID, PurchaseManager.familyProductID, PurchaseManager.familyUpgradeProductID] {
            let manager = makeManager()
            manager.setUnlockedProductID(product)
            XCTAssertTrue(manager.isUnlocked)
            XCTAssertTrue(manager.canExport)
            XCTAssertTrue(manager.canExport(jobID: UUID()))
        }
        let manager = makeManager()
        manager.setLegacyUser(true)
        XCTAssertTrue(manager.canExport)
    }

    func testCatalogContainsWeeklyYearlyAndExistingLifetimeIDsButNoMonthly() {
        XCTAssertEqual(Set(HealthMdPurchaseOption.allCases), Set([
            .weekly, .yearly, .individual, .familyWeekly, .familyYearly, .family, .familyUpgrade,
        ]))
        XCTAssertEqual(PurchaseManager.productID, "com.codybontecou.obsidianhealth.unlock")
        XCTAssertEqual(PurchaseManager.familyProductID, "com.codybontecou.obsidianhealth.unlock.family")
        XCTAssertEqual(PurchaseManager.familyUpgradeProductID, "com.codybontecou.obsidianhealth.unlock.family.upgrade")
        XCTAssertEqual(PurchaseManager.productIDs.count, 7)
        XCTAssertEqual(HealthMdPurchaseOption.yearly.productID, "com.codybontecou.obsidianhealth.pro.yearly.v2")
        XCTAssertEqual(HealthMdPurchaseOption.familyYearly.productID, "com.codybontecou.obsidianhealth.pro.family.yearly.v2")
        XCTAssertFalse(PurchaseManager.productIDs.contains { $0.contains("monthly") })
    }

    func testSubscriptionExpirationRevocationAndUpgradeAreNotPermanentGrants() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        for option in HealthMdPurchaseOption.allCases.filter(\.isSubscription) {
            XCTAssertTrue(PurchaseManager.isActiveEntitlement(option: option,
                expirationDate: now.addingTimeInterval(1), revocationDate: nil, isUpgraded: false, now: now))
            for expiration in [nil, now, now.addingTimeInterval(-1)] as [Date?] {
                XCTAssertFalse(PurchaseManager.isActiveEntitlement(option: option,
                    expirationDate: expiration, revocationDate: nil, isUpgraded: false, now: now))
            }
            XCTAssertFalse(PurchaseManager.isActiveEntitlement(option: option,
                expirationDate: now.addingTimeInterval(1), revocationDate: now, isUpgraded: false, now: now))
            XCTAssertFalse(PurchaseManager.isActiveEntitlement(option: option,
                expirationDate: now.addingTimeInterval(1), revocationDate: nil, isUpgraded: true, now: now))
        }
    }

    func testLifetimeDoesNotExpireButRevocationsAreHonored() {
        for option in HealthMdPurchaseOption.allCases.filter({ !$0.isSubscription }) {
            XCTAssertTrue(PurchaseManager.isActiveEntitlement(option: option,
                expirationDate: nil, revocationDate: nil, isUpgraded: false))
            XCTAssertFalse(PurchaseManager.isActiveEntitlement(option: option,
                expirationDate: nil, revocationDate: Date(), isUpgraded: false))
        }
    }

    func testPreferredEntitlementKeepsLifetimeAheadOfSubscriptions() {
        XCTAssertEqual(PurchaseManager.preferredEntitlementProductID(from: PurchaseManager.productIDs), PurchaseManager.familyProductID)
        XCTAssertEqual(PurchaseManager.preferredEntitlementProductID(from: [
            HealthMdPurchaseOption.familyYearly.productID, PurchaseManager.productID,
        ]), PurchaseManager.productID)
        XCTAssertEqual(PurchaseManager.preferredEntitlementProductID(from: [
            HealthMdPurchaseOption.weekly.productID, HealthMdPurchaseOption.familyWeekly.productID,
        ]), HealthMdPurchaseOption.familyWeekly.productID)
        XCTAssertNil(PurchaseManager.preferredEntitlementProductID(from: ["unknown"]))
    }

    func testFamilyUpgradeRequiresPermanentIndividualOrLegacyAccess() {
        let manager = makeManager()
        XCTAssertFalse(manager.canBuyFamilyUpgrade)
        manager.setUnlockedProductID(HealthMdPurchaseOption.weekly.productID)
        XCTAssertFalse(manager.canBuyFamilyUpgrade)
        manager.setUnlockedProductID(PurchaseManager.productID)
        XCTAssertTrue(manager.canBuyFamilyUpgrade)
        manager.setUnlockedProductID(PurchaseManager.familyProductID)
        XCTAssertFalse(manager.canBuyFamilyUpgrade)
        XCTAssertTrue(manager.isFamilyUnlocked)
        let legacy = makeManager()
        legacy.setLegacyUser(true)
        XCTAssertTrue(legacy.canBuyFamilyUpgrade)
    }

    func testActivePlanTitlesDistinguishSubscriptionsAndLifetimeAccess() {
        let expected: [HealthMdPurchaseOption: String] = [
            .weekly: "Weekly active",
            .yearly: "Yearly active",
            .familyWeekly: "Family Weekly active",
            .familyYearly: "Family Yearly active",
            .individual: "Lifetime active",
            .family: "Family Lifetime active",
            .familyUpgrade: "Family Lifetime active",
        ]
        XCTAssertEqual(Set(expected.keys), Set(HealthMdPurchaseOption.allCases))
        for (option, title) in expected {
            let manager = makeManager()
            manager.setUnlockedProductID(option.productID)
            XCTAssertEqual(manager.activePlanTitle, title, option.rawValue)
            XCTAssertEqual(manager.canShowPermanentAccessNotice, !option.isSubscription, option.rawValue)
        }
        let legacy = makeManager()
        legacy.setLegacyUser(true)
        XCTAssertEqual(legacy.activePlanTitle, "Grandfathered Full Access active")
        XCTAssertTrue(legacy.canShowPermanentAccessNotice)
    }

    func testPermanentAccessNoticeRequiresKnownActivePermanentEvidence() {
        let manager = makeManager()
        XCTAssertEqual(manager.activePlanTitle, "Unlock Full Access")
        XCTAssertFalse(manager.canShowPermanentAccessNotice)
        manager.setUnlocked(true)
        XCTAssertFalse(manager.canShowPermanentAccessNotice, "An unlocked flag is not permanent purchase evidence")
        manager.setUnlockedProductID("unknown.product")
        XCTAssertFalse(manager.canShowPermanentAccessNotice)
        manager.setUnlockedProductID(PurchaseManager.familyUpgradeProductID)
        XCTAssertTrue(manager.canShowPermanentAccessNotice)
        manager.setUnlocked(false)
        XCTAssertFalse(manager.canShowPermanentAccessNotice, "A stale Lifetime product ID must not show the notice")
        XCTAssertEqual(manager.activePlanTitle, "Unlock Full Access")

        let legacy = makeManager()
        legacy.setLegacyUser(true)
        legacy.setUnlockedProductID(HealthMdPurchaseOption.yearly.productID)
        XCTAssertTrue(legacy.canShowPermanentAccessNotice, "Independent legacy access remains permanent")
        legacy.setLegacyUser(false)
        XCTAssertFalse(legacy.canShowPermanentAccessNotice, "Subscription access alone is not permanent")
        legacy.setLegacyUser(true)
        legacy.setUnlocked(false)
        XCTAssertFalse(legacy.canShowPermanentAccessNotice, "Inactive legacy state must not show the notice")
    }

    func testSettingsSurfacesUseSharedPlanCopyAndGuardPermanentNotice() throws {
        let appleRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        for path in ["HealthMd/iOS/NewExperience/Settings/SettingsScreen.swift", "HealthMd/iOS/Views/PaywallView.swift"] {
            let source = try String(contentsOf: appleRoot.appendingPathComponent(path), encoding: .utf8)
            XCTAssertTrue(source.contains("purchaseManager.activePlanTitle"), path)
            XCTAssertFalse(source.contains("return \"Family Lifetime active\""), path)
        }
        let paywall = try String(contentsOf: appleRoot.appendingPathComponent("HealthMd/iOS/Views/PaywallView.swift"), encoding: .utf8)
        XCTAssertTrue(paywall.contains("if purchaseManager.canShowPermanentAccessNotice {"))
        XCTAssertTrue(paywall.contains("Your existing permanent access remains valid"))
        XCTAssertTrue(paywall.contains("Upgrade pricing for existing Lifetime owners"))
    }

    func testFamilySharedSubscriptionIsFamilyAccess() {
        let manager = makeManager()
        manager.setUnlockedProductID(HealthMdPurchaseOption.familyYearly.productID)
        XCTAssertTrue(manager.isFamilyUnlocked)
        XCTAssertFalse(manager.canBuyFamilyUpgrade)
    }

    func testPurchaseAndRestoreErrorsDoNotUnlock() async {
        let manager = makeManager()
        await manager.purchase(.weekly)
        XCTAssertFalse(manager.isUnlocked)
        XCTAssertNotNil(manager.purchaseError)
        await manager.purchase(.familyUpgrade)
        XCTAssertEqual(manager.purchaseError, "Family Upgrade requires an existing Lifetime unlock.")
        XCTAssertFalse(manager.isUnlocked)
    }

    func testPurchaseRetriesProductLoading() async throws {
        #if os(macOS)
        throw XCTSkip("The free macOS companion does not load StoreKit products.")
        #else
        var attempts = 0
        let manager = PurchaseManager(keychain: keychain, defaults: defaults, productLoader: { ids in
            attempts += 1
            XCTAssertEqual(Set(ids), Set(PurchaseManager.productIDs))
            return []
        })
        LifecycleHarness.retain(manager)
        await manager.purchase(.yearly)
        XCTAssertEqual(attempts, 1)
        XCTAssertFalse(manager.isLoadingProducts)
        XCTAssertFalse(manager.isUnlocked)
        #endif
    }

    func testUnlockPreservesUsageThroughRelocking() {
        let manager = makeManager()
        manager.setFreeExportsUsed(3)
        manager.setUnlocked(true)
        XCTAssertEqual(manager.freeExportsUsed, 3)
        XCTAssertTrue(manager.canExport)
        manager.setUnlocked(false)
        XCTAssertFalse(manager.canExport)
        XCTAssertEqual(manager.freeExportsRemaining, 0)
    }

    func testLegacyUsageMigrationStillRunsExactlyOnce() {
        defaults.set(2, forKey: "freeExportsUsed")
        XCTAssertEqual(makeManager().freeExportsUsed, 2)
        XCTAssertTrue(defaults.bool(forKey: "freeExportsUsed_migratedToKeychain"))
        keychain.storage = [:]
        XCTAssertEqual(makeManager().freeExportsUsed, 0)
    }

    func testCachedDirectQueriesRecheckAccessBeforeSnapshotReuse() throws {
        let appleRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: appleRoot.appendingPathComponent("HealthMd/iOS/IPhoneDirectQueryCoordinator.swift"), encoding: .utf8)
        let admission = try XCTUnwrap(source.range(of: "guard PurchaseManager.shared.canExport else"))
        let cache = try XCTUnwrap(source.range(of: "let snapshot = try await snapshotForQuery"))
        XCTAssertLessThan(admission.lowerBound, cache.lowerBound,
                          "Cached pages must not bypass trial/subscription admission.")
    }

    func testRestoreHelpRetainsLegacyAndFamilyGuidance() {
        XCTAssertTrue(PurchaseManager.restoreNotFoundMessage.contains("Purchase Sharing"))
        XCTAssertTrue(PurchaseManager.restoreNotFoundMessage.contains("cody@isolated.tech"))
    }
}

/// Keychain that behaves like a protected item while the device is locked:
/// reads find nothing and writes fail.
private final class LockableKeychainStore: KeychainStoring, @unchecked Sendable {
    private let base: FakeKeychainStore
    var isLocked = false

    init(base: FakeKeychainStore) { self.base = base }

    private struct Locked: Error {}

    func readInt(key: String) -> Int { isLocked ? 0 : base.readInt(key: key) }
    func readIntOrThrow(key: String) throws -> Int? {
        if isLocked { throw Locked() }
        return try base.readIntOrThrow(key: key)
    }
    func writeInt(key: String, value: Int) { if !isLocked { base.writeInt(key: key, value: value) } }
    func readString(key: String) -> String? { isLocked ? nil : base.readString(key: key) }
    func readStringOrThrow(key: String) throws -> String? {
        if isLocked { throw Locked() }
        return try base.readStringOrThrow(key: key)
    }
    func writeString(key: String, value: String) { if !isLocked { base.writeString(key: key, value: value) } }
    func writeStringOrThrow(key: String, value: String) throws {
        if isLocked { throw Locked() }
        try base.writeStringOrThrow(key: key, value: value)
    }
    func remove(key: String) { if !isLocked { base.remove(key: key) } }
    func removeOrThrow(key: String) throws {
        if isLocked { throw Locked() }
        try base.removeOrThrow(key: key)
    }
}

// MARK: - Lifetime owners and renewing subscriptions

@MainActor
final class LifetimeCancelPromptTests: XCTestCase {
    private let lifetime = HealthMdPurchaseOption.individual.productID
    private let yearly = HealthMdPurchaseOption.yearly.productID

    // The one-time notice flag lives in UserDefaults.standard; every test starts and ends unseen.
    override func setUp() {
        super.setUp()
        UserDefaults.standard.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
    }

    override func tearDown() {
        UserDefaults.standard.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
        super.tearDown()
    }

    func testSubscriberBuyingLifetimeIsPromptedToCancel() {
        XCTAssertEqual(
            LifetimeCancelPolicy.prompt(unlockedProductID: lifetime, renewingSubscriptionProductID: yearly,
                                        afterPurchase: true, noticeAlreadyShown: true),
            .afterPurchase)
    }

    func testLaunchNoticeShowsOnceForLifetimeWithRenewingSubscription() {
        XCTAssertEqual(
            LifetimeCancelPolicy.prompt(unlockedProductID: lifetime, renewingSubscriptionProductID: yearly,
                                        afterPurchase: false, noticeAlreadyShown: false),
            .launchNotice)
        XCTAssertNil(
            LifetimeCancelPolicy.prompt(unlockedProductID: lifetime, renewingSubscriptionProductID: yearly,
                                        afterPurchase: false, noticeAlreadyShown: true))
    }

    func testNoPromptWithoutLifetimeOrWithoutRenewingSubscription() {
        XCTAssertNil(LifetimeCancelPolicy.prompt(unlockedProductID: yearly, renewingSubscriptionProductID: yearly,
                                                 afterPurchase: true, noticeAlreadyShown: false))
        XCTAssertNil(LifetimeCancelPolicy.prompt(unlockedProductID: lifetime, renewingSubscriptionProductID: nil,
                                                 afterPurchase: true, noticeAlreadyShown: false))
    }

    func testWarnsBeforeLifetimePurchaseOnlyWhileASubscriptionRenews() {
        XCTAssertTrue(LifetimeCancelPolicy.warnsBeforePurchase(.individual, renewingSubscriptionProductID: yearly))
        XCTAssertTrue(LifetimeCancelPolicy.warnsBeforePurchase(.familyUpgrade, renewingSubscriptionProductID: yearly))
        XCTAssertFalse(LifetimeCancelPolicy.warnsBeforePurchase(.individual, renewingSubscriptionProductID: nil))
        XCTAssertFalse(LifetimeCancelPolicy.warnsBeforePurchase(.yearly, renewingSubscriptionProductID: yearly))
    }

    func testSubscriptionPurchaseIsRefusedForLifetimeOwnerButLifetimeIsNot() async {
        let manager = PurchaseManager(keychain: FakeKeychainStore(), defaults: FakeUserDefaults())
        LifecycleHarness.retain(manager)
        manager.setUnlockedProductID(lifetime)
        // Without a catalog, a purchase that gets past the guard reports "Product unavailable".
        await manager.purchase(.individual)
        XCTAssertNotNil(manager.purchaseError, "a non-subscription option reaches the purchase path")
        manager.resetPurchaseErrorForTesting()
        await manager.purchase(.yearly)
        XCTAssertNil(manager.purchaseError, "the guard stops a subscription before the purchase path")
    }

    func testPaywallOffersNoSubscriptionToLifetimeOwners() {
        for option in HealthMdPurchaseOption.allCases where option.isSubscription {
            XCTAssertFalse(LifetimeCancelPolicy.isOffered(option, unlockedProductID: lifetime))
            XCTAssertTrue(LifetimeCancelPolicy.isOffered(option, unlockedProductID: nil))
        }
        XCTAssertTrue(LifetimeCancelPolicy.isOffered(.familyUpgrade, unlockedProductID: lifetime))
    }

    func testLifetimeWinsEntitlementSelectionOverEverySubscription() {
        let subscriptions = [yearly, HealthMdPurchaseOption.weekly.productID,
                             HealthMdPurchaseOption.familyYearly.productID, HealthMdPurchaseOption.familyWeekly.productID]
        for subscription in subscriptions {
            let chosen = PurchaseManager.preferredEntitlementProductID(from: [subscription, lifetime])
            XCTAssertEqual(chosen, lifetime)
            XCTAssertTrue(LifetimeCancelPolicy.ownsLifetime(productID: chosen))
        }
    }

    func testRenewingSubscriptionIsDetectedFromEntitlementStates() {
        let now = Date()
        func state(_ id: String, auto: Bool = true, revoked: Bool = false, days: Double = 30, renew: Bool? = true)
            -> LifetimeCancelPolicy.EntitlementState {
            .init(productID: id, isAutoRenewable: auto, isRevoked: revoked,
                  expirationDate: now.addingTimeInterval(days * 86_400), willAutoRenew: renew)
        }
        typealias P = LifetimeCancelPolicy
        XCTAssertEqual(P.renewingSubscriptionProductID(in: [state(lifetime, auto: false), state(yearly)], now: now), yearly)
        XCTAssertEqual(P.renewingSubscriptionProductID(in: [state(yearly, renew: nil)], now: now), yearly)
        XCTAssertNil(P.renewingSubscriptionProductID(in: [state(yearly, renew: false)], now: now))
        XCTAssertNil(P.renewingSubscriptionProductID(in: [state(yearly, revoked: true)], now: now))
        XCTAssertNil(P.renewingSubscriptionProductID(in: [state(yearly, days: -1)], now: now))
        XCTAssertNil(P.renewingSubscriptionProductID(in: [state(lifetime, auto: false)], now: now))
    }

    func testPurchaseOrRestoreHookOpensCancelFlowEvenAfterTheNoticeWasShown() {
        UserDefaults.standard.set(true, forKey: LifetimeCancelPolicy.noticeShownKey)
        let manager = PurchaseManager(keychain: FakeKeychainStore(), defaults: FakeUserDefaults())
        LifecycleHarness.retain(manager)
        manager.setUnlockedProductID(lifetime)
        manager.applyRenewingSubscription(yearly)
        XCTAssertNil(manager.cancelPrompt, "a plain refresh stays quiet once the notice was shown")
        manager.applyRenewingSubscription(yearly, afterPurchase: true)
        XCTAssertEqual(manager.cancelPrompt, .afterPurchase)
        UserDefaults.standard.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
    }

    func testLifetimeOwnerNeverSeesSubscriptionOffers() {
        XCTAssertFalse(LifetimeCancelPolicy.canOfferSubscriptions(unlockedProductID: lifetime))
        XCTAssertFalse(LifetimeCancelPolicy.canOfferSubscriptions(unlockedProductID: HealthMdPurchaseOption.family.productID))
        XCTAssertTrue(LifetimeCancelPolicy.canOfferSubscriptions(unlockedProductID: yearly))
        XCTAssertTrue(LifetimeCancelPolicy.canOfferSubscriptions(unlockedProductID: nil))
    }

    func testLaunchSeedShowsNoticeOnceAndHidesSubscriptionOffers() {
        let defaults = UserDefaults(suiteName: "lifetime-seed-\(UUID().uuidString)")!
        let manager = PurchaseManager(keychain: FakeKeychainStore(), defaults: FakeUserDefaults())
        LifecycleHarness.retain(manager)
        manager.seedLifetimeWithRenewingSubscriptionForTesting(defaults: defaults)
        XCTAssertTrue(manager.ownsLifetime)
        XCTAssertTrue(manager.hasRenewingSubscription)
        XCTAssertFalse(manager.canOfferSubscriptions)
        XCTAssertEqual(manager.cancelPrompt, .launchNotice)
        manager.consumeCancelPrompt()
        XCTAssertNil(manager.cancelPrompt)
        UserDefaults.standard.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
    }

    func testManagerPublishesPromptAndConsumesItOnce() {
        let suite = UserDefaults.standard
        suite.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
        let manager = PurchaseManager(keychain: FakeKeychainStore(), defaults: FakeUserDefaults())
        LifecycleHarness.retain(manager)
        manager.setUnlockedProductID(lifetime)
        manager.applyRenewingSubscription(yearly)
        XCTAssertEqual(manager.cancelPrompt, .launchNotice)
        XCTAssertFalse(manager.canOfferSubscriptions)
        manager.consumeCancelPrompt()
        manager.applyRenewingSubscription(yearly)
        XCTAssertNil(manager.cancelPrompt)
        suite.removeObject(forKey: LifetimeCancelPolicy.noticeShownKey)
    }
}
