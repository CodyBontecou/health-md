import Foundation
import Security

public enum WatchSyncCredentialError: Error, Equatable {
    /// The Keychain is unavailable while the Watch is locked.
    case locked
    case unexpected(OSStatus)
    case corrupt
}

public protocol WatchSyncCredentialStoring: Sendable {
    func load() throws -> WatchSyncDestinationSettings?
    func save(_ settings: WatchSyncDestinationSettings) throws
    func remove() throws
}

/// Keeps the endpoint and token in one Keychain item on this device only
/// (`WhenUnlockedThisDeviceOnly`: never synced or backed up, unreadable while locked).
public struct KeychainWatchSyncCredentialStore: WatchSyncCredentialStoring {
    let service: String
    let account: String

    public init(service: String = "com.codybontecou.obsidianhealth.watchSync", account: String = "destination.v1") {
        self.service = service
        self.account = account
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    public func load() throws -> WatchSyncDestinationSettings? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        switch status {
        case errSecSuccess:
            guard let data = item as? Data,
                  let settings = try? JSONDecoder().decode(WatchSyncDestinationSettings.self, from: data) else {
                throw WatchSyncCredentialError.corrupt
            }
            return settings
        case errSecItemNotFound:
            return nil
        case errSecInteractionNotAllowed:
            throw WatchSyncCredentialError.locked
        default:
            throw WatchSyncCredentialError.unexpected(status)
        }
    }

    public func save(_ settings: WatchSyncDestinationSettings) throws {
        let data = try JSONEncoder().encode(settings)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = baseQuery
            add.merge(attributes) { _, new in new }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        try check(status)
        guard try load() == settings else { throw WatchSyncCredentialError.corrupt }
    }

    public func remove() throws {
        let status = SecItemDelete(baseQuery as CFDictionary)
        if status == errSecItemNotFound { return }
        try check(status)
    }

    private func check(_ status: OSStatus) throws {
        switch status {
        case errSecSuccess: return
        case errSecInteractionNotAllowed: throw WatchSyncCredentialError.locked
        default: throw WatchSyncCredentialError.unexpected(status)
        }
    }
}

/// In-memory store for tests and previews.
public final class InMemoryWatchSyncCredentialStore: WatchSyncCredentialStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var settings: WatchSyncDestinationSettings?
    public var loadError: WatchSyncCredentialError?

    public init(_ settings: WatchSyncDestinationSettings? = nil) {
        self.settings = settings
    }

    public func load() throws -> WatchSyncDestinationSettings? {
        lock.lock(); defer { lock.unlock() }
        if let loadError { throw loadError }
        return settings
    }

    public func save(_ settings: WatchSyncDestinationSettings) throws {
        lock.lock(); defer { lock.unlock() }
        self.settings = settings
    }

    public func remove() throws {
        lock.lock(); defer { lock.unlock() }
        settings = nil
    }
}
