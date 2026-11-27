#if os(iOS)
import Foundation
#if HEALTHMD_SYNTHETIC_ARCHIVE_ENDPOINT_ATTENTION_OBSERVER && targetEnvironment(simulator)
import OSLog
#endif

/// Where one automation writes a date, for the Archive day rows.
enum ArchiveOutputPath: Equatable {
    /// Files under a folder root: the Health subfolder, the dated folder structure
    /// and the filename come from the profile's own output settings.
    case files(root: String, healthSubfolder: String, settings: ExportSettingsSnapshot)
    /// An HTTP destination. `line` is already `POST host/path`.
    case endpoint(line: String)
    /// Nothing more specific is known than the destination label.
    case label(String)

    /// The root alone, shown for dates with no file of their own.
    var root: String {
        switch self {
        case .files(let root, _, _): return root
        case .endpoint(let line): return line
        case .label(let label): return label
        }
    }

    /// `Vault/Health/2026-10-19.md` for written or due dates, the root otherwise.
    func display(on date: Date, status: CoverageStatus) -> String {
        guard status != .notDue, status != .paused else { return root }
        guard case .files(let root, let subfolder, let snapshot) = self,
              let relative = Self.relativeFilePath(on: date, healthSubfolder: subfolder, settings: snapshot) else {
            return root
        }
        guard !root.isEmpty else { return relative }
        return root.hasSuffix("/") ? root + relative : root + "/" + relative
    }

    /// The date's file relative to the destination folder, or nil for destinations
    /// without one (endpoints, labels, daily-note-only output).
    func relativeFilePath(on date: Date) -> String? {
        guard case .files(_, let subfolder, let snapshot) = self else { return nil }
        return Self.relativeFilePath(on: date, healthSubfolder: subfolder, settings: snapshot)
    }

    /// The exact file the automation wrote for a date under its folder root.
    func fileURL(on date: Date, rootURL: URL) -> URL? {
        relativeFilePath(on: date).map { ArchiveFileLocation.fileURL(relativePath: $0, rootURL: rootURL) }
    }

    /// The first format's file for a date, built the way the exporter builds it.
    static func relativeFilePath(
        on date: Date,
        healthSubfolder: String,
        settings snapshot: ExportSettingsSnapshot
    ) -> String? {
        guard let format = ExportProfileCardSummary.sortedFormats(snapshot.exportFormats).first,
              !snapshot.dailyNotesOnlyModeEnabled,
              let defaults = UserDefaults(suiteName: "com.healthmd.glass.archive-path") else { return nil }
        let settings = snapshot.makeAdvancedExportSettings(userDefaults: defaults)
        return ExportPathPlanner.aggregateRelativePath(
            healthSubfolder: healthSubfolder,
            settings: settings,
            date: date,
            format: format
        )
    }

    /// `POST api.example.com/health`. Scheme, credentials, query and fragment are left out.
    static func endpointLine(_ url: URL?) -> String? {
        guard let url, let host = url.host(), !host.isEmpty else { return nil }
        var path = url.path()
        if path == "/" { path = "" }
        let port = url.port.map { ":\($0)" } ?? ""
        return "POST \(host)\(port)\(path)"
    }
}

/// What an Archive day's "Open" shows, decided off the main thread.
enum ArchiveFileLocation: Equatable {
    /// The automation's own file for the date.
    case file(URL)
    /// The file is gone; its folder (or the destination root) still exists.
    case folder(URL)
    case unavailable

    /// Resolves the folder (a saved bookmark, else `fallbackRootURL`), then checks the
    /// expected file, its folder and the root. Reads the disk, so call it off the main actor.
    nonisolated static func locate(
        relativePath: String,
        bookmarkData: Data?,
        fallbackRootURL: URL?
    ) -> (location: ArchiveFileLocation, rootURL: URL?) {
        var rootURL = fallbackRootURL
        if let bookmarkData {
            var isStale = false
            rootURL = try? URL(resolvingBookmarkData: bookmarkData, options: [], relativeTo: nil, bookmarkDataIsStale: &isStale)
        }
        guard let rootURL else { return (.unavailable, nil) }
        let didAccess = rootURL.startAccessingSecurityScopedResource()
        defer { if didAccess { rootURL.stopAccessingSecurityScopedResource() } }
        let file = fileURL(relativePath: relativePath, rootURL: rootURL)
        let fileManager = FileManager.default
        // History keeps no written paths, so the expected path follows today's settings.
        // A file written before a subfolder was added sits nearer the root: try the path
        // with its leading folders dropped, one at a time, down to the file name itself.
        for candidateRelativePath in candidatePaths(for: relativePath) {
            let candidate = fileURL(relativePath: candidateRelativePath, rootURL: rootURL)
            var isDirectory: ObjCBool = false
            if fileManager.fileExists(atPath: candidate.path, isDirectory: &isDirectory), !isDirectory.boolValue {
                return (.file(candidate), rootURL)
            }
        }
        let folder = file.deletingLastPathComponent()
        if fileManager.fileExists(atPath: folder.path) { return (.folder(folder), rootURL) }
        if fileManager.fileExists(atPath: rootURL.path) { return (.folder(rootURL), rootURL) }
        return (.unavailable, rootURL)
    }

    /// `Health/Daily/2026-10-19.md`, then `Daily/2026-10-19.md`, then `2026-10-19.md`.
    nonisolated static func candidatePaths(for relativePath: String) -> [String] {
        let segments = relativePath.split(separator: "/").map(String.init).filter { !$0.isEmpty }
        guard !segments.isEmpty else { return [] }
        return segments.indices.map { segments[$0...].joined(separator: "/") }
    }

    /// `root/Health/2026-10-19.md` from the planner's slash-separated relative path.
    nonisolated static func fileURL(relativePath: String, rootURL: URL) -> URL {
        let segments = relativePath.split(separator: "/").map(String.init).filter { !$0.isEmpty }
        return segments.enumerated().reduce(rootURL) { url, item in
            url.appendingPathComponent(item.element, isDirectory: item.offset < segments.count - 1)
        }
    }
}

/// Weekly cadence facts for the day rows.
enum ArchiveWeekly {
    /// The first scheduled weekday after `date`; a weekly run covers the days before it.
    /// `isoWeekday` is 1 = Monday … 7 = Sunday, as `ExportSchedule.weekday` stores it.
    static func coveringFireDay(for date: Date, isoWeekday: Int, calendar: Calendar) -> Date? {
        let target = isoWeekday % 7 + 1
        let day = calendar.startOfDay(for: date)
        for offset in 1...7 {
            guard let candidate = calendar.date(byAdding: .day, value: offset, to: day) else { return nil }
            if calendar.component(.weekday, from: candidate) == target { return candidate }
        }
        return nil
    }

    /// The days one weekly file covers: the look-back window ending the day before it runs.
    static func coveredRange(
        for date: Date,
        isoWeekday: Int,
        lookbackDays: Int,
        calendar: Calendar
    ) -> ClosedRange<Date>? {
        guard let fire = coveringFireDay(for: date, isoWeekday: isoWeekday, calendar: calendar),
              let end = calendar.date(byAdding: .day, value: -1, to: fire),
              let start = calendar.date(byAdding: .day, value: -max(1, lookbackDays), to: fire),
              start <= end else { return nil }
        return start...end
    }

    /// Localized name of the scheduled weekday, e.g. "Sunday".
    static func weekdayName(isoWeekday: Int, calendar: Calendar) -> String {
        let symbols = calendar.weekdaySymbols
        let index = isoWeekday % 7
        return symbols.indices.contains(index) ? symbols[index] : ""
    }
}

enum ArchivePause {
    /// When the current pause began, from the ledger's schedule timeline. A pause the
    /// ledger only inferred while seeding from older history has no real date, so it
    /// returns nil rather than the seeding time.
    static func since(
        events: [CoverageScheduleEvent],
        isPaused: Bool,
        ledgerStartedAt: Date,
        didSeedFromHistory: Bool
    ) -> Date? {
        guard isPaused, let last = events.last, !last.isEnabled else { return nil }
        let inferredAtSeeding = didSeedFromHistory
            && events.count == 1
            && abs(last.date.timeIntervalSince(ledgerStartedAt)) < 120
        return inferredAtSeeding ? nil : last.date
    }
}

/// Facts behind the Needs attention copy, kept pure for tests.
enum ArchiveAttention {
    struct EndpointFailureStreak {
        fileprivate let statuses: [Int?]
        fileprivate let hasNonfailure: Bool

        var failureCount: Int { statuses.count }

        var repeatedHttpStatus: Int? {
            guard let first = statuses.first ?? nil, statuses.allSatisfy({ $0 == first }) else { return nil }
            return first
        }

        func comparison() -> (request: String, expected: String)? {
            let limit = 256
            guard failureCount <= limit else { return nil }
            var runs: [[String: Any]] = statuses.map { ["failed": true, "httpStatus": ($0 as Any?) ?? NSNull()] }
            if hasNonfailure && failureCount < limit {
                runs.append(["failed": false, "httpStatus": NSNull()])
            }
            let request: [String: Any] = ["version": 1, "runs": runs]
            let result: [String: Any] = [
                "failureCount": failureCount,
                "repeatedHttpStatus": (repeatedHttpStatus as Any?) ?? NSNull()
            ]
            guard let input = try? JSONSerialization.data(withJSONObject: request, options: .sortedKeys),
                  let output = try? JSONSerialization.data(withJSONObject: result, options: .sortedKeys) else {
                return nil
            }
            return (String(decoding: input, as: UTF8.self), String(decoding: output, as: UTF8.self))
        }
    }

    /// `HTTP 503` in a stored, status-only error description.
    static func httpStatus(in text: String?) -> Int? {
        guard let text, let range = text.range(of: #"HTTP (\d{3})"#, options: .regularExpression) else {
            return nil
        }
        return Int(text[range].dropFirst(5))
    }

    /// Only the newest failed prefix contributes, using each run's first parseable detail.
    static func endpointFailureStreak(_ runs: [ExportHistoryEntry]) -> EndpointFailureStreak {
        let statuses = runs.prefix { $0.presentationStatus == .failed }.map { run in
            run.failedDateDetails.lazy.compactMap { httpStatus(in: $0.errorDetails) }.first
        }
        return EndpointFailureStreak(statuses: statuses, hasNonfailure: statuses.count < runs.count)
    }
}

#if HEALTHMD_SYNTHETIC_ARCHIVE_ENDPOINT_ATTENTION_OBSERVER && targetEnvironment(simulator)
@MainActor
enum SyntheticArchiveEndpointAttentionObserver {
    private static let enabled = TestMode.isUITesting
        && ProcessInfo.processInfo.environment["HEALTHMD_SYNTHETIC_ARCHIVE_ENDPOINT_ATTENTION_SHADOW"] == "YES"
        && Bundle.main.bundleIdentifier == "com.codybontecou.obsidianhealth"
        && Bundle.main.url(forResource: "healthmd-archive-endpoint-attention.ios", withExtension: "js") != nil
    private static let log = Logger(subsystem: "com.healthmd", category: "ArchiveEndpointAttentionShadow")
    private static let fixture: [ExportTargetSelection: [ExportHistoryEntry]] = [
        .apiEndpoint: [
            entry(.apiEndpoint, detail: ["Synthetic timeout", "HTTP 503"], offset: 4),
            entry(.apiEndpoint, detail: ["HTTP 503"], offset: 3),
            entry(.apiEndpoint, detail: ["HTTP 500"], offset: 2, confirmed: true),
            entry(.apiEndpoint, detail: ["HTTP 404"], offset: 1),
        ],
        .agentDataGateway: [
            entry(.agentDataGateway, detail: ["HTTP 500"], offset: 2),
            entry(.agentDataGateway, detail: ["Synthetic timeout"], offset: 1),
        ],
    ]
    private static var observed: Set<ExportTargetSelection> = []
    private static var pending: [(request: String, expected: String)] = []
    private static var comparing = false

    static func runs(for target: ExportTargetSelection) -> [ExportHistoryEntry]? {
        guard enabled else { return nil }
        return fixture[target]
    }

    static func observe(_ streak: ArchiveAttention.EndpointFailureStreak, target: ExportTargetSelection) {
        guard enabled, !observed.contains(target), let frame = streak.comparison() else { return }
        observed.insert(target)
        pending.append(frame)
        if !comparing { compareNext() }
    }

    private static func compareNext() {
        guard !pending.isEmpty else { return }
        let frame = pending.removeFirst()
        comparing = true
        HMDTypeScriptRegistryHost.compareSyntheticArchiveEndpointAttention(frame.request, expected: frame.expected) { status in
            Task { @MainActor in
                log.debug("\(status, privacy: .public)")
                comparing = false
                compareNext()
            }
        }
    }

    private static func entry(
        _ target: ExportTargetSelection, detail: [String], offset: TimeInterval, confirmed: Bool = false
    ) -> ExportHistoryEntry {
        let date = Date(timeIntervalSince1970: offset)
        return ExportHistoryEntry(
            timestamp: date, source: .manual, success: false, dateRangeStart: date, dateRangeEnd: date,
            successCount: confirmed ? 1 : 0, totalCount: 2, failureReason: .apiUploadFailed,
            failedDateDetails: detail.map { FailedDateDetail(date: date, reason: .apiUploadFailed, errorDetails: $0) },
            exportTarget: target
        )
    }
}
#endif
#endif
