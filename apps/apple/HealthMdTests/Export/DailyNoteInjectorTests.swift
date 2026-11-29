//
//  DailyNoteInjectorTests.swift
//  HealthMdTests
//
//  TDD tests for DailyNoteInjector: metric mapping, frontmatter injection,
//  content merging, and file creation logic.
//
//  NOTE: MetricSelectionState and FormatCustomization are ObservableObjects.
//  Static instances avoid the macOS 26 / Swift 6 reentrant-main-actor-deinit crash.
//

import XCTest
@testable import HealthMd

final class DailyNoteInjectorTests: XCTestCase {

    // Stable test date for deterministic filenames
    private static let testDate: Date = {
        var comps = DateComponents()
        comps.year = 2026; comps.month = 3; comps.day = 27
        return Calendar.current.date(from: comps)!
    }()

    private static let customization = FormatCustomization()
    // Immutable retained fixture for workout presentation suppression.
    private static let summaryWorkoutCustomization: FormatCustomization = {
        let c = FormatCustomization()
        c.markdownTemplate.includeWorkoutDetailsAndMetadata = false
        return c
    }()
    private static let workoutCountCustomization: FormatCustomization = {
        let c = FormatCustomization()
        for index in c.frontmatterConfig.fields.indices {
            let selected = c.frontmatterConfig.fields[index].originalKey == "workout_count"
            c.frontmatterConfig.fields[index].isEnabled = selected
            if selected { c.frontmatterConfig.fields[index].customKey = "My workout count" }
        }
        return c
    }()
    private static let edgeCaseCustomizations: [(String, FormatCustomization)] = {
        ["workout_count", "workout_minutes", "none", "legacy", "collision", "reserved", "dateCollision", "disabledCollision"].map { name in
            let c = FormatCustomization()
            for index in c.frontmatterConfig.fields.indices {
                let key = c.frontmatterConfig.fields[index].originalKey
                c.frontmatterConfig.fields[index].isEnabled = key == name ||
                    (["reserved", "dateCollision", "disabledCollision"].contains(name) && key == "workout_count") ||
                    (name == "collision" && ["workout_count", "workout_minutes"].contains(key))
                if ["collision", "disabledCollision"].contains(name) { c.frontmatterConfig.fields[index].customKey = "same" }
                if name == "reserved" { c.frontmatterConfig.fields[index].customKey = "healthmd_daily_injection_v1" }
                if name == "dateCollision" { c.frontmatterConfig.fields[index].customKey = "date" }
            }
            if name == "legacy" { c.frontmatterConfig.fields = [] }
            return (name, c)
        }
    }()
    private static let crossGroupConflictConfiguration: FrontmatterConfiguration = {
        let config = FrontmatterConfiguration()
        config.fields = [CustomFrontmatterField(originalKey: "steps", customKey: "local_private_key"),
            CustomFrontmatterField(originalKey: "workout_count", customKey: "local_private_key")]
        config.customFields = ["local_private_key": "value"]
        config.placeholderFields = ["local_private_key"]
        return config
    }()
    private static let legacyConflictConfiguration: FrontmatterConfiguration = {
        let config = FrontmatterConfiguration()
        config.fields = [CustomFrontmatterField(originalKey: "workout_count", customKey: "workout_minutes")]
        return config
    }()
    private static let imperialCustomization: FormatCustomization = {
        let c = FormatCustomization()
        c.unitPreference = .imperial
        return c
    }()

    // STATIC RETENTION JUSTIFICATION: All instances below are immutable shared
    // read-only fixtures. Per-test factories are not needed because no test
    // mutates them. Static retention avoids the macOS 26 / Swift 6 ObservableObject
    // deinit crash. See docs/testing/lifecycle-audit.md.
    private static let disabledSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = false
        return s
    }()

    private static let enabledCreateSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = true
        s.createIfMissing = true
        s.folderPath = ""
        s.filenamePattern = "{date}"
        return s
    }()

    private static let enabledNoCreateSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = true
        s.createIfMissing = false
        s.folderPath = ""
        s.filenamePattern = "{date}"
        return s
    }()

    private static let subfolderSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = true
        s.createIfMissing = true
        s.folderPath = "Daily/Journal"
        s.filenamePattern = "{date}"
        return s
    }()

    /// Same as enabledCreateSettings but with body-section injection turned on.
    private static let sectionsCreateSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = true
        s.createIfMissing = true
        s.folderPath = ""
        s.filenamePattern = "{date}"
        s.injectMarkdownSections = true
        return s
    }()

    /// Same as enabledNoCreateSettings but with body-section injection turned on.
    private static let sectionsNoCreateSettings: DailyNoteInjectionSettings = {
        let s = DailyNoteInjectionSettings()
        s.enabled = true
        s.createIfMissing = false
        s.folderPath = ""
        s.filenamePattern = "{date}"
        s.injectMarkdownSections = true
        return s
    }()

    // STATIC RETENTION JUSTIFICATION: Same rationale as above — immutable shared
    // MetricSelectionState fixtures for read-only use in inject() tests.
    private static let allDeselected: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        return s
    }()

    private static let stepsOnly: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("steps")
        return s
    }()

    private static let sleepTotalOnly: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("sleep_total")
        return s
    }()

    /// #345: a category metric plus a cumulative and a most-recent quantity metric.
    private static let sleepRestingHeartRateAndSteps: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.formUnion(["sleep_total", "sleep_core", "resting_heart_rate", "steps"])
        return s
    }()

    private static let workoutsOnly: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("workouts")
        return s
    }()

    private static let medicationsOnly: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("medications")
        return s
    }()

    private static let allEnabled = MetricSelectionState()

    private static let heartSelection: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("resting_heart_rate")
        s.enabledMetrics.insert("hrv")
        return s
    }()

    private static let nutritionSelection: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("dietary_energy")
        s.enabledMetrics.insert("dietary_protein")
        return s
    }()

    private static let dailyMoodSelection: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("daily_mood")
        return s
    }()

    private static let averageValenceSelection: MetricSelectionState = {
        let s = MetricSelectionState()
        s.deselectAll()
        s.enabledMetrics.insert("average_valence")
        return s
    }()

    func testInject_workoutCountOnlyHonorsFieldSelectionAndMatchesPreview() throws {
        let directory = makeTempDir()
        defer { cleanup(directory) }
        var data = HealthData(date: Self.testDate)
        data.workouts = [WorkoutData(workoutType: .running, startTime: Self.testDate,
            duration: 1800, calories: 250, distance: 5000, avgHeartRate: 145)]
        // A retained unselected property belongs to the user; do not remove or update it.
        let existing = "---\nworkout_minutes: 99 # keep\n---\nMy journal.\n"
        let file = directory.appendingPathComponent(Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md")
        try existing.write(to: file, atomically: true, encoding: .utf8)
        for settings in [Self.enabledCreateSettings, Self.sectionsCreateSettings] {
            guard case .preview(let preview) = DailyNoteInjector.preview(healthData: data,
                base: .existingContent(existing), settings: settings,
                customization: Self.workoutCountCustomization, metricSelection: Self.workoutsOnly) else {
                return XCTFail("Expected a daily-note preview")
            }
            let result = DailyNoteInjector.inject(healthData: data, into: directory,
                settings: settings, customization: Self.workoutCountCustomization, metricSelection: Self.workoutsOnly)
            guard case .updated = result else { return XCTFail("Expected injected note") }
            let note = try String(contentsOf: file, encoding: .utf8)
            XCTAssertEqual(note, preview.content)
            let frontmatter = try XCTUnwrap(MarkdownMerger.splitFrontmatter(from: note)).frontmatter
            XCTAssertTrue(frontmatter.contains("My workout count: 1"), frontmatter)
            XCTAssertTrue(frontmatter.contains("workout_minutes: 99 # keep"), frontmatter)
            for key in ["workout_count:", "workout_calories:", "workout_distance_km:", "workouts:", "workout_avg_heart_rate:"] {
                XCTAssertFalse(frontmatter.contains("\n" + key), frontmatter)
            }
            XCTAssertTrue(note.contains("My journal."))
            try existing.write(to: file, atomically: true, encoding: .utf8)
        }
    }

    func testDriveNightPatchRetainsSelectedPropertiesThroughSerializedPolicy() throws {
        let directory = makeTempDir()
        defer { cleanup(directory) }
        var data = HealthData(date: Self.testDate)
        data.workouts = [WorkoutData(workoutType: .running, startTime: Self.testDate,
            duration: 1800, calories: 250, distance: 5000, avgHeartRate: 145)]
        let existing = "---\nworkout_minutes: 99 # keep\n---\nMy journal.\n"
        for settings in [Self.enabledCreateSettings, Self.sectionsCreateSettings] {
            let collector = DailyNoteInjector.ScopedNightPatches()
            let result = DailyNoteInjector.$scopedNightPatches.withValue(collector) {
                DailyNoteInjector.inject(healthData: data, into: directory, settings: settings,
                    customization: Self.workoutCountCustomization, metricSelection: Self.workoutsOnly)
            }
            guard case .updated = result else { return XCTFail("Expected a materialized Drive note") }
            let file = directory.appendingPathComponent(settings.formatFilename(for: Self.testDate) + ".md")
            let fragment = try Data(contentsOf: file)
            let patch = try XCTUnwrap(collector.patches[Self.testDate])
            let policy = GoogleDriveDailyNotePolicy(recordProfile: "apple-v8",
                injectSections: settings.injectMarkdownSections, patch: patch)
            let retained = try JSONDecoder().decode(GoogleDriveDailyNotePolicy.self,
                from: JSONEncoder().encode(policy))
            let merged = try GoogleDriveFinalByteMerger.merge(baseline: Data(existing.utf8),
                fragment: fragment, intent: .dailyNoteMerge, dailyNotePolicy: retained)
            let header = try XCTUnwrap(MarkdownMerger.splitFrontmatter(from: String(decoding: merged, as: UTF8.self))).frontmatter
            XCTAssertTrue(header.contains("My workout count: 1"))
            XCTAssertTrue(header.contains("workout_minutes: 99 # keep"))
            XCTAssertFalse(header.contains("\nworkout_count:"))
            XCTAssertFalse(header.contains("\nworkout_calories:"))
            XCTAssertTrue(String(decoding: merged, as: UTF8.self).contains("My journal."))
            XCTAssertEqual(retained, policy)
            XCTAssertEqual(retained.patch, patch)
            try FileManager.default.removeItem(at: file)
        }
    }

    func testInject_adversarialFieldSelectionMatrix() throws {
        var data = HealthData(date: Self.testDate)
        data.activity.steps = 42 // Present but not selected as a source metric.
        data.workouts = [WorkoutData(workoutType: .running, startTime: Self.testDate,
            duration: 1800, calories: 250, distance: 5000, avgHeartRate: 145)]
        let bases = ["", "My journal without a trailing newline",
            "---\r\nworkout_calories: 999 # old property\r\nnotes: |\r\n  Keep my: text\r\n---\r\nJournal"]
        for (name, config) in Self.edgeCaseCustomizations where !["collision", "reserved", "dateCollision"].contains(name) {
            for settings in [Self.enabledCreateSettings, Self.sectionsCreateSettings] {
                for existing in bases {
                    let directory = makeTempDir()
                    defer { cleanup(directory) }
                    let file = directory.appendingPathComponent(settings.formatFilename(for: Self.testDate) + ".md")
                    try existing.write(to: file, atomically: true, encoding: .utf8)
                    let preview = DailyNoteInjector.preview(healthData: data, base: .existingContent(existing),
                        settings: settings, customization: config, metricSelection: Self.workoutsOnly)
                    let result = DailyNoteInjector.inject(healthData: data, into: directory,
                        settings: settings, customization: config, metricSelection: Self.workoutsOnly)
                    if name == "none" && !settings.injectMarkdownSections {
                        guard case .skipped = result, case .skipped = preview else {
                            XCTFail("All fields disabled must skip a frontmatter-only injection"); continue
                        }
                        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), existing)
                        continue
                    }
                    guard case .updated = result, case .preview(let expected) = preview else {
                        XCTFail("Expected update for \(name)"); continue
                    }
                    let note = try String(contentsOf: file, encoding: .utf8)
                    XCTAssertEqual(note, expected.content, name)
                    let header = MarkdownMerger.splitFrontmatter(from: note)?.frontmatter ?? ""
                    XCTAssertFalse(header.contains("\nsteps:"), "Unselected source metric leaked")
                    if name == "workout_count" { XCTAssertTrue(header.contains("workout_count: 1")); XCTAssertFalse(header.contains("workout_minutes:")) }
                    if name == "workout_minutes" { XCTAssertTrue(header.contains("workout_minutes: 30")); XCTAssertFalse(header.contains("workout_count:")) }
                    if name == "legacy" { XCTAssertTrue(header.contains("workout_count: 1")); XCTAssertTrue(header.contains("workout_minutes: 30")) }
                    if name == "disabledCollision" { XCTAssertTrue(header.contains("same: 1")); XCTAssertFalse(header.contains("same: 30")) }
                    if existing.contains("old property") && name != "legacy" {
                        XCTAssertTrue(note.contains("workout_calories: 999 # old property"))
                        XCTAssertTrue(note.contains("  Keep my: text"))
                    }
                    _ = DailyNoteInjector.inject(healthData: data, into: directory, settings: settings,
                        customization: config, metricSelection: Self.workoutsOnly)
                    XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), note, "Repeated export: \(name)")
                }
            }
        }
    }

    func testInject_rejectsCollidingSelectedKeysWithoutChangingNote() throws {
        var data = HealthData(date: Self.testDate)
        data.workouts = [WorkoutData(workoutType: .running, startTime: Self.testDate,
            duration: 1800, calories: 250, distance: nil)]
        for (name, config) in Self.edgeCaseCustomizations where ["collision", "reserved"].contains(name) {
            for existing in ["", "My journal", "---\ntitle: keep\n---\nMy journal"] {
                let directory = makeTempDir()
                defer { cleanup(directory) }
                let file = directory.appendingPathComponent(Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md")
                try existing.write(to: file, atomically: true, encoding: .utf8)
                let result = DailyNoteInjector.inject(healthData: data, into: directory,
                    settings: Self.enabledCreateSettings, customization: config, metricSelection: Self.workoutsOnly)
                guard case .failed(let error) = result else { XCTFail("Conflicting keys must fail: \(name)"); continue }
                XCTAssertEqual(error.localizedDescription, FrontmatterConfiguration.keyConflictMessage)
                XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), existing)
                guard case .skipped(let message) = DailyNoteInjector.preview(healthData: data, base: .existingContent(existing),
                    settings: Self.enabledCreateSettings, customization: config, metricSelection: Self.workoutsOnly) else {
                    XCTFail("Invalid keys must not produce a preview"); continue
                }
                XCTAssertEqual(message, FrontmatterConfiguration.keyConflictMessage)
            }
        }
    }

    func testFieldEditorConflictValidationMatchesExportGuidance() {
        XCTAssertTrue(Self.customization.frontmatterConfig.conflictingOutputKeys.isEmpty)
        XCTAssertEqual(Self.legacyConflictConfiguration.conflictingOutputKeys, ["workout_minutes"])
        XCTAssertTrue(Self.legacyConflictConfiguration.hasConflictingName("workout_minutes", for: "workout_count"))
        for (name, config) in Self.edgeCaseCustomizations {
            let invalid = ["collision", "reserved", "dateCollision"].contains(name)
            XCTAssertEqual(!config.frontmatterConfig.conflictingOutputKeys.isEmpty, invalid, name)
            XCTAssertEqual(config.frontmatterConfig.hasConflictingName(
                config.frontmatterConfig.fields.first { $0.originalKey == "workout_count" }?.customKey ?? "workout_count",
                for: "workout_count"), invalid, name)
        }
        XCTAssertTrue(FrontmatterConfiguration.keyConflictMessage.contains("Frontmatter Fields"))
        XCTAssertTrue(FrontmatterConfiguration.keyConflictMessage.contains("not changed"))
    }

    /// A hidden field of a metric the profile doesn't export is never written, so it can't block
    /// a rename, show a conflict or stop an export. Unscoped checks still see every field.
    func testHiddenFieldsOfUnexportedMetricsDoNotConflict() {
        let config = FrontmatterConfiguration()
        let selected: Set<String> = ["steps"]
        // resting_heart_rate is hidden and on, with its default key.
        XCTAssertFalse(config.hasConflictingName("resting_heart_rate", for: "steps", exportedMetricIDs: selected))
        XCTAssertTrue(config.hasConflictingName("resting_heart_rate", for: "steps"))

        let index = config.fields.firstIndex { $0.originalKey == "steps" }!
        config.fields[index].customKey = "resting_heart_rate"
        XCTAssertTrue(config.conflictingOutputKeys(exportedMetricIDs: selected).isEmpty)
        XCTAssertTrue(config.keyConflicts(exportedMetricIDs: selected).isEmpty)
        XCTAssertEqual(config.conflictingOutputKeys, ["resting_heart_rate"])
        // Once the profile exports the metric, its field is listed and the conflict shows.
        XCTAssertEqual(config.conflictingOutputKeys(exportedMetricIDs: ["steps", "resting_heart_rate"]), ["resting_heart_rate"])
        // Fields no metric owns, the date and reserved names still conflict.
        config.fields[index].customKey = "date"
        XCTAssertEqual(config.conflictingOutputKeys(exportedMetricIDs: selected), ["date"])
        XCTAssertTrue(config.hasConflictingName("healthmd_injection_kind", for: "steps", exportedMetricIDs: selected))
    }

    func testConflictDetailsIdentifyFieldsAndEditorDestinationsWithoutChangingDiagnostics() throws {
        let collision = try XCTUnwrap(Self.edgeCaseCustomizations.first { $0.0 == "collision" })
        let conflict = try XCTUnwrap(collision.1.frontmatterConfig.keyConflicts.first)
        XCTAssertEqual(conflict.outputKey, "same")
        XCTAssertEqual(conflict.sources.map(\.originalKey), ["workout_count", "workout_minutes"])
        XCTAssertEqual(conflict.sources.map(\.destination), [.metrics(.workouts), .metrics(.workouts)])
        XCTAssertTrue(conflict.localDescription.contains("Workouts → workout_minutes"))
        let crossGroup = try XCTUnwrap(Self.crossGroupConflictConfiguration.keyConflicts.first)
        XCTAssertEqual(crossGroup.sources.map(\.destination), [.metrics(.activity), .metrics(.workouts), .custom, .placeholders])
        XCTAssertTrue(crossGroup.localDescription.contains("local_private_key"))
        XCTAssertFalse(ExportError.frontmatterKeyConflict.localizedDescription.contains("local_private_key"))
        let date = try XCTUnwrap(Self.edgeCaseCustomizations.first { $0.0 == "dateCollision" }?.1.frontmatterConfig.keyConflicts.first)
        XCTAssertEqual(date.sources.last?.destination, .core)
        let reserved = try XCTUnwrap(Self.edgeCaseCustomizations.first { $0.0 == "reserved" }?.1.frontmatterConfig.keyConflicts.first)
        XCTAssertTrue(reserved.isReserved)
        XCTAssertEqual(reserved.sources.count, 1)
    }

    // MARK: - frontmatterKeys

    func testFrontmatterKeys_allDisabled_returnsEmpty() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.allDeselected)
        XCTAssertTrue(keys.isEmpty)
    }

    func testFrontmatterKeys_sleepTotalEnabled() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.sleepTotalOnly)
        XCTAssertTrue(keys.contains("sleep_total_hours"))
    }

    func testFrontmatterKeys_stepsEnabled() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.stepsOnly)
        XCTAssertEqual(keys, ["steps"])
    }

    func testFrontmatterKeys_workoutsEnabled_returnsMultipleKeys() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.workoutsOnly)
        XCTAssertTrue(keys.contains("workout_count"))
        XCTAssertTrue(keys.contains("workout_minutes"))
        XCTAssertTrue(keys.contains("workout_calories"))
        XCTAssertTrue(keys.contains("workout_distance_km"))
        XCTAssertTrue(keys.contains("workouts"))
    }

    func testFrontmatterKeys_noDuplicates() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.allEnabled)
        XCTAssertEqual(keys.count, Set(keys).count, "frontmatterKeys should not contain duplicates")
    }

    func testFrontmatterKeys_heartMetrics() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.heartSelection)
        XCTAssertTrue(keys.contains("resting_heart_rate"))
        XCTAssertTrue(keys.contains("hrv_ms"))
    }

    func testFrontmatterKeys_nutritionMetrics() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.nutritionSelection)
        XCTAssertTrue(keys.contains("dietary_calories"))
        XCTAssertTrue(keys.contains("protein_g"))
    }

    func testFrontmatterKeys_dailyMoodEnabled_returnsDailyMoodKeys() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.dailyMoodSelection)
        XCTAssertTrue(keys.contains("daily_mood_count"))
        XCTAssertTrue(keys.contains("daily_mood_percent"))
    }

    func testFrontmatterKeys_averageValenceEnabled_returnsValenceAndPercent() {
        let keys = DailyNoteInjector.frontmatterKeys(enabledIn: Self.averageValenceSelection)
        XCTAssertTrue(keys.contains("average_mood_valence"))
        XCTAssertTrue(keys.contains("average_mood_percent"))
    }

    // MARK: - inject: disabled

    func testInject_disabledSettings_skips() {
        let result = DailyNoteInjector.inject(
            healthData: HealthData(date: Self.testDate),
            into: URL(fileURLWithPath: NSTemporaryDirectory()),
            settings: Self.disabledSettings,
            customization: Self.customization,
            metricSelection: Self.allEnabled
        )
        if case .skipped(let reason) = result {
            XCTAssertEqual(reason, "Injection disabled")
        } else {
            XCTFail("Expected .skipped when injection is disabled")
        }
    }

    // MARK: - inject: no data for enabled metrics

    func testInject_noDataForEnabledMetrics_skips() {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        let result = DailyNoteInjector.inject(
            healthData: HealthData(date: Self.testDate),
            into: tmpDir,
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )
        if case .skipped(let reason) = result {
            XCTAssertTrue(reason.contains("No data available"))
        } else if case .updated = result {
            XCTFail("Should skip when no data for enabled metrics")
        }
    }

    // MARK: - inject: missing file, createIfMissing = false

    func testInject_missingFile_createIfMissingFalse_skips() {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_000

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.allEnabled
        )
        if case .skipped(let reason) = result {
            XCTAssertTrue(reason.contains("not found"))
        } else {
            XCTFail("Expected .skipped when file missing and createIfMissing=false")
        }
    }

    // MARK: - inject: creates file and writes data

    func testInject_createsFileAndWritesData() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        if case .updated = result {
            let filename = Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md"
            let fileURL = tmpDir.appendingPathComponent(filename)
            XCTAssertTrue(FileManager.default.fileExists(atPath: fileURL.path))
            let content = try String(contentsOf: fileURL, encoding: .utf8)
            XCTAssertTrue(content.contains("steps:"))
            XCTAssertTrue(content.hasPrefix("---"))
        } else if case .failed(let error) = result {
            XCTFail("Injection failed: \(error)")
        } else if case .skipped(let reason) = result {
            XCTFail("Injection skipped: \(reason)")
        }
    }

    /// #345: every selected metric with data reaches the preview and the written note;
    /// a selected metric without data is left out without hiding the others.
    func testInject_mixedCategoryAndQuantityMetricsMatchPreview() throws {
        for restingHeartRate in [58.0, nil] {
            let directory = makeTempDir()
            defer { cleanup(directory) }
            var data = HealthData(date: Self.testDate)
            data.sleep.totalDuration = 27_000
            data.sleep.coreSleep = 14_400
            data.activity.steps = 8_421
            data.heart.restingHeartRate = restingHeartRate
            guard case .preview(let preview) = DailyNoteInjector.preview(healthData: data, base: .emptyDocument,
                settings: Self.enabledCreateSettings, customization: Self.customization,
                metricSelection: Self.sleepRestingHeartRateAndSteps) else {
                return XCTFail("Expected a daily-note preview")
            }
            let frontmatter = try XCTUnwrap(MarkdownMerger.splitFrontmatter(from: preview.content)).frontmatter
            XCTAssertTrue(frontmatter.contains("\nsleep_total_hours: 7.50\n"), frontmatter)
            XCTAssertTrue(frontmatter.contains("\nsleep_core_hours: 4.00\n"), frontmatter)
            XCTAssertTrue(frontmatter.contains("\nsteps: 8421\n"), frontmatter)
            XCTAssertEqual(frontmatter.contains("\nresting_heart_rate: 58\n"), restingHeartRate != nil, frontmatter)
            XCTAssertFalse(frontmatter.contains("resting_heart_rate: null"), frontmatter)

            guard case .updated(let path) = DailyNoteInjector.inject(healthData: data, into: directory,
                settings: Self.enabledCreateSettings, customization: Self.customization,
                metricSelection: Self.sleepRestingHeartRateAndSteps) else {
                return XCTFail("Expected injected note")
            }
            let note = try String(contentsOf: directory.appendingPathComponent(path), encoding: .utf8)
            XCTAssertEqual(note, preview.content)
        }
    }

    func testInject_coordinatesCreateReadMergeAndReplaceAsOneMutation() {
        let fileSystem = FakeFileSystem()
        let coordinator = RecordingFileCoordinator()
        let vaultURL = URL(fileURLWithPath: "/tmp/CoordinatedDailyNoteVault")
        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: vaultURL,
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly,
            fileSystem: fileSystem,
            fileCoordinator: coordinator
        )

        guard case .updated = result else {
            return XCTFail("Expected coordinated Daily Note update")
        }
        XCTAssertEqual(coordinator.calls.count, 1)
        XCTAssertEqual(coordinator.calls.first?.intent, .replace)
        XCTAssertEqual(fileSystem.files.count, 1)
        XCTAssertTrue(fileSystem.files.values.first?.contains("steps:") == true)
    }

    func testInject_coordinationFailureLeavesDestinationUntouched() {
        let fileSystem = FakeFileSystem()
        let coordinator = RecordingFileCoordinator()
        coordinator.injectedError = CocoaError(.fileWriteNoPermission)
        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: URL(fileURLWithPath: "/tmp/DeniedDailyNoteVault"),
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly,
            fileSystem: fileSystem,
            fileCoordinator: coordinator
        )

        guard case .failed = result else {
            return XCTFail("Expected coordination failure")
        }
        XCTAssertEqual(coordinator.calls.count, 1)
        XCTAssertTrue(fileSystem.files.isEmpty)
        XCTAssertTrue(fileSystem.directories.isEmpty)
    }

    func testInject_medicationDoseEventsWritesYamlListFrontmatter() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.medications = MedicationsData(
            doseEvents: [
                MedicationDoseEvent(
                    id: UUID(uuidString: "00000000-0000-0000-0000-000000000501")!,
                    medicationConceptIdentifier: "rxnorm:123",
                    medicationName: "D3 Vitamin",
                    startDate: Self.testDate,
                    endDate: Self.testDate,
                    scheduledDate: Self.testDate,
                    doseQuantity: 1,
                    scheduledDoseQuantity: 1,
                    unit: "tablet",
                    logStatus: .taken,
                    scheduleType: .scheduled
                )
            ]
        )

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.medicationsOnly
        )

        guard case .updated = result else {
            XCTFail("Expected .updated, got \(result)")
            return
        }

        let fileURL = tmpDir.appendingPathComponent(Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md")
        let content = try String(contentsOf: fileURL, encoding: .utf8)
        XCTAssertTrue(content.contains("medication_dose_events:\n  - name: \"D3 Vitamin\"\n    status: taken"), content)
        XCTAssertTrue(content.contains("id: \"00000000-0000-0000-0000-000000000501\""), content)
        XCTAssertTrue(content.contains("medication_concept_identifier: \"rxnorm:123\""), content)
        XCTAssertTrue(content.contains("scheduled_dose_quantity: 1"), content)
        XCTAssertFalse(content.contains("medication_dose_events:   -"), content)
    }

    func testInject_imperialPreferenceWritesCanonicalUnitStableFrontmatter() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.walkingRunningDistance = 9500
        data.activity.cyclingDistance = 3200
        data.vitals.bodyTemperatureAvg = 37.0
        data.body.weight = 75.0
        data.body.height = 1.78
        data.nutrition.water = 2.5

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledCreateSettings,
            customization: Self.imperialCustomization,
            metricSelection: Self.allEnabled
        )

        guard case .updated = result else {
            XCTFail("Expected .updated, got \(result)")
            return
        }

        let fileURL = tmpDir.appendingPathComponent(Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md")
        let content = try String(contentsOf: fileURL, encoding: .utf8)
        XCTAssertTrue(content.contains("walking_running_km: 9.50"), "km distance key missing: \(content)")
        XCTAssertTrue(content.contains("walking_running_mi: 5.90"), "mi distance key missing: \(content)")
        XCTAssertTrue(content.contains("cycling_km: 3.20"), "cycling km key missing: \(content)")
        XCTAssertTrue(content.contains("cycling_mi: 1.99"), "cycling mi key missing: \(content)")
        XCTAssertTrue(content.contains("weight_kg: 75.0"), "weight should remain kg: \(content)")
        XCTAssertTrue(content.contains("height_m: 1.78"), "height should remain meters: \(content)")
        XCTAssertTrue(content.contains("body_temperature: 37.0"), "temperature should remain Celsius: \(content)")
        XCTAssertTrue(content.contains("water_l: 2.50"), "water should remain liters: \(content)")
    }

    // MARK: - inject: merge into existing frontmatter

    func testInject_mergesIntoExistingFrontmatter() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        // Pre-create the file with existing frontmatter
        let filename = Self.enabledNoCreateSettings.formatFilename(for: Self.testDate) + ".md"
        let fileURL = tmpDir.appendingPathComponent(filename)
        let existingContent = "---\ntitle: Monday\ntags: journal\n---\n\n# My Notes\nSome content"
        try existingContent.write(to: fileURL, atomically: true, encoding: .utf8)

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        if case .updated = result {
            let updatedContent = try String(contentsOf: fileURL, encoding: .utf8)
            XCTAssertTrue(updatedContent.contains("title: Monday"))
            XCTAssertTrue(updatedContent.contains("tags: journal"))
            XCTAssertTrue(updatedContent.contains("steps:"))
            XCTAssertTrue(updatedContent.contains("# My Notes"))
            XCTAssertTrue(updatedContent.contains("Some content"))
        } else if case .failed(let error) = result {
            XCTFail("Injection failed: \(error)")
        } else if case .skipped(let reason) = result {
            XCTFail("Injection skipped: \(reason)")
        }
    }

    func testInject_preservesOneItemTagsListCRLFAndBodyExactly() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        let filename = Self.enabledNoCreateSettings.formatFilename(for: Self.testDate) + ".md"
        let fileURL = tmpDir.appendingPathComponent(filename)
        let existing = "---\r\ntitle: Friday\r\ntags:\r\n  - daily-notes\r\n---\r\n\r\n# My Notes\r\nBody without a trailing newline"
        try existing.write(to: fileURL, atomically: true, encoding: .utf8)

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )
        guard case .updated = result else {
            return XCTFail("Expected .updated, got \(result)")
        }

        let updated = try String(contentsOf: fileURL, encoding: .utf8)
        let expected = "---\r\ntitle: Friday\r\ntags:\r\n  - daily-notes\r\nsteps: 10432\r\n---\r\n\r\n# My Notes\r\nBody without a trailing newline"
        XCTAssertEqual(updated, expected)
    }

    func testInject_rejectedYAMLLeavesExistingNoteUnchangedAndReportsFailure() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        let filename = Self.enabledNoCreateSettings.formatFilename(for: Self.testDate) + ".md"
        let fileURL = tmpDir.appendingPathComponent(filename)
        let existing = "---\n? \"steps\"\n: 100\nkeep: unchanged\n---\nBody without a trailing newline"
        try existing.write(to: fileURL, atomically: true, encoding: .utf8)

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 10_432

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )
        guard case .failed(let error) = result else {
            return XCTFail("Expected merge rejection, got \(result)")
        }
        XCTAssertEqual(error as? ExportError, .markdownMergeRejected)
        XCTAssertEqual(try String(contentsOf: fileURL, encoding: .utf8), existing)
    }

    // MARK: - inject: preserves body on empty file

    func testInject_emptyFile_writesFrontmatterOnly() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 8_000

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        if case .updated = result {
            let filename = Self.enabledCreateSettings.formatFilename(for: Self.testDate) + ".md"
            let fileURL = tmpDir.appendingPathComponent(filename)
            let content = try String(contentsOf: fileURL, encoding: .utf8)
            XCTAssertTrue(content.hasPrefix("---\n"))
            let separators = content.components(separatedBy: "---").count - 1
            XCTAssertEqual(separators, 2)
        } else if case .failed(let error) = result {
            XCTFail("Injection failed: \(error)")
        } else {
            XCTFail("Expected .updated")
        }
    }

    // MARK: - inject: subfolder creation

    func testInject_subfolderPath_createsNestedDirectories() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 5_000

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.subfolderSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        if case .updated = result {
            let filename = Self.subfolderSettings.formatFilename(for: Self.testDate) + ".md"
            let fileURL = tmpDir
                .appendingPathComponent("Daily/Journal")
                .appendingPathComponent(filename)
            XCTAssertTrue(FileManager.default.fileExists(atPath: fileURL.path))
        } else if case .failed(let error) = result {
            XCTFail("Injection failed: \(error)")
        } else if case .skipped(let reason) = result {
            XCTFail("Injection skipped: \(reason)")
        }
    }

    // MARK: - inject: markdown sections

    func testInject_sectionsEnabled_writesBodySectionsAlongsideFrontmatter() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 9_001

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.sectionsCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        guard case .updated = result else {
            XCTFail("Expected .updated, got \(result)")
            return
        }

        let fileURL = tmpDir.appendingPathComponent(Self.sectionsCreateSettings.formatFilename(for: Self.testDate) + ".md")
        let content = try String(contentsOf: fileURL, encoding: .utf8)

        // Frontmatter still gets written.
        XCTAssertTrue(content.hasPrefix("---\n"))
        XCTAssertTrue(content.contains("steps: 9001"))

        // Body now contains an Activity section with the steps line.
        XCTAssertTrue(content.contains("## "), "Expected at least one level-2 section heading in body")
        XCTAssertTrue(content.range(of: "Activity") != nil, "Expected Activity section heading in body")
        XCTAssertTrue(content.contains("**Steps:**"), "Expected steps bullet in body")
    }

    func testInject_sectionsEnabled_secondRunReplacesAppSectionsAndKeepsUserSections() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        // First run with one value.
        var data1 = HealthData(date: Self.testDate)
        data1.activity.steps = 1_000
        _ = DailyNoteInjector.inject(
            healthData: data1,
            into: tmpDir,
            settings: Self.sectionsCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        // User adds their own journal section after the app's content.
        let fileURL = tmpDir.appendingPathComponent(Self.sectionsCreateSettings.formatFilename(for: Self.testDate) + ".md")
        var afterFirst = try String(contentsOf: fileURL, encoding: .utf8)
        afterFirst += "\n## Journal\n\nFelt great today.\n"
        try afterFirst.write(to: fileURL, atomically: true, encoding: .utf8)

        // Second run with a fresh value.
        var data2 = HealthData(date: Self.testDate)
        data2.activity.steps = 7_500
        let result = DailyNoteInjector.inject(
            healthData: data2,
            into: tmpDir,
            settings: Self.sectionsCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )
        guard case .updated = result else {
            XCTFail("Expected .updated on re-run, got \(result)")
            return
        }

        let merged = try String(contentsOf: fileURL, encoding: .utf8)

        // App-managed Activity section should be replaced with the new value.
        XCTAssertTrue(merged.contains("7,500") || merged.contains("7500"),
                      "Expected updated step count in Activity section")
        XCTAssertFalse(merged.contains("1,000") || merged.contains(": 1000\n"),
                       "Old value should not survive in body")

        // Frontmatter steps should also be updated.
        XCTAssertTrue(merged.contains("steps: 7500"))

        // User's Journal section is preserved.
        XCTAssertTrue(merged.contains("## Journal"))
        XCTAssertTrue(merged.contains("Felt great today."))
    }

    func testInject_workoutTableSuppressionReplacesManagedContentAndPreservesUserData() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }
        let fileURL = tmpDir.appendingPathComponent(Self.sectionsCreateSettings.formatFilename(for: Self.testDate) + ".md")
        let existing = "---\ntitle: My Day\ncustom_property: keep me\n---\n\n# My Day\n\nMy introduction.\n\n## Journal\n\nUser-written Details and Metadata.\n"
        try existing.write(to: fileURL, atomically: true, encoding: .utf8)
        var data = HealthData(date: Self.testDate)
        data.workouts = [
            WorkoutData(workoutType: .running, startTime: Self.testDate,
                        metadata: ["Device": "Workout metadata sentinel"], duration: 1800,
                        calories: 250, distance: 5000, avgHeartRate: 145),
            WorkoutData(workoutType: .walking, startTime: Self.testDate.addingTimeInterval(3600),
                        duration: 600, calories: nil, distance: nil)
        ]
        func inject(_ config: FormatCustomization) throws -> String {
            let result = DailyNoteInjector.inject(
                healthData: data, into: tmpDir, settings: Self.sectionsCreateSettings,
                customization: config, metricSelection: Self.workoutsOnly
            )
            guard case .updated = result else {
                XCTFail("Expected updated, got \(result)")
                return ""
            }
            return try String(contentsOf: fileURL, encoding: .utf8)
        }
        let rich = try inject(Self.customization)
        XCTAssertTrue(rich.contains("#### Details"), rich)
        XCTAssertTrue(rich.contains("#### Metadata"), rich)
        let suppressed = try inject(Self.summaryWorkoutCustomization)
        XCTAssertFalse(suppressed.contains("#### Details"), suppressed)
        XCTAssertFalse(suppressed.contains("#### Metadata"), suppressed)
        XCTAssertFalse(suppressed.contains("| Field | Value |"), suppressed)
        XCTAssertFalse(suppressed.contains("| Device | Workout metadata sentinel |"), suppressed)
        XCTAssertTrue(suppressed.contains("### 1. Running"), suppressed)
        XCTAssertTrue(suppressed.contains("### 2. Walking"), suppressed)
        for label in ["Time", "Duration", "Distance", "Calories", "Avg Heart Rate"] {
            XCTAssertTrue(suppressed.contains("**\(label):**"), suppressed)
        }
        for userText in ["title: My Day", "custom_property: keep me", "# My Day",
                         "My introduction.", "## Journal", "User-written Details and Metadata."] {
            XCTAssertTrue(suppressed.contains(userText), suppressed)
        }
        XCTAssertTrue(suppressed.contains("workout_count: 2"), suppressed)
        XCTAssertEqual(try inject(Self.summaryWorkoutCustomization), suppressed, "Repeated injection must be idempotent")
        XCTAssertEqual(try inject(Self.customization), rich, "Re-enabling must restore the managed tables")
    }

    func testInject_sectionsEnabled_preservesExistingPreamble() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        // Pre-create note with frontmatter, a user title, and intro prose — but no app sections yet.
        let filename = Self.sectionsNoCreateSettings.formatFilename(for: Self.testDate) + ".md"
        let fileURL = tmpDir.appendingPathComponent(filename)
        let existing = "---\ntitle: My Day\n---\n\n# Monday\n\nWoke up rested.\n"
        try existing.write(to: fileURL, atomically: true, encoding: .utf8)

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 5_000

        let result = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.sectionsNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )
        guard case .updated = result else {
            XCTFail("Expected .updated, got \(result)")
            return
        }

        let merged = try String(contentsOf: fileURL, encoding: .utf8)

        // User preamble preserved (no "Health Data — …" title from the exporter).
        XCTAssertTrue(merged.contains("# Monday"))
        XCTAssertTrue(merged.contains("Woke up rested."))
        XCTAssertFalse(merged.contains("# Health Data —"),
                       "Exporter's own title should not bleed into the user's daily note")

        // Existing frontmatter property preserved, new metric added.
        XCTAssertTrue(merged.contains("title: My Day"))
        XCTAssertTrue(merged.contains("steps: 5000"))

        // Activity section appended.
        XCTAssertTrue(merged.contains("Activity"))
        XCTAssertTrue(merged.contains("**Steps:**"))
    }

    func testInject_sectionsDisabled_bodyNeverModified() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        let filename = Self.enabledNoCreateSettings.formatFilename(for: Self.testDate) + ".md"
        let fileURL = tmpDir.appendingPathComponent(filename)
        let existing = "---\ntitle: My Day\n---\n\n# Monday\nA paragraph the user wrote.\n"
        try existing.write(to: fileURL, atomically: true, encoding: .utf8)

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 5_000

        _ = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        let merged = try String(contentsOf: fileURL, encoding: .utf8)
        // Body untouched: no Activity heading was inserted.
        XCTAssertFalse(merged.contains("## Activity"),
                       "Frontmatter-only mode must not write body sections")
        XCTAssertFalse(merged.contains("**Steps:**"))
        // But frontmatter was updated.
        XCTAssertTrue(merged.contains("steps: 5000"))
        XCTAssertTrue(merged.contains("# Monday"))
    }

    // MARK: - preview

    func testPreview_mergesExistingFrontmatterWithoutWriting() {
        let existing = "---\ntitle: My Day\n---\n\n# Monday\nA paragraph the user wrote.\n"
        var data = HealthData(date: Self.testDate)
        data.activity.steps = 5_000

        let result = DailyNoteInjector.preview(
            healthData: data,
            base: .existingContent(existing),
            settings: Self.enabledNoCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        guard case .preview(let preview) = result else {
            XCTFail("Expected preview, got \(result)")
            return
        }

        XCTAssertEqual(preview.filename, "2026-03-27.md")
        XCTAssertTrue(preview.content.contains("title: My Day"))
        XCTAssertTrue(preview.content.contains("steps: 5000"))
        XCTAssertTrue(preview.content.contains("# Monday"))
        XCTAssertTrue(preview.content.contains("A paragraph the user wrote."))
    }

    /// A filename pattern with folders ("/{year}/{month}/{date}") showed in Export Preview as
    /// "Notes/01 - Daily/2026/11//2026/11/2026-11-17.md": the preview's folder already held
    /// the date folders and the filename repeated them. The filename is the path's last part.
    func testPreview_filenamePatternFoldersStayInThePathNotTheFilename() {
        let settings = DailyNoteInjectionSettings()
        settings.enabled = true
        settings.createIfMissing = true
        settings.folderPath = "Notes/01 - Daily/"
        settings.filenamePattern = "/{year}/{month}/{date}"
        var data = HealthData(date: Self.testDate)
        data.activity.steps = 5_000

        let result = DailyNoteInjector.preview(
            healthData: data,
            base: .emptyDocument,
            settings: settings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        guard case .preview(let preview) = result else {
            XCTFail("Expected preview, got \(result)")
            return
        }
        XCTAssertEqual(preview.path, "Notes/01 - Daily/2026/03/2026-03-27.md")
        XCTAssertEqual(preview.filename, "2026-03-27.md")
        XCTAssertEqual(preview.path, settings.previewPath(for: Self.testDate))
    }

    func testPreview_emptyDocumentMatchesCreateIfMissingOutput() throws {
        let tmpDir = makeTempDir()
        defer { cleanup(tmpDir) }

        var data = HealthData(date: Self.testDate)
        data.activity.steps = 9_001

        let previewResult = DailyNoteInjector.preview(
            healthData: data,
            base: .emptyDocument,
            settings: Self.sectionsCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        _ = DailyNoteInjector.inject(
            healthData: data,
            into: tmpDir,
            settings: Self.sectionsCreateSettings,
            customization: Self.customization,
            metricSelection: Self.stepsOnly
        )

        let fileURL = tmpDir.appendingPathComponent(Self.sectionsCreateSettings.formatFilename(for: Self.testDate) + ".md")
        let writtenContent = try String(contentsOf: fileURL, encoding: .utf8)

        guard case .preview(let preview) = previewResult else {
            XCTFail("Expected preview, got \(previewResult)")
            return
        }

        XCTAssertEqual(preview.content, writtenContent)
    }

    // MARK: - Helpers

    private func makeTempDir() -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("healthmd_test_\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func cleanup(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }
}
