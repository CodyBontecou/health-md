import Foundation

/// Sends one prepared request and returns the HTTP status. Injected so tests never touch
/// the network.
public protocol WatchSyncHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> Int
}

public enum WatchSyncUploadOutcome: Equatable, Sendable {
    /// The receiver answered 2xx. Health.md treats only this as delivered.
    case accepted(statusCode: Int)
    /// The receiver answered something else, including a redirect, which is never followed.
    case rejected(statusCode: Int)
    /// No usable network route (Wi-Fi/cellular unavailable, host unreachable, timed out).
    case offline
    case cancelled
    case transportFailed

    public var isAccepted: Bool {
        if case .accepted = self { return true }
        return false
    }
}

public enum WatchSyncUploader {
    public static let timeout: TimeInterval = 60

    public static func makeRequest(body: Data, destination: WatchSyncDestination) -> URLRequest {
        var request = URLRequest(url: destination.endpointURL, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let authorization = destination.authorizationHeaderValue {
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
        }
        request.httpBody = body
        return request
    }

    public static func upload(
        body: Data,
        to destination: WatchSyncDestination,
        transport: any WatchSyncHTTPTransport
    ) async -> WatchSyncUploadOutcome {
        do {
            try Task.checkCancellation()
            let status = try await transport.send(makeRequest(body: body, destination: destination))
            return (200...299).contains(status) ? .accepted(statusCode: status) : .rejected(statusCode: status)
        } catch {
            return classify(error)
        }
    }

    static func classify(_ error: Error) -> WatchSyncUploadOutcome {
        if error is CancellationError { return .cancelled }
        guard let urlError = error as? URLError else { return .transportFailed }
        switch urlError.code {
        case .cancelled:
            return .cancelled
        case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost,
             .cannotConnectToHost, .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff,
             .callIsActive:
            return .offline
        default:
            return .transportFailed
        }
    }
}

/// URLSession transport: ephemeral (no cookies/cache), cellular allowed, redirects refused so
/// an upload never reaches a host the person did not configure.
public final class URLSessionWatchSyncTransport: NSObject, WatchSyncHTTPTransport, URLSessionTaskDelegate,
    @unchecked Sendable {
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.allowsCellularAccess = true
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = WatchSyncUploader.timeout
        configuration.timeoutIntervalForResource = WatchSyncUploader.timeout * 2
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()

    public override init() { super.init() }

    public func send(_ request: URLRequest) async throws -> Int {
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return http.statusCode
    }

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
