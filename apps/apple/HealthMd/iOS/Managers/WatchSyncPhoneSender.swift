#if os(iOS)
import Combine
import Foundation
import HealthMdWatchSync
import WatchConnectivity

/// Sends an API endpoint and token to Health.md on Apple Watch for its manual API Sync.
/// Setup only: the Watch uploads on its own afterwards and never needs the iPhone to sync.
/// Uses `sendMessage` alone, so the token is never queued or left in the application context.
@MainActor
final class WatchSyncPhoneSender: NSObject, ObservableObject {
    static let shared = WatchSyncPhoneSender()

    enum Outcome: Equatable {
        case sent
        case watchAppNotInstalled
        /// The Watch app is not open, or the Watch is out of range.
        case watchUnreachable
        case watchLocked
        case rejected
        case failed
    }

    @Published private(set) var isWatchAppInstalled = false

    private override init() { super.init() }

    func activate() {
        if let simulated = TestMode.simulatedWatchAppInstalled {
            isWatchAppInstalled = simulated
            return
        }
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.delegate == nil { session.delegate = self }
        if session.activationState == .activated {
            refresh(session)
        } else {
            session.activate()
        }
    }

    func send(endpoint: String, token: String) async -> Outcome {
        guard WCSession.isSupported() else { return .watchAppNotInstalled }
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else {
            return .watchAppNotInstalled
        }
        guard session.isReachable else { return .watchUnreachable }
        let message = WatchSyncDestinationTransfer.message(
            for: .set(WatchSyncDestinationSettings(endpoint: endpoint, token: token))
        )
        return await withCheckedContinuation { continuation in
            session.sendMessage(message, replyHandler: { reply in
                let outcome: Outcome
                switch WatchSyncDestinationTransfer.replyStatus(from: reply) {
                case .saved, .cleared:
                    outcome = .sent
                case .rejected:
                    outcome = reply[WatchSyncDestinationTransfer.replyReasonKey] as? String == "watch_locked"
                        ? .watchLocked : .rejected
                case nil:
                    outcome = .failed
                }
                continuation.resume(returning: outcome)
            }, errorHandler: { error in
                let code = (error as? WCError)?.code
                continuation.resume(returning: code == .notReachable ? .watchUnreachable : .failed)
            })
        }
    }

    private nonisolated func refresh(_ session: WCSession) {
        let installed = session.activationState == .activated && session.isPaired && session.isWatchAppInstalled
        Task { @MainActor in self.isWatchAppInstalled = installed }
    }
}

extension WatchSyncPhoneSender: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?
    ) {
        refresh(session)
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        refresh(session)
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }
}
#endif
