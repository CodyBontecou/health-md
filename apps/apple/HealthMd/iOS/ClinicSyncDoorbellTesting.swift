#if DEBUG && os(iOS)
import CryptoKit
import Foundation

/// Debug UI-test only (`-UITEST_CLINIC`): the clinic refresh-request doorbell without APNs, the
/// wake service or a clinic endpoint. The synthetic send waits briefly, then ends as
/// `-UITEST_CLINIC_SYNC_TAP` says (`sent` or `failed`). Release builds do not contain it.
extension ClinicSyncDoorbellManager {
    static func syntheticForUITesting() -> ClinicSyncDoorbellManager {
        let suite = "uitest.clinic-sync-doorbell"
        let defaults = UserDefaults(suiteName: suite) ?? .standard
        defaults.removePersistentDomain(forName: suite)
        return ClinicSyncDoorbellManager(
            store: SyntheticDoorbellStore(), worker: SyntheticWakeService(), messenger: SyntheticClinicMessenger(),
            defaults: defaults,
            deviceToken: { "uitest-device-token" },
            requestNotificationAuthorization: { true },
            registerForPushNotifications: {},
            runClinicExport: { _ in
                try? await Task.sleep(for: .milliseconds(1_500))
                return TestMode.clinicSyncTapResult == "failed"
                    ? .failed(String(localized: "You’re offline. Health.md tries again by itself when you’re back online."))
                    : .sent
            },
            postResult: { _ in },
            observeClinicStatus: true)
    }

    /// `-UITEST_CLINIC left`: the patient allowed refresh requests, left the clinic, and then a
    /// request the clinic sent before the leave is tapped. Nothing may be sent (no Sending screen).
    func simulateRequestTappedAfterLeavingForUITesting() async {
        await enable()
        let wakeID = heldWakeID
        try? await ClinicSponsorshipManager.shared.disconnect()
        if let wakeID { await handleSyncRequestTap(wakeID: wakeID) }
    }

    /// Acts as if the patient allowed refresh requests and then tapped one.
    func simulateTappedRequestForUITesting() async {
        await enable()
        guard let wakeID = heldWakeID else { return }
        await handleSyncRequestTap(wakeID: wakeID)
    }
}

private final class SyntheticDoorbellStore: ClinicSyncDoorbellStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var doorbell: ClinicSyncDoorbell?
    func load() -> ClinicSyncDoorbell? { lock.lock(); defer { lock.unlock() }; return doorbell }
    func save(_ doorbell: ClinicSyncDoorbell) -> Bool { lock.lock(); self.doorbell = doorbell; lock.unlock(); return true }
    func clear() { lock.lock(); doorbell = nil; lock.unlock() }
}

private struct SyntheticWakeService: ClinicSyncWakeServing {
    func registerDelegatedSync(verificationHash: SHA256.Digest, existingWakeID: String?) async throws -> String {
        existingWakeID ?? "uitest-wake"
    }
    func unregister(wakeID: String) async throws {}
}

private struct SyntheticClinicMessenger: ClinicSyncControlSending {
    @MainActor func send(_ body: Data, endpoint: URL) async throws {}
}
#endif
