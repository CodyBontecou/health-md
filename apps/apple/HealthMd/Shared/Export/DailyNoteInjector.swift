//
//  DailyNoteInjector.swift
//  Health.md
//
//  Injects health metrics into an existing daily note. By default writes only
//  to YAML frontmatter, leaving the body untouched. When
//  `settings.injectMarkdownSections` is on, also writes the markdown export's
//  body sections (Sleep, Activity, …), replacing app-managed sections in place
//  while preserving the user's preamble and any user-added sections.
//
//  Which metrics are injected is driven entirely by MetricSelectionState —
//  no separate field selection needed.
//

import Foundation
import HealthMdCoreRust
#if DEBUG && os(macOS) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
import HealthMdJavaScriptHost
#endif

// MARK: - Daily Note Injector

struct DailyNoteInjector {
    /// Private remote staging hook. Captures an alternate Night patch before source data is released.
    @MainActor final class ScopedNightPatches {
        var patches: [Date: String] = [:]
    }
    @TaskLocal static var scopedNightPatches: ScopedNightPatches?

    #if DEBUG && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
    nonisolated struct ScopedPatchComparison: Sendable {
        enum Outcome: Equatable, Sendable { case matched, mismatch, unavailable }

        struct Input: Encodable, Sendable {
            struct Property: Encodable, Sendable {
                let key: String
                let text: String
            }

            let profile: String
            let recordJson: String
            let properties: [Property]
            let selectedProperties: [String]
            let markdownBody: String
            let injectSections: Bool
        }

        let prepare: @Sendable (Input) async throws -> String
        let record: @Sendable (Outcome) -> Void

        init(
            prepare: @escaping @Sendable (Input) async throws -> String = ScopedPatchComparison.prepareWithHost,
            record: @escaping @Sendable (Outcome) -> Void
        ) {
            self.prepare = prepare
            self.record = record
        }

        func compare(
            native: String, recordJSON: String, bases: String, markdown: String,
            keys: [String], injectSections: Bool
        ) async {
            guard let properties = MarkdownMerger.scopedPatchProperties(in: bases) else {
                record(.unavailable)
                return
            }
            let input = Input(
                profile: "apple-v11", recordJson: recordJSON,
                properties: properties.map { .init(key: $0.key, text: $0.text) }, selectedProperties: keys,
                markdownBody: MarkdownMerger.splitFrontmatter(from: markdown)?.body ?? markdown,
                injectSections: injectSections
            )
            guard let candidate = try? await prepare(input) else {
                record(.unavailable)
                return
            }
            record(candidate.utf8.elementsEqual(native.utf8) ? .matched : .mismatch)
        }

        private static func prepareWithHost(_ input: Input) async throws -> String {
            #if os(macOS)
            try HealthMdAppleScopedNotePatchHost.prepare(.init(
                profile: .v11, recordJSON: input.recordJson,
                properties: input.properties.map { .init(key: $0.key, text: $0.text) },
                selectedProperties: input.selectedProperties, markdownBody: input.markdownBody,
                injectSections: input.injectSections
            ))
            #else
            try await AppleSyntheticScopedNotePatchHost.prepare(input)
            #endif
        }
    }

    @TaskLocal static var scopedPatchComparison: ScopedPatchComparison?
    #endif

    #if DEBUG && os(macOS) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
    nonisolated struct ScopedMergeComparison: Sendable {
        let merge: @Sendable (HealthMdAppleScopedNoteMergeHost.Input) throws -> String
        let record: @Sendable (ScopedPatchComparison.Outcome) -> Void

        init(
            merge: @escaping @Sendable (HealthMdAppleScopedNoteMergeHost.Input) throws -> String =
                HealthMdAppleScopedNoteMergeHost.merge,
            record: @escaping @Sendable (ScopedPatchComparison.Outcome) -> Void
        ) {
            self.merge = merge
            self.record = record
        }

        func compare(
            native: String, profile: HealthMdAppleScopedNoteMergeHost.Input.Profile, existing: String,
            patch: String, injectSections: Bool
        ) {
            guard let candidate = try? merge(.init(
                profile: profile, existing: existing, patch: patch, injectSections: injectSections
            )) else {
                record(.unavailable)
                return
            }
            record(candidate.utf8.elementsEqual(native.utf8) ? .matched : .mismatch)
        }
    }

    @TaskLocal static var scopedMergeComparison: ScopedMergeComparison?
    #endif

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
    nonisolated struct LocalScopedMergeObservation: Sendable {
        let profile: String
        let existing: String
        let patch: String
        let injectSections: Bool
        let native: String

        func render() async throws -> String {
            try await AppleSyntheticScopedNoteMergeHost.merge(
                profile: profile, existing: existing, patch: patch, injectSections: injectSections
            )
        }
    }

    nonisolated struct LocalScopedMergeComparison: Sendable {
        var merge: @Sendable (LocalScopedMergeObservation) async throws -> String = { try await $0.render() }
        let record: @Sendable (ScopedPatchComparison.Outcome) -> Void
    }

    @MainActor private final class LocalScopedMergeCapture {
        var observation: LocalScopedMergeObservation?
    }

    @TaskLocal static var localScopedMergeComparison: LocalScopedMergeComparison?
    @TaskLocal private static var localScopedMergeCapture: LocalScopedMergeCapture?

    /// Compare one completed write using the same baseline that the native owner merged.
    static func compareSyntheticScopedWrite(
        _ write: () throws -> InjectionResult
    ) async rethrows -> InjectionResult {
        guard TestMode.isUnitTesting, let comparison = localScopedMergeComparison else { return try write() }
        let capture = LocalScopedMergeCapture()
        let result = try $localScopedMergeCapture.withValue(capture, operation: write)
        guard case .updated = result, let observation = capture.observation else { return result }
        let candidate = try? await comparison.merge(observation)
        if let candidate {
            comparison.record(candidate.utf8.elementsEqual(observation.native.utf8) ? .matched : .mismatch)
        } else {
            comparison.record(.unavailable)
        }
        return result
    }
    #endif

    // MARK: - Injection Result

    enum InjectionResult {
        case updated(path: String)
        case skipped(reason: String)
        case failed(Error)
    }

    struct InjectionPreview {
        let filename: String
        let path: String
        let content: String
    }

    enum InjectionPreviewBase: Equatable {
        /// Merge into the note content that already exists on disk.
        case existingContent(String)
        /// Preview the exact content created when Daily Note Injection starts from an empty note.
        case emptyDocument
    }

    enum InjectionPreviewResult {
        case preview(InjectionPreview)
        case skipped(reason: String)
    }

    fileprivate struct InjectionContent {
        let frontmatter: String
        let body: String
        let isWakeDateCapture: Bool
        let nightCaptureJSON: (() throws -> String)?

        init(frontmatter: String, body: String, isWakeDateCapture: Bool = false,
             nightCaptureJSON: (() throws -> String)? = nil) {
            self.frontmatter = frontmatter
            self.body = body
            self.isWakeDateCapture = isWakeDateCapture
            self.nightCaptureJSON = nightCaptureJSON
        }
    }

    /// A projection of an accepted successor plan, never a relabelling of the
    /// user's whole note. Construction requires the native renderer's authority.
    nonisolated struct PreparedContent: Equatable, Sendable {
        let ownerDate: Date
        let relativePath: String
        let identity: AppleExportOperationIdentity
        let pin: AppleExportEnginePin
        fileprivate let context: ExportTimeContext
        fileprivate let settings: DailyNoteInjectionSnapshot
        fileprivate let frontmatter: String
        fileprivate let body: String
        var directPatch: String { frontmatter + body }
    }

    /// Private journal payload: accepted output plus the exact predecessor digest.
    /// Callers must protect and quota the encoded bytes with their owning job spool.
    nonisolated struct DurableWrite: Codable, Equatable, Sendable {
        let version: Int
        let ownerDate: Date
        let relativePath: String
        let identity: AppleExportOperationIdentity
        let pin: AppleExportEnginePin
        let destinationBinding: AppleVaultDestinationBinding
        let beforeSHA256: String?
        let contentSHA256: String?
        let content: Data?
    }

    static func capturedSettings(_ prepared: PreparedContent) -> DailyNoteInjectionSnapshot { prepared.settings }

    static func validateDurableWrite(_ write: DurableWrite, pin: AppleExportEnginePin,
        identity: AppleExportOperationIdentity, settings capturedSettings: DailyNoteInjectionSnapshot,
        binding: AppleVaultDestinationBinding, allowedOwnerDates: Set<String>) throws {
        guard let zone = TimeZone(identifier: pin.calendarTimeZoneIdentifier) else { throw CocoaError(.fileReadCorruptFile) }
        let owner = HealthKitDailyOwnershipMetadata.ownerDate(for: write.ownerDate,
            calendarTimeZoneIdentifier: pin.calendarTimeZoneIdentifier)
        let settings = DailyNoteInjectionSettings()
        capturedSettings.apply(to: settings)
        guard write.version == 1, settings.enabled,
              write.pin == pin, pin.hasExplicitWakeDateContracts,
              write.identity == identity, identity.calendarTimeZoneIdentifier == pin.calendarTimeZoneIdentifier,
              write.destinationBinding == binding, allowedOwnerDates.contains(owner),
              write.relativePath == ExportPathPlanner.dailyNoteRelativePath(settings: settings,
                date: write.ownerDate, timeZone: zone),
              write.beforeSHA256.map(AppleExportEnginePin.isLowercaseSHA256) ?? true else {
            throw CocoaError(.fileReadCorruptFile)
        }
        _ = try ExportPathPlanner.canonicalPortablePathKey(write.relativePath)
        guard let content = write.content else {
            guard !settings.createIfMissing, write.beforeSHA256 == nil, write.contentSHA256 == nil else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return
        }
        guard content.count <= 8 * 1024 * 1024,
              NativeExportArtifact.sha256(of: content) == write.contentSHA256,
              let text = String(data: content, encoding: .utf8),
              let properties = MarkdownMerger.frontmatterProperties(named: [captureKey], in: text), properties.count == 1,
              let quoted = properties.first?.split(separator: ":", maxSplits: 1).last else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let encoded = Data(quoted.trimmingCharacters(in: .whitespacesAndNewlines).utf8)
        let scalar = try JSONDecoder().decode(String.self, from: encoded)
        guard let envelope = try JSONSerialization.jsonObject(with: Data(scalar.utf8)) as? [String: Any],
              let recordJSON = envelope["record_json"] as? String,
              let record = try JSONSerialization.jsonObject(with: Data(recordJSON.utf8)) as? [String: Any],
              record["date"] as? String == owner,
              (record["time_context"] as? [String: String])?["calendar_timezone"] == pin.calendarTimeZoneIdentifier else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // The common validator checks version/profile, duplicate capture authority,
        // inactive tombstones, native clocks and incompatible complete-export roles.
        _ = try HealthMdCoreService().mergeScopedNote(profile: .appleHealthDataV11,
            existing: text, patch: text, injectSections: settings.injectMarkdownSections)
    }

    private static func preparedContent(_ prepared: PreparedContent) -> InjectionContent {
        InjectionContent(frontmatter: prepared.frontmatter, body: prepared.body, isWakeDateCapture: true)
    }

    static func mergePrepared(_ prepared: PreparedContent, existing: String) throws -> String {
        let settings = DailyNoteInjectionSettings()
        prepared.settings.apply(to: settings)
        return try mergedContent(existing: existing, injectionContent: preparedContent(prepared), settings: settings)
    }

    static func createsMissingNote(_ prepared: PreparedContent) -> Bool { prepared.settings.createIfMissing }

    @discardableResult
    static func injectPrepared(_ prepared: PreparedContent, into vaultURL: URL,
        fileSystem: FileSystemAccessing = SystemFileSystem(),
        fileCoordinator: FileCoordinating = PassthroughFileCoordinator(),
        destinationBinding: AppleVaultDestinationBinding? = nil,
        beforeCommit: (@Sendable () throws -> Void)? = nil,
        afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil
    ) -> InjectionResult {
        guard let zone = TimeZone(identifier: prepared.context.calendarTimeZoneIdentifier) else {
            return .failed(AppleLooseDailyExportPlannerError.rustPlanningFailed)
        }
        let settings = DailyNoteInjectionSettings()
        prepared.settings.apply(to: settings)
        return commitContent(preparedContent(prepared), date: prepared.ownerDate, into: vaultURL,
            settings: settings, calendarTimeZone: zone, fileSystem: fileSystem, fileCoordinator: fileCoordinator,
            destinationBinding: destinationBinding, beforeCommit: beforeCommit,
            afterValidationBeforeRename: afterValidationBeforeRename)
    }

    private static let captureKey = "healthmd_daily_injection_v1"
    private static let captureKindKey = "healthmd_injection_kind"

    static func prepareWakeDateContent(
        healthData: HealthData,
        operation: AppleLooseDailyPlannedOperation,
        settingsSnapshot: ExportSettingsSnapshot
    ) async throws -> PreparedContent {
        let context = try settingsSnapshot.validatedSleepCaptureContext()
        guard context.sleepDayAttribution == .morningEnds,
              healthData.timeContext.sleepDayAttribution == .morningEnds,
              healthData.timeContext.calendarTimeZoneIdentifier == context.calendarTimeZoneIdentifier,
              operation.authority == .rust, operation.pin == settingsSnapshot.appleExportEnginePin,
              operation.pin.hasExplicitWakeDateContracts else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        func text(_ format: ExportFormat) throws -> String {
            let artifacts = operation.artifacts.filter { $0.kind == .daily && $0.format == format }
            guard artifacts.count == 1 else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
            let data: Data
            switch artifacts[0].artifact.content {
            case .inline(let bytes): data = bytes
            case .file(let file):
                try file.validateIntegrity()
                data = try Data(contentsOf: file.url)
            }
            guard let result = String(data: data, encoding: .utf8) else { throw ExportError.markdownMergeRejected }
            return result
        }
        let json = try text(.json)
        guard let record = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              record["type"] as? String == "health-data",
              record["schema_profile"] as? String == "apple-v11",
              record["healthkit_record_archive"] == nil,
              record["schema_version"] as? Int == 11,
              let clock = record["time_context"] as? [String: String],
              clock == ["calendar_timezone": context.calendarTimeZoneIdentifier, "timestamp_timezone": "UTC",
                "sleep_day_attribution": "morning_ends", "sleep_owner_day_rule": "session_end_date",
                "sleep_interval_clipping": "none"],
              record["date"] as? String == HealthKitDailyOwnershipMetadata.ownerDate(
                for: healthData.date, calendarTimeZoneIdentifier: context.calendarTimeZoneIdentifier) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let settings = settingsSnapshot.makeAdvancedExportSettings()
        let frontmatter = settings.formatCustomization.frontmatterConfig
        let keys = frontmatterKeys(enabledIn: settings.metricSelection)
            .filter { frontmatter.isFieldEnabled($0) }
            .map { resolvedOutputKey(originalKey: $0, fmConfig: frontmatter) }
        guard !keys.contains(captureKey), !keys.contains(captureKindKey), Set(keys).count == keys.count else {
            throw ExportError.frontmatterKeyConflict
        }
        let bases = try text(.obsidianBases)
        let markdown = try text(.markdown)
        let injectSections = settings.dailyNoteInjection.injectMarkdownSections
        let patch = try HealthMdCoreService().prepareScopedNote(profile: .appleHealthDataV11,
            recordJSON: json, bases: bases, markdown: markdown,
            selectedProperties: keys, injectSections: injectSections)
        #if DEBUG && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON && (os(macOS) || (os(iOS) && targetEnvironment(simulator)))
        if TestMode.isUnitTesting {
            await scopedPatchComparison?.compare(native: patch, recordJSON: json, bases: bases, markdown: markdown,
                keys: keys, injectSections: injectSections)
        }
        #endif
        guard let parts = MarkdownMerger.splitFrontmatter(from: patch) else { throw ExportError.markdownMergeRejected }
        let path = ExportPathPlanner.dailyNoteRelativePath(settings: settings.dailyNoteInjection,
            date: healthData.date, timeZone: context.timeZone)
        _ = try ExportPathPlanner.canonicalPortablePathKey(path)
        return PreparedContent(ownerDate: healthData.date, relativePath: path, identity: operation.identity, pin: operation.pin,
            context: healthData.timeContext, settings: settingsSnapshot.dailyNoteInjection,
            frontmatter: parts.frontmatter, body: parts.body)
    }

    static func prepareDirectNightPatch(healthData: HealthData, settings: DailyNoteInjectionSettings,
        customization: FormatCustomization, metricSelection: MetricSelectionState) throws -> String? {
        guard healthData.timeContext.sleepDayAttribution == .nightBegins,
              let content = try buildInjectionContent(healthData: healthData, settings: settings,
                customization: customization, metricSelection: metricSelection),
              let makeRecord = content.nightCaptureJSON else { return nil }
        let annotation = "---\n" + (try scopedCaptureProperties(json: makeRecord())) + "---\n"
        guard case .merged(let frontmatter) = MarkdownMerger.mergeFrontmatterOutcome(
            existing: content.frontmatter, new: annotation) else { throw ExportError.markdownMergeRejected }
        return frontmatter + content.body
    }

    private static func scopedCaptureProperties(json: String) throws -> String {
        let envelope = try JSONSerialization.data(withJSONObject: [
            "kind": "healthmd_daily_capture", "version": 1, "record_json": json
        ], options: [.sortedKeys, .withoutEscapingSlashes])
        let quoted = try JSONEncoder().encode(String(decoding: envelope, as: UTF8.self))
        return "\(captureKindKey): daily_capture_v1\n\(captureKey): "
            + String(decoding: quoted, as: UTF8.self) + "\n"
    }

    private static func resolvedContent(
        healthData: HealthData, settings: DailyNoteInjectionSettings,
        customization: FormatCustomization, metricSelection: MetricSelectionState,
        prepared: PreparedContent?
    ) throws -> InjectionContent? {
        if healthData.timeContext.sleepDayAttribution == .morningEnds {
            guard let prepared, prepared.ownerDate == healthData.date,
                  prepared.context == healthData.timeContext,
                  prepared.settings == .from(settings) else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return preparedContent(prepared)
        }
        guard prepared == nil else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        let content = try buildInjectionContent(healthData: healthData, settings: settings,
            customization: customization, metricSelection: metricSelection)
        if let collector = scopedNightPatches, let content, let makeRecord = content.nightCaptureJSON {
            let annotation = "---\n" + (try scopedCaptureProperties(json: makeRecord())) + "---\n"
            guard case .merged(let frontmatter) = MarkdownMerger.mergeFrontmatterOutcome(
                existing: content.frontmatter, new: annotation) else { throw ExportError.markdownMergeRejected }
            collector.patches[healthData.date] = frontmatter + content.body
        }
        return content
    }

    // MARK: - Public API

    /// Inject health metrics for the enabled metrics into a daily note.
    ///
    /// Which metrics are injected is determined by `metricSelection` — the same
    /// selection the user configures in Health Metrics settings.
    @discardableResult
    static func inject(
        healthData: HealthData,
        into vaultURL: URL,
        settings: DailyNoteInjectionSettings,
        customization: FormatCustomization,
        metricSelection: MetricSelectionState,
        calendarTimeZone: TimeZone = .current,
        preparedContent: PreparedContent? = nil,
        fileSystem: FileSystemAccessing = SystemFileSystem(),
        fileCoordinator: FileCoordinating = PassthroughFileCoordinator(),
        destinationBinding: AppleVaultDestinationBinding? = nil,
        beforeCommit: (@Sendable () throws -> Void)? = nil,
        afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil
    ) -> InjectionResult {
        guard settings.enabled else { return .skipped(reason: "Injection disabled") }

        let injectionContent: InjectionContent
        do {
            guard let content = try resolvedContent(healthData: healthData, settings: settings,
                customization: customization, metricSelection: metricSelection, prepared: preparedContent) else {
                return .skipped(reason: "No data available for enabled metrics on this date")
            }
            guard preparedContent == nil || calendarTimeZone.identifier == healthData.timeContext.calendarTimeZoneIdentifier else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            injectionContent = content
        } catch { return .failed(error) }

        return commitContent(injectionContent, date: healthData.date, into: vaultURL,
            settings: settings, calendarTimeZone: calendarTimeZone, fileSystem: fileSystem,
            fileCoordinator: fileCoordinator, destinationBinding: destinationBinding,
            beforeCommit: beforeCommit, afterValidationBeforeRename: afterValidationBeforeRename)
    }

    private static func commitContent(_ injectionContent: InjectionContent, date: Date, into vaultURL: URL,
        settings: DailyNoteInjectionSettings, calendarTimeZone: TimeZone, fileSystem: FileSystemAccessing,
        fileCoordinator: FileCoordinating, destinationBinding: AppleVaultDestinationBinding?,
        beforeCommit: (@Sendable () throws -> Void)?, afterValidationBeforeRename: (@Sendable () throws -> Void)?
    ) -> InjectionResult {
        let targetURL = ExportPathPlanner.dailyNoteURL(
            vaultURL: vaultURL,
            settings: settings,
            date: date,
            timeZone: calendarTimeZone
        )
        let relativePath = ExportPathPlanner.dailyNoteRelativePath(
            settings: settings,
            date: date,
            timeZone: calendarTimeZone
        )

        do {
            return try fileCoordinator.coordinateWriting(
                at: targetURL,
                intent: .replace,
                cancellationCheck: { try Task.checkCancellation() }
            ) { coordinatedURL in
                if fileSystem is SystemFileSystem, let destinationBinding {
                    let coordinatedRootURL = try SecureExactArtifactIO.coordinatedRootURL(
                        for: coordinatedURL,
                        rootURL: vaultURL,
                        relativePath: relativePath,
                        binding: destinationBinding
                    )
                    let existingData = try SecureExactArtifactIO.read(
                        rootURL: coordinatedRootURL,
                        relativePath: relativePath,
                        binding: destinationBinding,
                        maximumByteCount: 8 * 1024 * 1024
                    )
                    guard existingData != nil || settings.createIfMissing else {
                        return .skipped(reason: "Daily note not found: \(relativePath)")
                    }
                    let existingContent: String
                    if let existingData {
                        guard let content = String(data: existingData, encoding: .utf8) else {
                            throw CocoaError(.fileReadInapplicableStringEncoding)
                        }
                        existingContent = content
                    } else {
                        existingContent = ""
                    }
                    let updatedContent = try mergedContent(
                        existing: existingContent,
                        injectionContent: injectionContent,
                        settings: settings
                    )
                    try SecureExactArtifactIO.overwrite(
                        rootURL: coordinatedRootURL,
                        relativePath: relativePath,
                        data: Data(updatedContent.utf8),
                        binding: destinationBinding,
                        beforeCommit: beforeCommit,
                        afterValidationBeforeRename: afterValidationBeforeRename
                    )
                    return .updated(path: relativePath)
                }

                if !fileSystem.fileExists(atPath: coordinatedURL.path) {
                    guard settings.createIfMissing else {
                        return .skipped(reason: "Daily note not found: \(relativePath)")
                    }
                    let parent = coordinatedURL.deletingLastPathComponent()
                    try fileSystem.createDirectory(
                        at: parent,
                        withIntermediateDirectories: true
                    )
                    try fileSystem.writeString("", to: coordinatedURL, atomically: true)
                }

                let existingContent = try fileSystem.contentsOfFile(at: coordinatedURL)

                let updatedContent = try mergedContent(
                    existing: existingContent,
                    injectionContent: injectionContent,
                    settings: settings
                )
                try fileSystem.writeString(updatedContent, to: coordinatedURL, atomically: true)
                return .updated(path: relativePath)
            }
        } catch FileCoordinationError.destinationChanged {
            return .failed(ExportError.destinationChanged)
        } catch AppleExactDestinationError.destinationRebound {
            return .failed(ExportError.destinationChanged)
        } catch {
            return .failed(error)
        }
    }

    /// Builds the same merged daily-note content as `inject` without touching disk.
    /// Use `.existingContent` when the current note bytes are available; use
    /// `.emptyDocument` for a create-if-missing preview or when previewing a
    /// remote destination whose existing daily note cannot be read locally.
    static func preview(
        healthData: HealthData,
        base: InjectionPreviewBase,
        settings: DailyNoteInjectionSettings,
        customization: FormatCustomization,
        metricSelection: MetricSelectionState,
        calendarTimeZone: TimeZone = .current,
        preparedContent: PreparedContent? = nil
    ) -> InjectionPreviewResult {
        guard settings.enabled else { return .skipped(reason: "Injection disabled") }

        let injectionContent: InjectionContent
        do {
            guard preparedContent == nil || calendarTimeZone.identifier == healthData.timeContext.calendarTimeZoneIdentifier,
                  let content = try resolvedContent(healthData: healthData, settings: settings,
                    customization: customization, metricSelection: metricSelection, prepared: preparedContent) else {
                return .skipped(reason: "No data available for enabled metrics on this date")
            }
            injectionContent = content
        } catch {
            return .skipped(reason: error.localizedDescription)
        }

        let existingContent: String
        switch base {
        case .existingContent(let content):
            existingContent = content
        case .emptyDocument:
            existingContent = ""
        }

        let content: String
        do {
            content = try mergedContent(
                existing: existingContent,
                injectionContent: injectionContent,
                settings: settings
            )
        } catch {
            return .skipped(reason: error.localizedDescription)
        }
        let filename = settings.formatFilename(
            for: healthData.date,
            timeZone: calendarTimeZone
        ) + ".md"

        return .preview(InjectionPreview(
            filename: filename,
            path: ExportPathPlanner.dailyNoteRelativePath(
                settings: settings,
                date: healthData.date,
                timeZone: calendarTimeZone
            ),
            content: content
        ))
    }

    // MARK: - Private helpers

    /// Returns the ordered set of frontmatter originalKeys that correspond to
    /// metrics enabled in the given MetricSelectionState.
    static func frontmatterKeys(enabledIn metricSelection: MetricSelectionState) -> [String] {
        HealthMetricExportMapping.frontmatterKeys(enabledIn: metricSelection)
    }

    private static func buildInjectionContent(
        healthData capturedHealthData: HealthData,
        settings: DailyNoteInjectionSettings,
        customization: FormatCustomization,
        metricSelection: MetricSelectionState
    ) throws -> InjectionContent? {
        // Daily notes keep the apple-v8 grammar; apple-v12 detail samples never enter a note.
        let healthData = capturedHealthData.withoutDetailExpansion()
        let allMetrics = healthData.allMetricsDictionary(using: customization.unitConverter, timeFormat: customization.timeFormat)
        let fmConfig = customization.frontmatterConfig
        // Metric selection chooses the source; field selection chooses the note properties.
        let allowedKeys = frontmatterKeys(enabledIn: metricSelection)
            .filter { fmConfig.isFieldEnabled($0) }

        var injectionLines: [String] = ["---"]
        var writtenKeys = Set<String>()
        for originalKey in allowedKeys {
            guard let value = allMetrics[originalKey] else { continue }
            let outputKey = resolvedOutputKey(originalKey: originalKey, fmConfig: fmConfig)
            guard ![Self.captureKey, Self.captureKindKey].contains(outputKey),
                  writtenKeys.insert(outputKey).inserted else {
                throw ExportError.frontmatterKeyConflict
            }
            appendFrontmatterField(key: outputKey, value: value, to: &injectionLines)
        }
        let hasFrontmatterContent = injectionLines.count > 1
        injectionLines.append("---")
        let injectionFrontmatter = hasFrontmatterContent
            ? injectionLines.joined(separator: "\n") + "\n"
            : ""

        let injectionBody: String
        let hasBodySections: Bool
        if settings.injectMarkdownSections {
            let filtered = healthData.filtered(by: metricSelection)
            let body = filtered.toMarkdown(includeMetadata: false, customization: customization)
            let sectionLevel = customization.markdownTemplate.sectionHeaderLevel
            hasBodySections = MarkdownMerger.parse(body, sectionLevel: sectionLevel).sections.isEmpty == false
            injectionBody = body
        } else {
            injectionBody = ""
            hasBodySections = false
        }

        guard hasFrontmatterContent || hasBodySections else { return nil }
        // Freeze the possible successor-to-historical transition before a file
        // coordinator can invoke callbacks. Ordinary historical notes do not
        // render this extra record or acquire a new annotation.
        let source = ConnectedExportDetailPolicy.sanitized(healthData.filtered(by: metricSelection),
            detailPolicy: settings.injectMarkdownSections ? .detailedTimeSeries : .summary)
        let format = FormatCustomizationSnapshot.from(customization)
        return InjectionContent(frontmatter: injectionFrontmatter, body: injectionBody, nightCaptureJSON: {
            let config = FormatCustomization()
            format.apply(to: config)
            guard let zone = TimeZone(identifier: source.timeContext.calendarTimeZoneIdentifier) else {
                throw AppleWakeDateJSONError.incompatibleCaptureAuthority
            }
            let context = AppleSleepCaptureContext(timeZone: zone, sleepDayAttribution: .nightBegins)
            return try source.toJSONThrowing(customization: config, captureContext: context)
        })
    }

    private static func mergedContent(
        existing: String,
        injectionContent: InjectionContent,
        settings: DailyNoteInjectionSettings
    ) throws -> String {
        var injectionContent = injectionContent
        var scopedProfile: CoreMetricRegistryProfile? = injectionContent.isWakeDateCapture ? .appleHealthDataV11 : nil
        if !injectionContent.isWakeDateCapture,
           let properties = MarkdownMerger.frontmatterProperties(named: [captureKey, captureKindKey], in: existing),
           !properties.isEmpty {
            // The personal note can retain unselected Morning properties and
            // sections. Keep the new Night capture scoped too, so none of those
            // retained values are adopted by a generic legacy-note parser.
            guard let makeRecord = injectionContent.nightCaptureJSON else { throw ExportError.markdownMergeRejected }
            let annotation = "---\n" + (try scopedCaptureProperties(json: makeRecord())) + "---\n"
            switch MarkdownMerger.mergeFrontmatterOutcome(existing: injectionContent.frontmatter, new: annotation) {
            case .merged(let frontmatter):
                injectionContent = InjectionContent(frontmatter: frontmatter, body: injectionContent.body)
            case .rejected: throw ExportError.markdownMergeRejected
            }
            scopedProfile = .appleHealthDataV8
        }
        if let scopedProfile {
            let patch = injectionContent.frontmatter + injectionContent.body
            let native = try HealthMdCoreService().mergeScopedNote(
                profile: scopedProfile, existing: existing, patch: patch,
                injectSections: settings.injectMarkdownSections)
            #if DEBUG && os(macOS) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
            if TestMode.isUnitTesting {
                scopedMergeComparison?.compare(native: native, profile: injectionContent.isWakeDateCapture ? .v11 : .v8,
                    existing: existing, patch: patch, injectSections: settings.injectMarkdownSections)
            }
            #endif
            #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
            localScopedMergeCapture?.observation = LocalScopedMergeObservation(
                profile: injectionContent.isWakeDateCapture ? "apple-v11" : "apple-v8",
                existing: existing, patch: patch, injectSections: settings.injectMarkdownSections, native: native
            )
            #endif
            return native
        }
        if settings.injectMarkdownSections {
            switch MarkdownMerger.mergePreservingPreambleOutcome(
                existing: existing,
                new: injectionContent.frontmatter + injectionContent.body
            ) {
            case .merged(let content):
                return content
            case .rejected:
                throw ExportError.markdownMergeRejected
            }
        }

        return try mergeIntoContent(
            existing: existing,
            injectionFrontmatter: injectionContent.frontmatter
        )
    }

    private static func appendFrontmatterField(key: String, value: String, to lines: inout [String]) {
        if value.contains("\n") {
            lines.append("\(key):")
            lines.append(contentsOf: value.components(separatedBy: "\n"))
        } else {
            lines.append("\(key): \(value)")
        }
    }

    private static func resolvedOutputKey(
        originalKey: String,
        fmConfig: FrontmatterConfiguration
    ) -> String {
        if let field = fmConfig.fields.first(where: { $0.originalKey == originalKey }) {
            let key = field.customKey.trimmingCharacters(in: .whitespaces)
            return key.isEmpty ? originalKey : key
        }
        return originalKey
    }

    private static func mergeIntoContent(
        existing: String,
        injectionFrontmatter: String
    ) throws -> String {
        guard let parts = MarkdownMerger.splitFrontmatter(from: existing) else {
            if existing.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return injectionFrontmatter
            }
            return injectionFrontmatter + "\n" + existing
        }

        switch MarkdownMerger.mergeFrontmatterOutcome(
            existing: parts.frontmatter,
            new: injectionFrontmatter
        ) {
        case .merged(let frontmatter):
            return frontmatter + parts.body
        case .rejected:
            throw ExportError.markdownMergeRejected
        }
    }
}
