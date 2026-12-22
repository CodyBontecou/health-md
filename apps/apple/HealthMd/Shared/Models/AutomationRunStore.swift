import Combine
import Foundation

/// Local, per-automation Recent runs history (automation-runs-v1 "Store").
///
/// At most 20 records per automation, newest first; a record with an existing
/// `run_id` replaces it in place; deleting an automation deletes its records.
/// Device-local: never uploaded, synced or exported.
@MainActor
final class AutomationRunStore: ObservableObject {
    nonisolated deinit {}

    static let shared = AutomationRunStore()
    static let storageKey = "automationRuns.v1"
    static let maximumRunsPerAutomation = 20

    @Published private(set) var runsByAutomation: [String: [AutomationRunRecord]] = [:]

    private let userDefaults: UserDefaults

    init(userDefaults: UserDefaults = .standard) {
        self.userDefaults = userDefaults
        self.runsByAutomation = Self.load(from: userDefaults)
    }

    func runs(for automationID: String) -> [AutomationRunRecord] {
        runsByAutomation[automationID] ?? []
    }

    func put(_ record: AutomationRunRecord) {
        runsByAutomation = Self.putting(record, into: runsByAutomation)
        save()
    }

    func deleteAutomation(_ automationID: String) {
        guard runsByAutomation.removeValue(forKey: automationID) != nil else { return }
        save()
    }

    /// Pure store step, shared by the app and the contract vector tests.
    nonisolated static func putting(
        _ record: AutomationRunRecord,
        into store: [String: [AutomationRunRecord]]
    ) -> [String: [AutomationRunRecord]] {
        var runs = (store[record.automationID] ?? []).filter { $0.runID != record.runID }
        runs.append(record)
        runs.sort { lhs, rhs in
            if lhs.finishedAt != rhs.finishedAt { return lhs.finishedAt > rhs.finishedAt }
            return lhs.runID > rhs.runID
        }
        var result = store
        result[record.automationID] = Array(runs.prefix(maximumRunsPerAutomation))
        return result
    }

    // MARK: Persistence

    private func save() {
        let objects = runsByAutomation.values.flatMap { $0 }.map(\.jsonObject)
        guard let data = try? JSONSerialization.data(withJSONObject: objects, options: [.sortedKeys]) else {
            return
        }
        userDefaults.set(data, forKey: Self.storageKey)
    }

    /// Records that fail validation are dropped on read, never shown.
    private static func load(from userDefaults: UserDefaults) -> [String: [AutomationRunRecord]] {
        guard let data = userDefaults.data(forKey: storageKey),
              let objects = try? JSONSerialization.jsonObject(with: data) as? [Any] else {
            return [:]
        }
        var store: [String: [AutomationRunRecord]] = [:]
        for object in objects {
            if let record = try? AutomationRunRecord(jsonObject: object) {
                store = putting(record, into: store)
            }
        }
        return store
    }
}
