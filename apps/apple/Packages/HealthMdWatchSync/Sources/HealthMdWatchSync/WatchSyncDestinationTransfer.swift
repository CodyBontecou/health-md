import Foundation

/// The WatchConnectivity message the iPhone sends to give the Watch its API destination.
/// It is sent only with `sendMessage` (the Watch app must be open and reachable), so the
/// token is never queued in `transferUserInfo` or kept in the application context.
public enum WatchSyncDestinationTransfer {
    public static let kindKey = "healthmd.watchSync.kind"
    public static let setKind = "destination.set.v1"
    public static let clearKind = "destination.clear.v1"
    static let endpointKey = "endpoint"
    static let tokenKey = "token"

    public static let replyStatusKey = "healthmd.watchSync.status"
    public static let replyReasonKey = "healthmd.watchSync.reason"

    public enum Request: Equatable, Sendable {
        case set(WatchSyncDestinationSettings)
        case clear
    }

    public enum ReplyStatus: String, Sendable {
        case saved
        case cleared
        case rejected
    }

    public static func message(for request: Request) -> [String: Any] {
        switch request {
        case .set(let settings):
            return [kindKey: setKind, endpointKey: settings.endpoint, tokenKey: settings.token]
        case .clear:
            return [kindKey: clearKind]
        }
    }

    /// `nil` for messages that are not destination transfers, or that carry an endpoint
    /// the Watch would refuse to use.
    public static func request(from message: [String: Any]) -> Request? {
        switch message[kindKey] as? String {
        case setKind:
            guard let endpoint = message[endpointKey] as? String,
                  let token = message[tokenKey] as? String else { return nil }
            let settings = WatchSyncDestinationSettings(endpoint: endpoint, token: token)
            guard WatchSyncDestination(settings: settings) != nil else { return nil }
            return .set(settings)
        case clearKind:
            return .clear
        default:
            return nil
        }
    }

    public static func isTransfer(_ message: [String: Any]) -> Bool {
        message[kindKey] is String
    }

    public static func reply(_ status: ReplyStatus, reason: String? = nil) -> [String: Any] {
        var reply: [String: Any] = [replyStatusKey: status.rawValue]
        if let reason { reply[replyReasonKey] = reason }
        return reply
    }

    public static func replyStatus(from reply: [String: Any]) -> ReplyStatus? {
        (reply[replyStatusKey] as? String).flatMap(ReplyStatus.init(rawValue:))
    }
}
