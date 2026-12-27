#if os(iOS)
import Combine
import CryptoKit
import Foundation
import os
import Security

// MARK: - Clinic connections report to the cloud
//
// myself.md `docs/cloud/clinic-connections.md`: a phone that its owner ALREADY connected to the
// cloud reports its clinic daily connection (`PUT /v1/connection/clinics`) so the web Clinics page
// and the owner's assistants can show it. Owner decision 2026-12-26: never prompt a clinic patient
// to connect for this; a phone with no cloud connection reports nothing. Only connection details
// are reported, never health values, grants, consents or clinic credentials.

/// One reported clinic. Every field is always written (`null` where allowed), in the exact
/// server schema; nothing else.
struct ClinicCloudReportEntry: Codable, Equatable {
    var clinicID: String
    var clinicName: String
    var endpointHost: String
    var joinedOn: String
    var data: [String]
    var sendAt: String
    var sharing: String
    var freshDataOnRequest: Bool
    var lastSentHour: String?
    var graceEndsOn: String?
    var returnURL: String?

    enum CodingKeys: String, CodingKey {
        case clinicID = "clinic_id", clinicName = "clinic_name", endpointHost = "endpoint_host"
        case joinedOn = "joined_on", data, sendAt = "send_at", sharing
        case freshDataOnRequest = "fresh_data_on_request", lastSentHour = "last_sent_hour"
        case graceEndsOn = "grace_ends_on", returnURL = "return_url"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(clinicID, forKey: .clinicID)
        try c.encode(clinicName, forKey: .clinicName)
        try c.encode(endpointHost, forKey: .endpointHost)
        try c.encode(joinedOn, forKey: .joinedOn)
        try c.encode(data, forKey: .data)
        try c.encode(sendAt, forKey: .sendAt)
        try c.encode(sharing, forKey: .sharing)
        try c.encode(freshDataOnRequest, forKey: .freshDataOnRequest)
        // Explicit nulls: the server requires every field.
        if let lastSentHour { try c.encode(lastSentHour, forKey: .lastSentHour) } else { try c.encodeNil(forKey: .lastSentHour) }
        if let graceEndsOn { try c.encode(graceEndsOn, forKey: .graceEndsOn) } else { try c.encodeNil(forKey: .graceEndsOn) }
        if let returnURL { try c.encode(returnURL, forKey: .returnURL) } else { try c.encodeNil(forKey: .returnURL) }
    }
}

/// What the phone knows about an active clinic daily connection.
struct ClinicCloudReportInput: Equatable {
    var clinicID: String
    var clinicName: String
    var endpointHost: String
    var joinedAt: Date
    /// What the phone sends now, in policy order (after types the patient turned off).
    var data: [ClinicPolicyDataType]
    var sendHour: Int
    var sendMinute: Int
    var sharingOn: Bool
    var freshDataOnRequest: Bool
    var lastSentAt: Date?
    var returnURL: String?
}

enum ClinicCloudReport {
    static let maxClinics = 8
    static let maxBodyBytes = 16 * 1_024

    /// The report entry, or nil when a value can't meet the server's rules (then nothing is
    /// reported rather than a body the server would refuse).
    static func entry(_ input: ClinicCloudReportInput, timeZone: TimeZone = .current) -> ClinicCloudReportEntry? {
        let name = String(input.clinicName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let host = input.endpointHost.lowercased()
        var seen = Set<ClinicPolicyDataType>()
        let data = input.data.filter { seen.insert($0).inserted }
        guard input.clinicID.range(of: #"^[A-Za-z0-9_-]{1,64}$"#, options: .regularExpression) != nil,
              !name.isEmpty, !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }),
              isDNSName(host), (1...6).contains(data.count),
              (0..<24).contains(input.sendHour), (0..<60).contains(input.sendMinute)
        else { return nil }
        return ClinicCloudReportEntry(
            clinicID: input.clinicID, clinicName: name, endpointHost: host,
            joinedOn: day(input.joinedAt, timeZone: timeZone),
            data: data.map(\.rawValue),
            sendAt: String(format: "%02d:%02d", input.sendHour, input.sendMinute),
            sharing: input.sharingOn ? "on" : "paused",
            freshDataOnRequest: input.freshDataOnRequest,
            lastSentHour: input.lastSentAt.map(utcHour),
            graceEndsOn: nil,
            returnURL: input.returnURL.flatMap(returnHref))
    }

    /// The last active entry while the patient is still a member but the grant has lapsed (for
    /// example offline for days): nothing is sent, so sharing is paused; the clinic stays listed.
    static func pausedEntry(_ last: ClinicCloudReportEntry) -> ClinicCloudReportEntry {
        var entry = last
        entry.sharing = "paused"
        entry.freshDataOnRequest = false
        entry.graceEndsOn = nil
        return entry
    }

    /// The last active entry while the clinic's grace runs: sending stopped, so sharing is paused.
    static func graceEntry(_ last: ClinicCloudReportEntry, graceEndsAt: Date,
                           timeZone: TimeZone = .current) -> ClinicCloudReportEntry {
        var entry = last
        entry.sharing = "paused"
        entry.freshDataOnRequest = false
        entry.graceEndsOn = day(graceEndsAt, timeZone: timeZone)
        return entry
    }

    /// `{"clinics":[…]}` with sorted keys (stable bytes, so an unchanged list is not resent);
    /// nil when it would break the count or size limit.
    static func body(_ entries: [ClinicCloudReportEntry]) -> Data? {
        guard entries.count <= maxClinics, Set(entries.map(\.clinicID)).count == entries.count else { return nil }
        struct Body: Encodable { let clinics: [ClinicCloudReportEntry] }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(Body(clinics: entries)), data.count <= maxBodyBytes else { return nil }
        return data
    }

    /// The policy's return link as WHATWG `new URL(value).href` writes it: the clinic endpoint
    /// rules' canonical form already is (lowercase host, no default port, "/" for an empty path,
    /// no characters `href` would escape). Hosts `URL` would read as IPv4 are left out.
    static func returnHref(_ raw: String) -> String? {
        guard raw.count <= 512, let canonical = ClinicExportAuthorization.canonicalClinicEndpoint(raw),
              let host = URLComponents(string: canonical)?.host,
              let last = host.split(separator: ".").last,
              !last.allSatisfy(\.isNumber), !last.lowercased().hasPrefix("0x") else { return nil }
        return canonical
    }

    static func isDNSName(_ host: String) -> Bool {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        return host.count <= 253 && labels.count >= 2
            && host.range(of: #"^[a-z0-9.-]+$"#, options: .regularExpression) != nil
            && labels.allSatisfy { !$0.isEmpty && $0.count <= 63 && !$0.hasPrefix("-") && !$0.hasSuffix("-") }
    }

    static func day(_ date: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// The start of the UTC hour: hour precision only.
    static func utcHour(_ date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let p = calendar.dateComponents([.year, .month, .day, .hour], from: date)
        return String(format: "%04d-%02d-%02dT%02d:00:00Z", p.year ?? 0, p.month ?? 0, p.day ?? 0, p.hour ?? 0)
    }
}

/// Sends the report to one cloud connection of this phone. Connections are per automation, so
/// the oldest ready connection carries the list (the web would otherwise show the clinic once
/// per automation); any other connection that reported before is cleared with an empty list.
@MainActor
final class ClinicCloudReporter {
    static let shared = ClinicCloudReporter()

    /// What this phone last got answered per connection (keyed by connection id and connect time,
    /// so a reconnect, which drops the server's report, starts fresh). Digests only.
    struct ConnectionState: Codable, Equatable {
        var storedDigest: String?
        var storedNonEmpty = false
        var refusedDigest: String?
        var wrongApp = false
        /// The empty list after a leave reached this connection (cleared once all have it).
        var clearedAfterLeave: Bool?
    }

    typealias Send = @MainActor (_ body: Data, _ credential: String) async throws -> MyselfMdAPIClient.ClinicReportAnswer

    static let stateKey = "clinicCloudReport.connections.v1"
    static let lastEntryKey = "clinicCloudReport.lastActiveEntry"
    /// Set when the patient leaves (or the clinic ends it): the empty list goes out once to
    /// every connection, even one this phone has no record of reporting to.
    static let clearPendingKey = "clinicCloudReport.clearPending"
    static let hadMembershipKey = "clinicCloudReport.hadMembership"
    private static let emptyBody = ClinicCloudReport.body([])!

    private let store: MyselfMdConnectionStore
    private let defaults: UserDefaults
    private let keychain: any KeychainStoring
    private let send: Send
    private let isEnabled: @MainActor () -> Bool
    private let clinicStatus: @MainActor () -> ClinicSponsorshipStatus
    private let freshDataOnRequest: @MainActor () -> Bool
    private let retryDelays: [Duration]
    private let sleep: @Sendable (Duration) async throws -> Void
    private var managedProfile: (@MainActor () -> (data: [ClinicPolicyDataType], hour: Int, minute: Int)?)?
    private var observations: Set<AnyCancellable> = []
    private var debounce: Task<Void, Never>?
    private var running = false
    private var rerun = false
    private let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "ClinicCloudReport")

    init(store: MyselfMdConnectionStore? = nil,
         defaults: UserDefaults = .standard,
         keychain: (any KeychainStoring)? = nil,
         send: Send? = nil,
         isEnabled: (@MainActor () -> Bool)? = nil,
         clinicStatus: (@MainActor () -> ClinicSponsorshipStatus)? = nil,
         freshDataOnRequest: (@MainActor () -> Bool)? = nil,
         retryDelays: [Duration] = [.seconds(2), .seconds(10), .seconds(30)],
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        let store = store ?? .shared
        self.store = store
        self.defaults = defaults
        self.keychain = keychain ?? MyselfMdTestServer.keychain ?? SystemKeychainStore(
            service: "com.codybontecou.healthmd.clinic-cloud-report",
            accessibility: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
        let api = MyselfMdAPIClient(session: MyselfMdTestServer.session ?? .shared)
        self.send = send ?? { body, credential in try await api.reportClinics(body: body, credential: credential) }
        self.isEnabled = isEnabled ?? { ClinicAccessFeature.isEnabled }
        self.clinicStatus = clinicStatus ?? { ClinicSponsorshipManager.shared.status }
        self.freshDataOnRequest = freshDataOnRequest ?? { ClinicSyncDoorbellManager.shared.state == .enabled }
        self.retryDelays = retryDelays
        self.sleep = sleep
    }

    /// Wires the live triggers: connecting or leaving the cloud, clinic status (joining, sharing,
    /// policy, each send, the clinic ending it) and the fresh-data setting. Managed profile edits
    /// call `setNeedsReport()` themselves.
    func start(managedProfile: @escaping @MainActor () -> (data: [ClinicPolicyDataType], hour: Int, minute: Int)?) {
        self.managedProfile = managedProfile
        guard observations.isEmpty, isEnabled() else { return }
        store.$records.dropFirst().sink { [weak self] _ in self?.setNeedsReport() }.store(in: &observations)
        ClinicSponsorshipManager.shared.$status.dropFirst().removeDuplicates()
            .sink { [weak self] _ in self?.setNeedsReport() }.store(in: &observations)
        ClinicSyncDoorbellManager.shared.$state.dropFirst().removeDuplicates()
            .sink { [weak self] _ in self?.setNeedsReport() }.store(in: &observations)
        setNeedsReport()
    }

    /// Coalesces bursts of changes into one report a moment later. Only the wait is cancelled: a
    /// report already running finishes (its retries included) and runs once more if needed.
    func setNeedsReport() {
        guard isEnabled() else { return }
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            // Unstructured, so a later debounce cancel never reaches the running report.
            Task { [weak self] in await self?.report() }
        }
    }

    /// The list this phone reports now, or nil when it can't tell (storage unavailable).
    func currentEntries(timeZone: TimeZone = .current) -> [ClinicCloudReportEntry]? {
        let status = clinicStatus()
        guard !status.storageUnavailable else { return nil }
        let member = status.active || status.hasMembership
        if defaults.bool(forKey: Self.hadMembershipKey) != member {
            defaults.set(member, forKey: Self.hadMembershipKey)
            if !member { defaults.set(true, forKey: Self.clearPendingKey) } // left or ended
        }
        if status.active, let policy = status.policy, let name = status.clinicName,
           let host = status.endpointHost, let joined = status.joinedAt {
            let profile = managedProfile?()
            let input = ClinicCloudReportInput(
                clinicID: policy.clinicID, clinicName: name, endpointHost: host, joinedAt: joined,
                data: profile?.data ?? policy.data,
                sendHour: profile?.hour ?? policy.sendHour, sendMinute: profile?.minute ?? policy.sendMinute,
                sharingOn: status.sharingAuthorized,
                freshDataOnRequest: policy.refreshRequests && freshDataOnRequest(),
                lastSentAt: status.lastSentAt, returnURL: policy.returnURL)
            guard let entry = ClinicCloudReport.entry(input, timeZone: timeZone) else { return [] }
            saveLastEntry(entry)
            return [entry]
        }
        if let end = status.graceEndsAt, let last = lastEntry(), last.clinicName == status.graceClinicName.map({
            String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80)).trimmingCharacters(in: .whitespacesAndNewlines)
        }) {
            return [ClinicCloudReport.graceEntry(last, graceEndsAt: end, timeZone: timeZone)]
        }
        // Still a member with a lapsed grant: keep the clinic listed as paused, not an empty list.
        if !status.active, status.hasMembership {
            return lastEntry().map { [ClinicCloudReport.pausedEntry($0)] } ?? []
        }
        if !status.active { keychain.remove(key: Self.lastEntryKey) }
        return []
    }

    /// Sends the current list where it changed. Never sends when the phone has no ready cloud
    /// connection, and never prompts.
    func report() async {
        guard isEnabled() else { return }
        if running { rerun = true; return }
        running = true
        defer { running = false }
        repeat {
            rerun = false
            await reportOnce()
        } while rerun
    }

    private func reportOnce() async {
        let connections = readyConnections()
        guard !connections.isEmpty, let entries = currentEntries(), let body = ClinicCloudReport.body(entries) else { return }
        var states = loadStates()
        // After a leave the empty list goes out once everywhere, whatever this phone remembers.
        let clearing = entries.isEmpty && defaults.bool(forKey: Self.clearPendingKey)
        var cleared = true
        for (index, connection) in connections.enumerated() {
            let carries = index == 0
            let desired = carries ? body : Self.emptyBody
            var state = states[connection.key] ?? ConnectionState()
            let digest = Self.digest(desired)
            let forced = clearing && !state.wrongApp && state.clearedAfterLeave != true
            if !forced {
                // Nothing to clear where nothing was reported.
                if (!carries || entries.isEmpty) && !state.storedNonEmpty && state.storedDigest == nil { continue }
                if state.wrongApp || state.storedDigest == digest || state.refusedDigest == digest { continue }
            }
            guard let answer = await sendWithRetry(desired, credential: connection.credential) else {
                if forced { cleared = false }
                continue
            }
            switch answer {
            case .stored:
                state.storedDigest = digest
                state.storedNonEmpty = carries && !entries.isEmpty
                state.refusedDigest = nil
                if forced { state.clearedAfterLeave = true }
            case .refused(let status, let message):
                state.refusedDigest = digest
                if forced { state.clearedAfterLeave = true }
                logger.error("Clinic report refused (\(status)): \(message ?? "", privacy: .private)")
            case .signedOut:
                // A reconnect starts fresh on the server; forget what this connection stored.
                store.markSignedOut(profileID: connection.profileID)
                state = ConnectionState()
            case .wrongApp:
                state.wrongApp = true
            }
            states[connection.key] = state
            saveStates(states)
        }
        if clearing, cleared {
            defaults.removeObject(forKey: Self.clearPendingKey)
            for key in states.keys { states[key]?.clearedAfterLeave = nil }
            saveStates(states)
        }
    }

    /// Retries a network failure (or an unexpected status) with the same body; nil when it
    /// still failed: the next trigger tries again.
    private func sendWithRetry(_ body: Data, credential: String) async -> MyselfMdAPIClient.ClinicReportAnswer? {
        var delays = retryDelays[...]
        while true {
            do {
                return try await send(body, credential)
            } catch {
                guard let delay = delays.popFirst(), (try? await sleep(delay)) != nil, !Task.isCancelled else { return nil }
            }
        }
    }

    private struct ReadyConnection {
        let profileID: UUID
        let key: String
        let credential: String
        let connectedAt: Date
        let connectionID: String
    }

    private func readyConnections() -> [ReadyConnection] {
        store.records.compactMap { key, record -> ReadyConnection? in
            guard let profileID = UUID(uuidString: key), store.isReady(profileID: profileID),
                  let credential = store.credential(profileID: profileID) else { return nil }
            return ReadyConnection(profileID: profileID,
                                   key: "\(record.connectionID)@\(Int64(record.connectedAt.timeIntervalSince1970 * 1_000))",
                                   credential: credential, connectedAt: record.connectedAt,
                                   connectionID: record.connectionID)
        }
        .sorted { ($0.connectedAt, $0.connectionID) < ($1.connectedAt, $1.connectionID) }
    }

    private func loadStates() -> [String: ConnectionState] {
        defaults.data(forKey: Self.stateKey)
            .flatMap { try? JSONDecoder().decode([String: ConnectionState].self, from: $0) } ?? [:]
    }

    private func saveStates(_ states: [String: ConnectionState]) {
        // Only connections this phone still has. A connection that is not ready right now (signed
        // out, history still loading) keeps its state until its record is actually removed.
        let live = Set(store.records.map { "\($0.value.connectionID)@\(Int64($0.value.connectedAt.timeIntervalSince1970 * 1_000))" })
        let kept = states.filter { live.contains($0.key) }
        if let data = try? JSONEncoder().encode(kept) { defaults.set(data, forKey: Self.stateKey) }
    }

    /// The last active entry, kept (Keychain, this device only) so the grace report can still
    /// name the clinic after the session forgot its policy.
    private func lastEntry() -> ClinicCloudReportEntry? {
        keychain.readString(key: Self.lastEntryKey)
            .flatMap { try? JSONDecoder().decode(ClinicCloudReportEntry.self, from: Data($0.utf8)) }
    }

    private func saveLastEntry(_ entry: ClinicCloudReportEntry) {
        guard entry != lastEntry(), let data = try? JSONEncoder().encode(entry),
              let text = String(data: data, encoding: .utf8) else { return }
        keychain.writeString(key: Self.lastEntryKey, value: text)
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
#endif
