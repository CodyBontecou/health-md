import CryptoKit
import Foundation

/// The endpoint and token as the person entered them (on the Watch or sent from iPhone).
/// Kept together in one Keychain item; never logged or written to UserDefaults.
public struct WatchSyncDestinationSettings: Codable, Equatable, Sendable {
    public var endpoint: String
    public var token: String

    public init(endpoint: String, token: String) {
        self.endpoint = endpoint
        self.token = token
    }
}

/// A validated, immutable destination for one upload. Rules match the iPhone
/// `APIExportSettings` so the same endpoint/token behave the same on both devices.
public struct WatchSyncDestination: Equatable, Sendable {
    public let endpointURL: URL
    public let authorizationHeaderValue: String?

    public enum EndpointProblem: Equatable, Sendable {
        case invalid
        /// Plain `http` to an internet host, which App Transport Security blocks.
        case cleartextToInternetHost
    }

    public init?(settings: WatchSyncDestinationSettings) {
        guard Self.endpointProblem(for: settings.endpoint) == nil,
              let url = Self.parsedEndpointURL(from: settings.endpoint) else { return nil }
        endpointURL = url
        authorizationHeaderValue = Self.authorizationHeaderValue(fromToken: settings.token)
    }

    public static func endpointProblem(for rawValue: String) -> EndpointProblem? {
        guard let url = parsedEndpointURL(from: rawValue),
              let scheme = url.scheme?.lowercased(),
              let host = url.host else {
            return .invalid
        }
        if scheme == "http", !allowsCleartext(toHost: host) {
            return .cleartextToInternetHost
        }
        return nil
    }

    /// Loopback, IP literals, unqualified names and `.local`: the hosts ATS lets reach over
    /// plain HTTP without an exception.
    public static func allowsCleartext(toHost rawHost: String) -> Bool {
        let host = rawHost.lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard !host.isEmpty else { return false }
        if host == "localhost" || host.hasSuffix(".local") || !host.contains(".") { return true }
        if host.contains(":") { return true }
        let octets = host.split(separator: ".", omittingEmptySubsequences: false)
        return octets.count == 4 && octets.allSatisfy { UInt8($0) != nil }
    }

    /// Plain tokens become `Bearer <token>`; values already starting with `Bearer ` or
    /// `Basic ` are sent as entered.
    public static func authorizationHeaderValue(fromToken token: String) -> String? {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.localizedCaseInsensitiveContains("Bearer ") || trimmed.localizedCaseInsensitiveContains("Basic ") {
            return trimmed
        }
        return "Bearer \(trimmed)"
    }

    /// Scheme, host, port and path only: user info, query and fragment can hold secrets.
    public var redactedDescription: String {
        guard var components = URLComponents(url: endpointURL, resolvingAgainstBaseURL: false) else {
            return endpointURL.host ?? "API endpoint"
        }
        components.user = nil
        components.password = nil
        components.query = nil
        components.fragment = nil
        return components.url?.absoluteString ?? endpointURL.host ?? "API endpoint"
    }

    public var displayName: String {
        endpointURL.host.flatMap { $0.isEmpty ? nil : $0 } ?? redactedDescription
    }

    /// Local-only evidence that a frozen request still targets the same URL and credential.
    /// The per-request nonce avoids a stable identifier; this is not encryption.
    public func fingerprint(nonce: UUID) -> String {
        let values = [nonce.uuidString, endpointURL.absoluteString, authorizationHeaderValue ?? ""]
        let data = Data(values.map { "\($0.utf8.count):\($0)" }.joined().utf8)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func parsedEndpointURL(from rawValue: String) -> URL? {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              ["https", "http"].contains(scheme),
              url.host?.isEmpty == false else {
            return nil
        }
        return url
    }
}
