import Foundation

/// An upload that was prepared but not accepted. Retries send `body` byte-for-byte, and
/// only to the destination `destinationFingerprint` proves it was frozen for.
public struct WatchSyncPendingRequest: Codable, Equatable, Sendable {
    public let id: UUID
    public let createdAt: Date
    public let dateRangeStart: String
    public let dateRangeEnd: String
    public let recordCount: Int
    public let failedDateCount: Int
    public let destinationNonce: UUID
    public let destinationFingerprint: String
    /// Scheme/host/path only, for display.
    public let redactedEndpoint: String
    public let body: Data
    /// Dates that have a record in `body`; a new sync replaces this request only if it has all of them.
    public let recordDates: [String]
    public var attemptCount: Int
    /// The receiver accepted it but the journal could not be cleared; never resend.
    public var delivered: Bool
    public var lastAttemptAt: Date?

    public init(
        id: UUID = UUID(),
        createdAt: Date,
        envelope: WatchSyncEnvelopeBuilder.Envelope,
        destination: WatchSyncDestination,
        nonce: UUID = UUID()
    ) {
        self.id = id
        self.createdAt = createdAt
        dateRangeStart = envelope.dateRangeStart
        dateRangeEnd = envelope.dateRangeEnd
        recordCount = envelope.recordCount
        failedDateCount = envelope.failedDateCount
        destinationNonce = nonce
        destinationFingerprint = destination.fingerprint(nonce: nonce)
        redactedEndpoint = destination.redactedDescription
        body = envelope.body
        recordDates = envelope.recordDates
        attemptCount = 0
        delivered = false
        lastAttemptAt = nil
    }

    public func targets(_ destination: WatchSyncDestination) -> Bool {
        destination.fingerprint(nonce: destinationNonce) == destinationFingerprint
    }
}

public protocol WatchSyncJournaling: Sendable {
    func load() throws -> WatchSyncPendingRequest?
    func save(_ request: WatchSyncPendingRequest) throws
    func clear() throws
}

/// One pending request in the app's own container, written atomically with complete file
/// protection (unreadable while the Watch is locked). Never in the shared app group.
public struct FileWatchSyncJournal: WatchSyncJournaling {
    let fileURL: URL

    public init(directory: URL) {
        fileURL = directory.appendingPathComponent("watch-sync-pending-v1.json")
    }

    public static func applicationSupport() throws -> FileWatchSyncJournal {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        let directory = base.appendingPathComponent("WatchSync", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var mutable = directory
        try? mutable.setResourceValues(values)
        return FileWatchSyncJournal(directory: directory)
    }

    public func load() throws -> WatchSyncPendingRequest? {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return nil }
        let data = try Data(contentsOf: fileURL)
        return try JSONDecoder().decode(WatchSyncPendingRequest.self, from: data)
    }

    public func save(_ request: WatchSyncPendingRequest) throws {
        let data = try JSONEncoder().encode(request)
        #if os(macOS)
        try data.write(to: fileURL, options: [.atomic])
        #else
        try data.write(to: fileURL, options: [.atomic, .completeFileProtection])
        #endif
    }

    public func clear() throws {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        try FileManager.default.removeItem(at: fileURL)
    }
}

public final class InMemoryWatchSyncJournal: WatchSyncJournaling, @unchecked Sendable {
    private let lock = NSLock()
    private var request: WatchSyncPendingRequest?
    public var saveError: Error?
    public var clearError: Error?

    public init(_ request: WatchSyncPendingRequest? = nil) { self.request = request }

    public func load() throws -> WatchSyncPendingRequest? {
        lock.lock(); defer { lock.unlock() }
        return request
    }

    public func save(_ request: WatchSyncPendingRequest) throws {
        lock.lock(); defer { lock.unlock() }
        if let saveError { throw saveError }
        self.request = request
    }

    public func clear() throws {
        lock.lock(); defer { lock.unlock() }
        if let clearError { throw clearError }
        request = nil
    }
}
