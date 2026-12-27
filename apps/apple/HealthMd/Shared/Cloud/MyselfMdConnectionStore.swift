import Combine
import Foundation
import Security

/// How much history the first run sends ("Also send history").
nonisolated enum MyselfMdHistoryRange: String, CaseIterable, Codable, Identifiable, Sendable {
    case none, month, year, everything

    var id: String { rawValue }

    /// Days before the newest owner date; nil means back to the first record.
    var lookbackDays: Int? {
        switch self {
        case .none: return 0
        case .month: return 30
        case .year: return 365
        case .everything: return nil
        }
    }
}

/// Non-secret facts about one automation's myself.md connection. The upload
/// credential itself lives only in the Keychain.
nonisolated struct MyselfMdConnectionRecord: Codable, Equatable, Sendable {
    var connectionID: String
    /// Masked email from the server, for the Account row.
    var accountLabel: String
    var connectedAt: Date
    var historyRange: MyselfMdHistoryRange
    /// Set once the first run has queued the chosen history.
    var historyQueuedAt: Date?
    /// Oldest owner date of the queued history (`MyselfMdHistory.Plan.from`).
    var historyFrom: String?
    /// Newest history owner date still to send; nil when history is done.
    var historyNext: String?
    /// Set when the server answered 401: the automation shows Signed out.
    var signedOutAt: Date?
}

/// One myself.md connection per automation (export profile), keyed by the
/// profile id. Metadata in UserDefaults; credentials in the Keychain with
/// after-first-unlock, this-device-only access so background automations can
/// upload and the credential never travels in a backup.
@MainActor
final class MyselfMdConnectionStore: ObservableObject {
    nonisolated deinit {}

    static let shared = MyselfMdConnectionStore()

    private static let recordsKey = "myselfmd.connections.v1"
    private static let deviceIDKey = "myselfmd.deviceID"
    private static let keychainService = "com.codybontecou.healthmd.myselfmd"

    @Published private(set) var records: [String: MyselfMdConnectionRecord] = [:]

    private let userDefaults: UserDefaults
    private let keychain: any KeychainStoring

    init(
        userDefaults: UserDefaults = .standard,
        keychain: (any KeychainStoring)? = nil
    ) {
        self.userDefaults = userDefaults
        self.keychain = keychain ?? MyselfMdTestServer.keychain ?? SystemKeychainStore(
            service: Self.keychainService,
            accessibility: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        )
        if let data = userDefaults.data(forKey: Self.recordsKey),
           let decoded = try? JSONDecoder().decode([String: MyselfMdConnectionRecord].self, from: data) {
            records = decoded
        }
    }

    /// Stable random id for this install (app API: "not a hardware id").
    var deviceID: String {
        if let existing = userDefaults.string(forKey: Self.deviceIDKey) { return existing }
        let created = UUID().uuidString.lowercased()
        userDefaults.set(created, forKey: Self.deviceIDKey)
        return created
    }

    func record(profileID: UUID) -> MyselfMdConnectionRecord? {
        records[Self.key(profileID)]
    }

    func credential(profileID: UUID) -> String? {
        keychain.readString(key: Self.credentialKey(profileID))
    }

    /// Connected and not known to be signed out.
    func isReady(profileID: UUID) -> Bool {
        guard let record = record(profileID: profileID) else { return false }
        return record.signedOutAt == nil && credential(profileID: profileID) != nil
    }

    func save(_ connection: MyselfMdConnection, profileID: UUID, historyRange: MyselfMdHistoryRange) throws {
        try keychain.writeStringOrThrow(key: Self.credentialKey(profileID), value: connection.uploadCredential)
        let previous = record(profileID: profileID)
        update(profileID) {
            $0 = MyselfMdConnectionRecord(
                connectionID: connection.connectionID,
                accountLabel: connection.status.account.email ?? connection.status.account.displayName ?? "",
                connectedAt: Date(),
                historyRange: previous?.historyRange ?? historyRange,
                historyQueuedAt: previous?.historyQueuedAt,
                historyFrom: previous?.historyFrom,
                historyNext: previous?.historyNext,
                signedOutAt: nil
            )
        }
    }

    func setHistoryRange(_ range: MyselfMdHistoryRange, profileID: UUID) {
        update(profileID) { $0?.historyRange = range }
    }

    /// Queues the chosen history once: later runs only advance it.
    func startHistory(_ plan: MyselfMdHistory.Plan?, profileID: UUID, at date: Date = Date()) {
        update(profileID) { record in
            guard record?.historyQueuedAt == nil else { return }
            record?.historyQueuedAt = date
            record?.historyFrom = plan?.from
            record?.historyNext = plan?.next
        }
    }

    /// Moves the history cursor after a day was sent (nil: history is done).
    func advanceHistory(to next: String?, profileID: UUID) {
        update(profileID) { $0?.historyNext = next }
    }

    /// Ends history at a day myself.md refused as older than the plan keeps:
    /// history now covers only the days after it, and nothing older is queued.
    func endHistory(before refusedDay: String, calendar: Calendar, profileID: UUID) {
        update(profileID) { record in
            record?.historyNext = nil
            let after = MyselfMdHistory.adding(1, to: refusedDay, calendar: calendar)
            if let from = record?.historyFrom, after > from { record?.historyFrom = after }
        }
    }

    func markSignedOut(profileID: UUID, at date: Date = Date()) {
        update(profileID) { record in
            if record?.signedOutAt == nil { record?.signedOutAt = date }
        }
    }

    /// Forgets the connection on this device. Stored data stays on myself.md.
    func remove(profileID: UUID) {
        keychain.remove(key: Self.credentialKey(profileID))
        update(profileID) { $0 = nil }
    }

    private func update(_ profileID: UUID, _ change: (inout MyselfMdConnectionRecord?) -> Void) {
        var value = records[Self.key(profileID)]
        change(&value)
        records[Self.key(profileID)] = value
        if let data = try? JSONEncoder().encode(records) {
            userDefaults.set(data, forKey: Self.recordsKey)
        }
    }

    private static func key(_ profileID: UUID) -> String { profileID.uuidString.lowercased() }
    private static func credentialKey(_ profileID: UUID) -> String { "credential.\(key(profileID))" }
}
