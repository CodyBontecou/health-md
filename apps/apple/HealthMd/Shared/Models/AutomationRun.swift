import Foundation

// MARK: - healthmd.automation_run v1
//
// Health-free display history behind each automation's Recent runs list.
// Contract: packages/contracts/proposals/automation-runs-v1/contract.md.
// Android implements the same rules against the same vectors; keep both in
// step with `reference.py`.

enum AutomationRunTrigger: String, CaseIterable, Sendable {
    case scheduled, manual
    /// An automation tool: iOS Shortcuts (Android: broadcast intents).
    case automationApp = "automation_app"
}

enum AutomationRunDestination: String, CaseIterable, Sendable {
    case myselfMd = "myself_md"
    case agentDataGateway = "agent_data_gateway"
    case localFolder = "local_folder"
    case connectedMac = "connected_mac"
    case apiEndpoint = "api_endpoint"
    case googleDrive = "google_drive"
}

enum AutomationRunOutcome: String, CaseIterable, Sendable {
    case sent, partial
    case storageFull = "storage_full"
    case signedOut = "signed_out"
    case consentRequired = "consent_required"
    case historyLimit = "history_limit"
    case failed
    case nothingToSend = "nothing_to_send"

    var fix: AutomationRunFix {
        switch self {
        case .sent, .nothingToSend: return .none
        case .partial, .failed: return .retry
        case .signedOut: return .signIn
        case .storageFull: return .manageStorage
        case .consentRequired: return .askGuardian
        case .historyLimit: return .openAppsAndStorage
        }
    }

    /// Outcomes where myself.md stopped the run; they occur only for that destination.
    var isMyselfMdStop: Bool {
        switch self {
        case .signedOut, .consentRequired, .storageFull, .historyLimit: return true
        case .sent, .partial, .failed, .nothingToSend: return false
        }
    }
}

enum AutomationRunFix: String, CaseIterable, Sendable {
    case none, retry
    case signIn = "sign_in"
    case manageStorage = "manage_storage"
    case askGuardian = "ask_guardian"
    case openAppsAndStorage = "open_apps_and_storage"
}

/// One artifact's upload result, in upload order.
enum AutomationRunArtifactResult: String, CaseIterable, Sendable {
    case accepted, unauthorized
    case consentRequired = "consent_required"
    case quotaExceeded = "quota_exceeded"
    case historyLimit = "history_limit"
    case rejected, failed
    case notAttempted = "not_attempted"
}

struct AutomationRunArtifact: Equatable, Sendable {
    let ownerDate: String
    let result: AutomationRunArtifactResult
}

enum AutomationRunError: Error, Equatable {
    case invalid(String)
}

/// The derived part of a record: everything that follows from the per-artifact results.
struct AutomationRunSummary: Equatable, Sendable {
    static let maximumListedUnsentDates = 31

    let outcome: AutomationRunOutcome
    let sentDayCount: Int
    let firstSentDate: String?
    let lastSentDate: String?
    let unsentDates: [String]
    let unsentDayCount: Int

    var fix: AutomationRunFix { outcome.fix }

    /// Contract rules: a date is sent only when every artifact for it was
    /// accepted; outcome is the first matching rule.
    static func classify(_ artifacts: [AutomationRunArtifact]) throws -> AutomationRunSummary {
        var resultsByDate: [String: [AutomationRunArtifactResult]] = [:]
        for artifact in artifacts {
            try AutomationRunRecord.checkOwnerDate(artifact.ownerDate)
            resultsByDate[artifact.ownerDate, default: []].append(artifact.result)
        }
        let sent = resultsByDate
            .filter { $0.value.allSatisfy { $0 == .accepted } }
            .keys.sorted()
        let sentSet = Set(sent)
        let unsent = resultsByDate.keys.filter { !sentSet.contains($0) }.sorted()
        let results = artifacts.map(\.result)

        let outcome: AutomationRunOutcome
        if resultsByDate.isEmpty {
            outcome = .nothingToSend
        } else if results.contains(.unauthorized) {
            outcome = .signedOut
        } else if results.contains(.consentRequired) {
            outcome = .consentRequired
        } else if results.contains(.quotaExceeded) {
            outcome = .storageFull
        } else if results.contains(.historyLimit) {
            outcome = .historyLimit
        } else if unsent.isEmpty {
            outcome = .sent
        } else if !sent.isEmpty {
            outcome = .partial
        } else {
            outcome = .failed
        }

        return AutomationRunSummary(
            outcome: outcome,
            sentDayCount: sent.count,
            firstSentDate: sent.first,
            lastSentDate: sent.last,
            unsentDates: Array(unsent.prefix(maximumListedUnsentDates)),
            unsentDayCount: unsent.count
        )
    }
}

struct AutomationRunRecord: Equatable, Identifiable, Sendable {
    static let schema = "healthmd.automation_run"
    static let schemaVersion = 1

    let runID: String
    let automationID: String
    let trigger: AutomationRunTrigger
    let destination: AutomationRunDestination
    /// Whole seconds, UTC.
    let finishedAt: Date
    let summary: AutomationRunSummary
    /// Number of metrics the automation selected: a setting, never a value.
    let metricCount: Int

    var id: String { runID }
    var outcome: AutomationRunOutcome { summary.outcome }
    var fix: AutomationRunFix { summary.fix }

    init(
        runID: String,
        automationID: String,
        trigger: AutomationRunTrigger,
        destination: AutomationRunDestination,
        finishedAt: Date,
        metricCount: Int,
        artifacts: [AutomationRunArtifact]
    ) throws {
        try self.init(
            runID: runID,
            automationID: automationID,
            trigger: trigger,
            destination: destination,
            finishedAt: finishedAt,
            metricCount: metricCount,
            summary: AutomationRunSummary.classify(artifacts)
        )
    }

    init(
        runID: String,
        automationID: String,
        trigger: AutomationRunTrigger,
        destination: AutomationRunDestination,
        finishedAt: Date,
        metricCount: Int,
        summary: AutomationRunSummary
    ) throws {
        self.runID = runID
        self.automationID = automationID
        self.trigger = trigger
        self.destination = destination
        self.finishedAt = Date(timeIntervalSince1970: finishedAt.timeIntervalSince1970.rounded(.down))
        self.metricCount = metricCount
        self.summary = summary
        try validate()
    }

    // MARK: Validation (contract "Record" and "Outcome and fix")

    private static let idCharacters = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-"
    )

    static func checkID(_ value: String, _ field: String) throws {
        guard (1...64).contains(value.unicodeScalars.count),
              value.unicodeScalars.allSatisfy({ idCharacters.contains($0) }) else {
            throw AutomationRunError.invalid(field)
        }
    }

    static func checkOwnerDate(_ value: String) throws {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard value.utf8.count == 10, parts.count == 3,
              parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              value.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == "-") }),
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else {
            throw AutomationRunError.invalid("owner date")
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let components = DateComponents(year: year, month: month, day: day)
        guard components.isValidDate(in: calendar) else {
            throw AutomationRunError.invalid("owner date")
        }
    }

    func validate() throws {
        try Self.checkID(runID, "run_id")
        try Self.checkID(automationID, "automation_id")
        let s = summary
        if outcome.isMyselfMdStop && destination != .myselfMd {
            throw AutomationRunError.invalid("Health.md Cloud outcome on another destination")
        }
        guard s.sentDayCount >= 0, s.unsentDayCount >= 0, metricCount >= 0 else {
            throw AutomationRunError.invalid("count")
        }
        if s.sentDayCount == 0 {
            guard s.firstSentDate == nil, s.lastSentDate == nil else {
                throw AutomationRunError.invalid("sent dates without sent days")
            }
        } else {
            guard let first = s.firstSentDate, let last = s.lastSentDate else {
                throw AutomationRunError.invalid("sent range")
            }
            try Self.checkOwnerDate(first)
            try Self.checkOwnerDate(last)
            guard first <= last, s.sentDayCount != 1 || first == last else {
                throw AutomationRunError.invalid("sent range")
            }
        }
        guard s.unsentDates.count <= AutomationRunSummary.maximumListedUnsentDates else {
            throw AutomationRunError.invalid("unsent_dates")
        }
        for day in s.unsentDates { try Self.checkOwnerDate(day) }
        guard s.unsentDates == Array(Set(s.unsentDates)).sorted(),
              s.unsentDates.count <= s.unsentDayCount,
              s.unsentDayCount == 0 || !s.unsentDates.isEmpty else {
            throw AutomationRunError.invalid("unsent_dates order")
        }
        let sent = s.sentDayCount, unsent = s.unsentDayCount
        let countsMatch: Bool
        switch outcome {
        case .nothingToSend: countsMatch = sent + unsent == 0
        case .sent: countsMatch = unsent == 0 && sent > 0
        case .partial: countsMatch = sent > 0 && unsent > 0
        case .failed: countsMatch = sent == 0 && unsent > 0
        case .signedOut, .consentRequired, .storageFull, .historyLimit: countsMatch = unsent > 0
        }
        guard countsMatch else { throw AutomationRunError.invalid("outcome does not match counts") }
    }

    // MARK: JSON (strict types; unknown keys ignored)

    private static let instantFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter
    }()

    init(jsonObject: Any) throws {
        guard let object = jsonObject as? [String: Any] else { throw AutomationRunError.invalid("object") }

        func string(_ key: String) throws -> String {
            guard let value = object[key] as? String, !Self.isNumber(object[key]) else {
                throw AutomationRunError.invalid(key)
            }
            return value
        }
        func optionalString(_ key: String) throws -> String? {
            guard object.keys.contains(key) else { throw AutomationRunError.invalid(key) }
            if object[key] is NSNull { return nil }
            return try string(key)
        }
        func integer(_ key: String) throws -> Int {
            guard let number = object[key] as? NSNumber, Self.isInteger(number) else {
                throw AutomationRunError.invalid(key)
            }
            return number.intValue
        }

        guard try string("schema") == Self.schema, try integer("schema_version") == Self.schemaVersion else {
            throw AutomationRunError.invalid("schema")
        }
        guard let trigger = AutomationRunTrigger(rawValue: try string("trigger")) else {
            throw AutomationRunError.invalid("trigger")
        }
        guard let destination = AutomationRunDestination(rawValue: try string("destination")) else {
            throw AutomationRunError.invalid("destination")
        }
        let finished = try string("finished_at")
        guard finished.utf8.count == 20, finished.hasSuffix("Z"),
              let finishedAt = Self.instantFormatter.date(from: finished) else {
            throw AutomationRunError.invalid("finished_at")
        }
        guard let outcome = AutomationRunOutcome(rawValue: try string("outcome")),
              try string("fix") == outcome.fix.rawValue else {
            throw AutomationRunError.invalid("outcome/fix")
        }
        guard let unsentDates = object["unsent_dates"] as? [Any] else {
            throw AutomationRunError.invalid("unsent_dates")
        }
        let listed = try unsentDates.map { value -> String in
            guard let day = value as? String, !Self.isNumber(value) else {
                throw AutomationRunError.invalid("unsent_dates")
            }
            return day
        }
        try self.init(
            runID: try string("run_id"),
            automationID: try string("automation_id"),
            trigger: trigger,
            destination: destination,
            finishedAt: finishedAt,
            metricCount: try integer("metric_count"),
            summary: AutomationRunSummary(
                outcome: outcome,
                sentDayCount: try integer("sent_day_count"),
                firstSentDate: try optionalString("first_sent_date"),
                lastSentDate: try optionalString("last_sent_date"),
                unsentDates: listed,
                unsentDayCount: try integer("unsent_day_count")
            )
        )
    }

    var jsonObject: [String: Any] {
        [
            "schema": Self.schema,
            "schema_version": Self.schemaVersion,
            "run_id": runID,
            "automation_id": automationID,
            "trigger": trigger.rawValue,
            "destination": destination.rawValue,
            "finished_at": Self.instantFormatter.string(from: finishedAt),
            "outcome": outcome.rawValue,
            "fix": fix.rawValue,
            "sent_day_count": summary.sentDayCount,
            "first_sent_date": summary.firstSentDate ?? NSNull(),
            "last_sent_date": summary.lastSentDate ?? NSNull(),
            "unsent_dates": summary.unsentDates,
            "unsent_day_count": summary.unsentDayCount,
            "metric_count": metricCount,
        ]
    }

    private static func isNumber(_ value: Any?) -> Bool { value is NSNumber }

    /// True for JSON integers only: rejects booleans and numbers written with a fraction.
    private static func isInteger(_ number: NSNumber) -> Bool {
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return false }
        return !CFNumberIsFloatType(number)
    }
}

// MARK: - Row title

/// What a Recent runs row says first. Views localize it; the English reference
/// strings are in the contract's "Row copy" table.
enum AutomationRunTitle: Equatable, Sendable {
    case sent(days: Int)
    case partial(sent: Int, total: Int)
    case storageFull
    case signedOut
    case consentRequired
    case historyLimit
    case failed
    case nothingToSend

    init(_ record: AutomationRunRecord) {
        let summary = record.summary
        switch record.outcome {
        case .sent: self = .sent(days: summary.sentDayCount)
        case .partial: self = .partial(sent: summary.sentDayCount, total: summary.sentDayCount + summary.unsentDayCount)
        case .storageFull: self = .storageFull
        case .signedOut: self = .signedOut
        case .consentRequired: self = .consentRequired
        case .historyLimit: self = .historyLimit
        case .failed: self = .failed
        case .nothingToSend: self = .nothingToSend
        }
    }

    /// English reference text from the contract, for tests and logs. Not for display.
    var englishReference: String {
        switch self {
        case .sent(let days): return days == 1 ? "Sent 1 day" : "Sent \(days) days"
        case .partial(let sent, let total): return "Sent \(sent) of \(total) days"
        case .storageFull: return "Storage full"
        case .signedOut: return "Signed out of Health.md Cloud"
        case .consentRequired: return "Waiting for a parent or guardian"
        case .historyLimit: return "Older than your history limit"
        case .failed: return "Didn't send"
        case .nothingToSend: return "Nothing new to send"
        }
    }
}
