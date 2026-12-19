import Foundation
import HealthMdWatchSync
import WatchConnectivity

extension Notification.Name {
    static let watchSyncDestinationChanged = Notification.Name("HealthMd.watchSyncDestinationChanged")
}

/// Receives the API destination the iPhone sends with "Send to Apple Watch". Only used for
/// setup: syncing never talks to the iPhone.
final class WatchSyncConnectivity: NSObject, WCSessionDelegate {
    static let shared = WatchSyncConnectivity()

    private let credentials: any WatchSyncCredentialStoring

    init(credentials: any WatchSyncCredentialStoring = KeychainWatchSyncCredentialStore()) {
        self.credentials = credentials
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}

    func session(
        _ session: WCSession,
        didReceiveMessage message: [String: Any],
        replyHandler: @escaping ([String: Any]) -> Void
    ) {
        guard WatchSyncDestinationTransfer.isTransfer(message) else { return }
        replyHandler(apply(message))
    }

    func apply(_ message: [String: Any]) -> [String: Any] {
        guard let request = WatchSyncDestinationTransfer.request(from: message) else {
            return WatchSyncDestinationTransfer.reply(.rejected, reason: "invalid_destination")
        }
        do {
            switch request {
            case .set(let settings):
                try credentials.save(settings)
                notifyChanged()
                return WatchSyncDestinationTransfer.reply(.saved)
            case .clear:
                try credentials.remove()
                notifyChanged()
                return WatchSyncDestinationTransfer.reply(.cleared)
            }
        } catch WatchSyncCredentialError.locked {
            return WatchSyncDestinationTransfer.reply(.rejected, reason: "watch_locked")
        } catch {
            return WatchSyncDestinationTransfer.reply(.rejected, reason: "keychain_error")
        }
    }

    private func notifyChanged() {
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .watchSyncDestinationChanged, object: nil)
        }
    }
}
