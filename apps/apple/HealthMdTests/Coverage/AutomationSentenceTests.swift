#if os(iOS)
import XCTest
import SwiftUI
@testable import HealthMd

final class AutomationSentenceTests: XCTestCase {
    private let values: [AutomationSentence.Token: String] = [
        .when: "Daily", .range: "yesterday", .metrics: "5 metrics",
        .where: "Vault", .formats: "CSV", .note: "update my daily note"
    ]

    private let locale = Locale(identifier: "en_US")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func testSegmentsKeepTextAndTokensInTemplateOrder() {
        let segments = AutomationSentence.segments(template: "{when} write {range}.", values: values)
        XCTAssertEqual(segments, [.token(.when, "Daily"), .text(" write "), .token(.range, "yesterday"), .text(".")])
    }

    func testUnknownTokenStaysVisible() {
        let segments = AutomationSentence.segments(template: "{bogus} {when}", values: values)
        XCTAssertEqual(segments, [.text("{bogus}"), .text(" "), .token(.when, "Daily")])
    }

    /// A long endpoint URL has no spaces to wrap at; it must wrap inside the offered width
    /// rather than widen the sentence (which pushed whole automation screens off-screen).
    func testLongURLTokenStaysWithinOfferedWidth() {
        let sentence = AutomationSentence(
            values: [.where: "https://api.healthmd.app/api/v1/exports/with/a/long/path"],
            template: "send to {where}."
        )
        let width: CGFloat = 220
        let host = UIHostingController(rootView: AutomationSentenceView(sentence: sentence))
        let fitted = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        XCTAssertLessThanOrEqual(fitted.width, width)
        XCTAssertGreaterThan(fitted.height, 0)
    }

    func testWordsKeepTrailingSpaces() {
        XCTAssertEqual(AutomationSentenceView.words("write to "), ["write ", "to "])
    }

    func testOptionalGroupsDropWhenATokenHasNoValue() {
        let template = "{when}, write {range}[’s {metrics}][ as {formats}] to {where}[ and {note}]."
        var partial = values
        partial[.metrics] = nil
        partial[.note] = nil
        XCTAssertEqual(
            AutomationSentence.resolvingOptionalGroups(template, values: partial),
            "{when}, write {range} as {formats} to {where}."
        )
        XCTAssertEqual(
            AutomationSentence.resolvingOptionalGroups(template, values: values),
            "{when}, write {range}’s {metrics} as {formats} to {where} and {note}."
        )
    }

    func testEmphasisSplitsTheValueIntoTextAndChoice() {
        let segments = AutomationSentence.segments(
            template: "{when}, write",
            values: [.when: "Every morning at 7:30"],
            emphasis: [.when: "7:30"]
        )
        XCTAssertEqual(segments, [.text("Every morning at "), .token(.when, "7:30"), .text(", write")])
    }

    func testDayPeriodsFollowTheHour() {
        XCTAssertEqual(AutomationSentence.DayPeriod(hour: 7), .morning)
        XCTAssertEqual(AutomationSentence.DayPeriod(hour: 13), .afternoon)
        XCTAssertEqual(AutomationSentence.DayPeriod(hour: 18), .evening)
        XCTAssertEqual(AutomationSentence.DayPeriod(hour: 23), .night)
        XCTAssertEqual(AutomationSentence.DayPeriod(hour: 2), .night)
    }

    func testClockTimeLeavesOutTheDayPeriod() {
        XCTAssertEqual(AutomationSentence.clockTime(hour: 7, minute: 30, locale: locale, calendar: calendar), "7:30")
        XCTAssertEqual(AutomationSentence.clockTime(hour: 23, minute: 0, locale: locale, calendar: calendar), "11:00")
    }

    // MARK: - Board sentences (AutomationsGlass, ArchiveGlassFeed, ComposeGlass)

    private func settings(
        formats: Set<ExportFormat>,
        metricCount: Int,
        note: Bool
    ) -> ExportSettingsSnapshot {
        var settings = ExportSettingsSnapshot.from(
            AdvancedExportSettings(userDefaults: ExportSettingsSnapshot.makeTemporaryUserDefaults())
        )
        settings.exportFormats = formats
        settings.metricSelection.enabledMetricIDs = Set((0..<metricCount).map { "metric.\($0)" })
        settings.dailyNoteInjection.enabled = note
        return settings
    }

    private func sentence(
        _ settings: ExportSettingsSnapshot,
        entry: ScheduledExportEntry?,
        destination: String,
        sends: Bool = false,
        style: AutomationSentence.Style
    ) -> AutomationSentence {
        .make(
            settings: settings,
            sends: sends,
            entry: entry,
            destination: destination,
            style: style,
            availableMetricCount: 225,
            locale: locale,
            calendar: calendar
        )
    }

    private var dailyEntry: ScheduledExportEntry {
        ScheduledExportEntry(profileID: UUID(), isEnabled: true, frequency: .daily, preferredHour: 7, preferredMinute: 30)
    }

    func testDailySummaryNamesYesterdaysMetricsAndTheNote() {
        let result = sentence(
            settings(formats: [.markdown, .obsidianBases], metricCount: 142, note: true),
            entry: dailyEntry, destination: "Vault/Health", style: .summary
        )
        XCTAssertEqual(result.plainText, "Every morning at 7:30, write yesterday’s 142 metrics to Vault/Health and update my daily note.")
        XCTAssertTrue(result.segments.contains(.token(.when, "7:30")))
    }

    func testPausedSummaryKeepsItsCadenceButSaysItIsPaused() {
        var entry = dailyEntry
        entry.isEnabled = false
        let summary = sentence(settings(formats: [.markdown], metricCount: 142, note: false),
                               entry: entry, destination: "Vault", style: .summary)
        XCTAssertEqual(summary.plainText, "Paused · Every morning at 7:30, write yesterday’s 142 metrics to Vault.")
        let composer = sentence(settings(formats: [.markdown], metricCount: 142, note: false),
                                entry: entry, destination: "Vault", style: .composer)
        XCTAssertFalse(composer.plainText.hasPrefix("Paused"))
    }

    func testComposerNamesEveryChoice() {
        let result = sentence(
            settings(formats: [.markdown, .obsidianBases], metricCount: 142, note: true),
            entry: dailyEntry, destination: "Vault/Health", style: .composer
        )
        // Bases keeps its short product name, as on AutomationsGlass.
        let formats = ExportFormat.markdown.localizedDisplayName + " + Bases"
        XCTAssertEqual(
            result.plainText,
            "Every morning at 7:30, write yesterday’s 142 metrics to Vault/Health as \(formats), and update my daily note."
        )
        XCTAssertEqual(result.listValues[.when], "Every morning, 7:30")
        XCTAssertEqual(result.listValues[.range], "Yesterday")
        XCTAssertEqual(result.listValues[.note], "Update it")
    }

    func testWeeklySummaryOfEveryMetricLeavesOutTheCountAndNote() {
        let entry = ScheduledExportEntry(
            profileID: UUID(), isEnabled: true, frequency: .weekly,
            preferredHour: 8, preferredMinute: 0, weekday: 7, lookbackDays: 7
        )
        let result = sentence(
            settings(formats: [.csv], metricCount: 225, note: false),
            entry: entry, destination: "Files/Exports", style: .summary
        )
        // Time formats may put a narrow no-break space before AM/PM.
        let plain = result.plainText.replacingOccurrences(of: "\u{202F}", with: " ")
        XCTAssertEqual(plain, "Every Sunday at 8:00 AM, write the last 7 days as CSV to Files/Exports.")
    }

    func testRefreshSummarySendsToday() {
        let entry = ScheduledExportEntry(
            profileID: UUID(), isEnabled: true, frequency: .daily,
            todayRefreshEnabled: true, todayRefreshIntervalHours: 6
        )
        let result = sentence(
            settings(formats: [.json], metricCount: 225, note: false),
            entry: entry, destination: "api.example.com", sends: true, style: .summary
        )
        XCTAssertEqual(result.plainText, "Every 6 hours, send today as JSON to api.example.com.")
        XCTAssertTrue(result.segments.contains(.token(.when, "6 hours")))
    }

    func testMultiDayComposerAvoidsThePossessive() {
        let entry = ScheduledExportEntry(profileID: UUID(), isEnabled: true, preferredHour: 19, lookbackDays: 3)
        let result = sentence(
            settings(formats: [.markdown], metricCount: 10, note: false),
            entry: entry, destination: "Vault", style: .composer
        )
        XCTAssertTrue(result.plainText.hasPrefix("Every evening at 7:00, write 10 metrics for the last 3 days to Vault"))
        XCTAssertTrue(result.plainText.hasSuffix(", and leave daily notes alone."))
        XCTAssertEqual(result.listValues[.range], "The last 3 days")
    }

    // MARK: - Drafts

    func testComposerDraftUnstagesAChoiceToggledBack() {
        let saved = settings(formats: [.markdown], metricCount: 3, note: false)
        var draft = ComposerDraft()
        draft.toggleNote(saved: saved)
        XCTAssertEqual(draft.note, true)
        XCTAssertTrue(draft.settings(from: saved).dailyNoteInjection.enabled)
        draft.toggleNote(saved: saved)
        XCTAssertTrue(draft.isEmpty)
        XCTAssertEqual(draft.settings(from: saved), saved)
    }

    /// #557: the inline editor's format chips stage until Save, keep at least one format,
    /// and unstage when the set returns to the saved one.
    func testComposerDraftStagesFormatsAndKeepsTheLastOne() {
        let saved = settings(formats: [.markdown], metricCount: 3, note: false)
        var draft = ComposerDraft()
        draft.toggleFormat(.markdown, saved: saved)
        XCTAssertTrue(draft.isEmpty, "The only format cannot be switched off.")
        draft.toggleFormat(.json, saved: saved)
        XCTAssertEqual(draft.settings(from: saved).exportFormats, [.markdown, .json])
        draft.toggleFormat(.markdown, saved: saved)
        XCTAssertEqual(draft.settings(from: saved).exportFormats, [.json])
        draft.toggleFormat(.markdown, saved: saved)
        draft.toggleFormat(.json, saved: saved)
        XCTAssertTrue(draft.isEmpty)
        XCTAssertEqual(draft.settings(from: saved), saved)
    }

    /// #557: the time slider moves in quarter hours and changes only the time of the schedule.
    func testInlineTimeSliderSnapsToQuarterHours() {
        XCTAssertEqual(ComposerInlineEdit.timeStop(hour: 13, minute: 39), 54)
        XCTAssertEqual(ComposerInlineEdit.time(atStop: 54).hour, 13)
        XCTAssertEqual(ComposerInlineEdit.time(atStop: 54).minute, 30)
        XCTAssertEqual(ComposerInlineEdit.time(atStop: ComposerInlineEdit.timeStops.upperBound).hour, 23)
        XCTAssertEqual(ComposerInlineEdit.time(atStop: ComposerInlineEdit.timeStops.upperBound).minute, 45)
        XCTAssertEqual(ComposerInlineEdit.time(atStop: 500).minute, 45, "Out-of-range stops clamp")

        let entry = ScheduledExportEntry(profileID: UUID(), isEnabled: true, frequency: .weekly, preferredHour: 7, preferredMinute: 30, lookbackDays: 3)
        let moved = ComposerInlineEdit.entry(entry, settingTimeStop: 72)
        XCTAssertEqual(moved.preferredHour, 18)
        XCTAssertEqual(moved.preferredMinute, 0)
        XCTAssertEqual(moved.frequency, .weekly)
        XCTAssertEqual(moved.lookbackDays, 3)
        XCTAssertEqual(ComposerInlineEdit.entry(entry, settingLookback: 99).lookbackDays, ExportSchedule.maximumLookbackDays)
        XCTAssertEqual(ComposerInlineEdit.entry(entry, settingLookback: 0).lookbackDays, ExportSchedule.minimumLookbackDays)
    }

    /// #465: the composer's checks are the profile's metric selection, the one switch per metric.
    /// A metric selected with every field off in Format → Custom stays checked (it is exported
    /// and shown in the body); unchecking it removes the metric, and checking a metric that is
    /// off selects it and turns its fields on.
    func testComposerFieldChecksAreTheProfileMetricSelection() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["sleep_total", "steps"]
        for index in saved.formatCustomization.frontmatterConfig.fields.indices
            where ["steps", "resting_heart_rate"].contains(saved.formatCustomization.frontmatterConfig.fields[index].originalKey) {
            saved.formatCustomization.frontmatterConfig.fields[index].isEnabled = false
        }
        XCTAssertFalse(saved.writesFrontmatter(forMetric: "steps"), "Placed in the body only by Format → Custom")

        var draft = ComposerDraft()
        draft.toggleField("steps", saved: saved)
        XCTAssertEqual(draft.fields["steps"], false, "Steps is selected, so its check is on and the tap turns it off")
        draft.toggleField("resting_heart_rate", saved: saved)
        XCTAssertEqual(draft.fields["resting_heart_rate"], true)
        let next = draft.settings(from: saved)
        XCTAssertEqual(next.metricSelection.enabledMetricIDs, ["sleep_total", "resting_heart_rate"])
        XCTAssertTrue(next.writesFrontmatter(forMetric: "resting_heart_rate"), "A newly selected metric gets its fields")
        XCTAssertEqual(next.formatCustomization.frontmatterConfig.fields.first { $0.originalKey == "steps" }?.isEnabled,
            false, "Unchecking a metric leaves Format → Custom alone")

        draft.toggleField("steps", saved: saved)
        XCTAssertNil(draft.fields["steps"], "A second tap back to the saved selection unstages it")
    }

    /// #465 owner decision: a body-only metric goes back into frontmatter from the composer in
    /// one tap ("Add to frontmatter"), without a second on/off switch.
    func testComposerAddToFrontmatterRestoresABodyOnlyMetricOnSave() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps", "workouts"]
        let stepsKeys = Set(HealthMetricExportMapping.frontmatterKeys(for: "steps"))
        for index in saved.formatCustomization.frontmatterConfig.fields.indices {
            let key = saved.formatCustomization.frontmatterConfig.fields[index].originalKey
            if stepsKeys.contains(key) || key == "workout_calories" {
                saved.formatCustomization.frontmatterConfig.fields[index].isEnabled = false
            }
        }
        XCTAssertFalse(saved.writesFrontmatter(forMetric: "steps"))

        var draft = ComposerDraft()
        draft.addToFrontmatter("steps", saved: saved)
        XCTAssertFalse(draft.isEmpty)
        let next = draft.settings(from: saved)
        XCTAssertTrue(next.writesFrontmatter(forMetric: "steps"))
        XCTAssertEqual(next.metricSelection, saved.metricSelection)
        XCTAssertEqual(next.formatCustomization.frontmatterConfig.fields.first { $0.originalKey == "workout_calories" }?.isEnabled,
            false, "Only the restored metric's fields change")

        // Unchecking the metric drops the staged restore; toggling back unstages everything.
        draft.toggleField("steps", saved: saved)
        XCTAssertTrue(draft.frontmatter.isEmpty)
        XCTAssertEqual(draft.settings(from: saved).formatCustomization, saved.formatCustomization)
        draft.toggleField("steps", saved: saved)
        XCTAssertTrue(draft.isEmpty)

        // A metric the profile does not export cannot be staged.
        var other = ComposerDraft()
        other.addToFrontmatter("resting_heart_rate", saved: saved)
        XCTAssertTrue(other.isEmpty)
    }

    /// #471 review: a metric with only some fields on is "partial"; either composer choice
    /// stages a change from it, and Text only switches every field off on Save.
    func testComposerPlacementHandlesPartialMetricsAndTextOnly() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["respiratory_rate"]
        func setField(_ key: String, on: Bool, in settings: inout ExportSettingsSnapshot) {
            let index = settings.formatCustomization.frontmatterConfig.fields.firstIndex { $0.originalKey == key }!
            settings.formatCustomization.frontmatterConfig.fields[index].isEnabled = on
        }
        setField("respiratory_rate_min", on: false, in: &saved)
        XCTAssertEqual(ComposerDraft().placement("respiratory_rate", saved: saved), .partial(on: 3, total: 4))

        var all = ComposerDraft()
        all.setPlacement("respiratory_rate", asProperty: true, saved: saved)
        XCTAssertEqual(all.placement("respiratory_rate", saved: saved), .property)
        XCTAssertEqual(all.settings(from: saved).frontmatterFieldCounts(forMetric: "respiratory_rate").on, 4)
        XCTAssertEqual(all.frontmatterChanges(saved: saved).added, ["respiratory_rate_min"])

        var none = ComposerDraft()
        none.setPlacement("respiratory_rate", asProperty: false, saved: saved)
        XCTAssertEqual(none.settings(from: saved).frontmatterFieldCounts(forMetric: "respiratory_rate").on, 0)
        XCTAssertEqual(none.frontmatterChanges(saved: saved).removed.count, 3)

        // Choosing what is saved unstages it.
        var back = ComposerDraft()
        back.setPlacement("respiratory_rate", asProperty: false, saved: none.settings(from: saved))
        XCTAssertTrue(back.isEmpty)
    }

    /// #562: "Choose fields…" opens the metric's fields page, which saves the user's switches on
    /// the profile. Save must keep them: a placement staged earlier is dropped, and a metric
    /// checked here doesn't get every field switched back on.
    func testComposerChooseFieldsKeepsTheFieldsPageChoices() {
        func setField(_ key: String, on: Bool, in settings: inout ExportSettingsSnapshot) {
            let index = settings.formatCustomization.frontmatterConfig.fields.firstIndex { $0.originalKey == key }!
            settings.formatCustomization.frontmatterConfig.fields[index].isEnabled = on
        }
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["respiratory_rate"]

        var draft = ComposerDraft()
        draft.setPlacement("respiratory_rate", asProperty: false, saved: saved)
        draft.chooseFields("respiratory_rate")
        XCTAssertTrue(draft.textOnly.isEmpty)
        // The fields page saved one field off meanwhile.
        var afterPage = saved
        setField("respiratory_rate_min", on: false, in: &afterPage)
        XCTAssertEqual(draft.placement("respiratory_rate", saved: afterPage), .partial(on: 3, total: 4))
        XCTAssertTrue(draft.isEmpty)
        XCTAssertEqual(draft.settings(from: afterPage), afterPage)
        // Property picked afterwards wins again.
        var all = draft
        all.setPlacement("respiratory_rate", asProperty: true, saved: afterPage)
        XCTAssertEqual(all.settings(from: afterPage).frontmatterFieldCounts(forMetric: "respiratory_rate").on, 4)

        // A metric checked in the composer, then trimmed on its fields page.
        var unselected = afterPage
        unselected.metricSelection.enabledMetricIDs = ["steps"]
        var checked = ComposerDraft()
        checked.toggleField("respiratory_rate", saved: unselected)
        checked.chooseFields("respiratory_rate")
        let applied = checked.settings(from: unselected)
        XCTAssertTrue(applied.metricSelection.enabledMetricIDs.contains("respiratory_rate"))
        XCTAssertEqual(applied.frontmatterFieldCounts(forMetric: "respiratory_rate").on, 3)
        XCTAssertEqual(checked.placement("respiratory_rate", saved: unselected), .partial(on: 3, total: 4))
    }

    /// #471 review: switching a field back on can reuse a key another field was renamed to.
    /// Save reports that new conflict; a conflict the profile already had does not block it.
    func testComposerSaveReportsOnlyConflictsItWouldAdd() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps", "sleep_total"]
        let fields = saved.formatCustomization.frontmatterConfig.fields
        let sleepKey = HealthMetricExportMapping.frontmatterKeys(for: "sleep_total").first!
        let stepsIndex = fields.firstIndex { $0.originalKey == "steps" }!
        let sleepIndex = fields.firstIndex { $0.originalKey == sleepKey }!
        // Steps is renamed to Total Sleep's key while Total Sleep is text only: no clash yet.
        saved.formatCustomization.frontmatterConfig.fields[stepsIndex].customKey = sleepKey
        saved.formatCustomization.frontmatterConfig.fields[sleepIndex].isEnabled = false
        XCTAssertTrue(ComposerDraft().newKeyConflicts(saved: saved).isEmpty)

        var draft = ComposerDraft()
        draft.setPlacement("sleep_total", asProperty: true, saved: saved)
        XCTAssertEqual(draft.newKeyConflicts(saved: saved).map(\.outputKey), [sleepKey])

        // The same clash already saved is left to Format → Custom and the export preflight.
        let alreadyClashing = draft.settings(from: saved)
        var unrelated = ComposerDraft()
        unrelated.toggleNote(saved: alreadyClashing)
        XCTAssertTrue(unrelated.newKeyConflicts(saved: alreadyClashing).isEmpty)
    }

    /// #514 review: a metric checked in the composer gets its fields switched on by Save, so it
    /// reads as a property and Text only on it is staged, not dropped.
    func testComposerTextOnlyOnANewlyCheckedMetricIsKept() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps"]
        saved.disableFrontmatterFields(forMetrics: ["respiratory_rate"])
        var draft = ComposerDraft()
        draft.toggleField("respiratory_rate", saved: saved)
        XCTAssertEqual(draft.placement("respiratory_rate", saved: saved), .property)
        draft.setPlacement("respiratory_rate", asProperty: false, saved: saved)
        XCTAssertEqual(draft.placement("respiratory_rate", saved: saved), .textOnly)
        let next = draft.settings(from: saved)
        XCTAssertTrue(next.metricSelection.enabledMetricIDs.contains("respiratory_rate"))
        XCTAssertEqual(next.frontmatterFieldCounts(forMetric: "respiratory_rate").on, 0)
    }

    /// #514 review: a key with no Format → Custom entry counts as on; Text only gives it an entry
    /// that is off, and the written keys follow the exporter's key style for missing entries.
    func testComposerTextOnlyCoversKeysWithoutAnEntry() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["sleep_total"]
        saved.formatCustomization.frontmatterConfig.fields.removeAll { $0.originalKey == "sleep_total_hours" }
        saved.formatCustomization.frontmatterConfig.keyStyle = .camelCase
        XCTAssertEqual(ComposerDraft().placement("sleep_total", saved: saved), .property)
        XCTAssertTrue(saved.writtenMetricFrontmatterKeys.contains("sleepTotalHours"))

        var draft = ComposerDraft()
        draft.setPlacement("sleep_total", asProperty: false, saved: saved)
        let next = draft.settings(from: saved)
        XCTAssertEqual(next.frontmatterFieldCounts(forMetric: "sleep_total").on, 0)
        XCTAssertEqual(draft.frontmatterChanges(saved: saved).removed, ["sleepTotalHours"])
    }

    /// #514 review: a field joining a key that already clashed is a new conflict too.
    func testComposerSaveReportsANewSourceOnAnExistingConflict() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps", "sleep_total", "respiratory_rate"]
        for index in saved.formatCustomization.frontmatterConfig.fields.indices {
            let key = saved.formatCustomization.frontmatterConfig.fields[index].originalKey
            if ["steps", "sleep_total_hours", "respiratory_rate"].contains(key) {
                saved.formatCustomization.frontmatterConfig.fields[index].customKey = "dup"
            }
        }
        saved.disableFrontmatterFields(forMetrics: ["respiratory_rate"])
        var draft = ComposerDraft()
        draft.setPlacement("respiratory_rate", asProperty: true, saved: saved)
        XCTAssertEqual(draft.newKeyConflicts(saved: saved).map(\.outputKey), ["dup"])
    }

    /// #465: Format → Custom lists only the fields of the profile's metrics (and fields no metric
    /// owns), so it cannot add or keep a metric the profile does not export.
    func testFormatCustomListsOnlyTheProfileMetricsFields() {
        let selected: Set<String> = ["steps", "workouts"]
        XCTAssertTrue(HealthMetricExportMapping.profileExportsFrontmatterField("steps", enabledMetricIDs: selected))
        XCTAssertTrue(HealthMetricExportMapping.profileExportsFrontmatterField("workout_calories", enabledMetricIDs: selected))
        XCTAssertTrue(HealthMetricExportMapping.profileExportsFrontmatterField("workout_details", enabledMetricIDs: selected))
        XCTAssertFalse(HealthMetricExportMapping.profileExportsFrontmatterField("resting_heart_rate", enabledMetricIDs: selected))
        XCTAssertFalse(HealthMetricExportMapping.profileExportsFrontmatterField("workout_details", enabledMetricIDs: ["steps"]))
        // Every listed field of an unselected metric is one the export would never write.
        let listed = FrontmatterConfiguration.defaultFields.map(\.originalKey)
        let hidden = listed.filter { !HealthMetricExportMapping.profileExportsFrontmatterField($0, enabledMetricIDs: selected) }
        XCTAssertFalse(hidden.isEmpty)
        let selectionState = MetricSelectionState()
        selectionState.enabledMetrics = selected
        XCTAssertTrue(Set(hidden).isDisjoint(with: HealthMetricExportMapping.enabledFrontmatterKeySet(in: selectionState)))
    }

    /// Selecting a metric (composer or the metrics page) turns its fields on; a metric that
    /// stays selected keeps the fields Format → Custom trimmed.
    func testSelectingAMetricTurnsOnItsFieldsButKeepsTrimsOfSelectedMetrics() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["workouts"]
        func setField(_ key: String, _ on: Bool) {
            let index = saved.formatCustomization.frontmatterConfig.fields.firstIndex { $0.originalKey == key }!
            saved.formatCustomization.frontmatterConfig.fields[index].isEnabled = on
        }
        setField("workout_running_cadence", false)
        setField("steps", false)
        var next = saved
        var selection = saved.metricSelection
        selection.enabledMetricIDs.insert("steps")
        next.setMetricSelection(selection)
        let fields = next.formatCustomization.frontmatterConfig.fields
        XCTAssertEqual(fields.first { $0.originalKey == "steps" }?.isEnabled, true)
        XCTAssertEqual(fields.first { $0.originalKey == "workout_running_cadence" }?.isEnabled, false)
    }

    /// #546: a metric with several fields has them chosen in Metrics; Workouts' structured
    /// block is one of its fields there, and single-field metrics keep their Format switch.
    func testFieldChoiceCoversMultiFieldMetricsAndWorkoutDetails() {
        let workoutKeys = HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: "workouts")
        XCTAssertEqual(workoutKeys.first, "workout_count")
        XCTAssertEqual(workoutKeys.last, "workout_details")
        XCTAssertEqual(workoutKeys.count, HealthMetricExportMapping.frontmatterKeys(for: "workouts").count + 1)
        XCTAssertTrue(HealthMetricExportMapping.hasFieldChoice("workouts"))
        XCTAssertTrue(HealthMetricExportMapping.hasFieldChoice("respiratory_rate"))
        XCTAssertFalse(HealthMetricExportMapping.hasFieldChoice("steps"))
        XCTAssertTrue(HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: "workout_calories"))
        XCTAssertTrue(HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: "workout_details"))
        XCTAssertFalse(HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: "steps"))
        XCTAssertFalse(HealthMetricExportMapping.isChosenInMetrics(frontmatterKey: "my_custom_key"))
    }

    /// #546: the Metrics fields page writes the same Format → Custom switches as before, one
    /// field at a time, so existing automations keep their output and nothing else changes.
    func testMetricFieldsPageSwitchesOnlyTheChosenField() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["workouts", "steps"]
        let before = saved
        saved.setFrontmatterField("workout_calories", enabled: false)
        XCTAssertFalse(saved.isFrontmatterFieldEnabled("workout_calories"))
        let total = HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: "workouts").count
        XCTAssertEqual(saved.frontmatterFieldCounts(forMetric: "workouts").on, total - 1)
        XCTAssertEqual(saved.frontmatterFieldCounts(forMetric: "workouts").total, total)
        let changed = zip(before.formatCustomization.frontmatterConfig.fields, saved.formatCustomization.frontmatterConfig.fields)
            .filter { $0 != $1 }.map(\.0.originalKey)
        XCTAssertEqual(changed, ["workout_calories"])

        // A key with no entry counts as on; switching it off adds an entry in the key style.
        saved.formatCustomization.frontmatterConfig.fields.removeAll { $0.originalKey == "workout_max_power" }
        saved.formatCustomization.frontmatterConfig.keyStyle = .camelCase
        XCTAssertTrue(saved.isFrontmatterFieldEnabled("workout_max_power"))
        XCTAssertEqual(saved.frontmatterOutputKey("workout_max_power"), "workoutMaxPower")
        saved.setFrontmatterField("workout_max_power", enabled: false)
        XCTAssertFalse(saved.isFrontmatterFieldEnabled("workout_max_power"))
        XCTAssertEqual(saved.frontmatterOutputKey("workout_max_power"), "workoutMaxPower")
        saved.setFrontmatterField("workout_max_power", enabled: true)
        XCTAssertTrue(saved.isFrontmatterFieldEnabled("workout_max_power"))
    }

    /// #546: Format → Custom's Enable/Disable All Fields leave fields chosen in Metrics alone.
    func testFormatBulkActionsSkipFieldsChosenInMetrics() {
        let config = FrontmatterConfiguration()
        config.setAllFieldsEnabled(false, skippingFieldsChosenInMetrics: true)
        XCTAssertTrue(config.fields.first { $0.originalKey == "workout_count" }!.isEnabled)
        XCTAssertTrue(config.fields.first { $0.originalKey == "workout_details" }!.isEnabled)
        XCTAssertFalse(config.fields.first { $0.originalKey == "steps" }!.isEnabled)
        let index = config.fields.firstIndex { $0.originalKey == "workout_count" }!
        config.fields[index].isEnabled = false
        config.setAllFieldsEnabled(true, skippingFieldsChosenInMetrics: true)
        XCTAssertFalse(config.fields[index].isEnabled)
        XCTAssertTrue(config.fields.first { $0.originalKey == "steps" }!.isEnabled)
    }

    /// #546: Text only and All as properties cover a metric's structured block too, so the
    /// composer and the Metrics fields page count the same fields.
    func testComposerPlacementCoversWorkoutDetails() {
        var saved = settings(formats: [], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["workouts"]
        saved.disableFrontmatterFields(forMetrics: ["workouts"])
        XCTAssertFalse(saved.isFrontmatterFieldEnabled("workout_details"))
        XCTAssertEqual(ComposerDraft().placement("workouts", saved: saved), .textOnly)
        saved.enableFrontmatterFields(forMetrics: ["workouts"])
        XCTAssertTrue(saved.isFrontmatterFieldEnabled("workout_details"))
        XCTAssertEqual(ComposerDraft().placement("workouts", saved: saved), .property)
    }

    /// #345: a full Sleep category must not hide the profile's quantity metrics.
    func testComposerFieldListShowsEverySelectedCategory() {
        let selected: Set<String> = Set(HealthMetrics.sleep.map(\.id)).union(["resting_heart_rate", "steps"])
        let listed = HealthMetrics.availableInCurrentBuild.filter { selected.contains($0.id) }
        XCTAssertGreaterThan(listed.filter { $0.category == .sleep }.count, ComposerFieldList.visibleRowCount)

        let shown = ComposerFieldList.visibleFields(listed, limit: ComposerFieldList.visibleRowCount)
        XCTAssertEqual(shown.count, ComposerFieldList.visibleRowCount)
        XCTAssertTrue(shown.contains { $0.id == "steps" })
        XCTAssertTrue(shown.contains { $0.id == "resting_heart_rate" })
        XCTAssertEqual(shown.first?.id, "sleep_total")
        // Rows keep catalog order, and a short list is shown whole.
        XCTAssertEqual(shown.map(\.id), listed.map(\.id).filter { id in shown.contains { $0.id == id } })
        XCTAssertEqual(ComposerFieldList.visibleFields(Array(listed.suffix(2)), limit: 6).map(\.id),
            listed.suffix(2).map(\.id))
    }

    func testMyselfMdSentenceSendsRecordsWithoutFormatOrNoteChoices() throws {
        for key in AutomationSentence.allRecordsTemplates {
            let tokens = AutomationSentence.segments(template: key, values: values).compactMap { segment -> AutomationSentence.Token? in
                if case .token(let token, _) = segment { return token }
                return nil
            }
            XCTAssertEqual(Set(tokens), [.when, .range, .metrics, .where], key)
            XCTAssertTrue(key.hasSuffix(" as records."), key)
        }
    }

    /// A translation that drops a token would silently lose a user's choice.
    func testEveryLocalizedTemplateKeepsEveryToken() throws {
        for locale in ["en", "ar", "bn", "de", "es", "fr", "hi", "it", "ja", "kk", "ko", "nl", "pa", "pt-BR", "ro", "ru", "uk", "zh-Hans"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: locale, ofType: "lproj"), locale)
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in AutomationSentence.allTemplates {
                let template = bundle.localizedString(forKey: key, value: nil, table: "Localizable")
                let resolved = AutomationSentence.resolvingOptionalGroups(template, values: values)
                let tokens = AutomationSentence.segments(template: resolved, values: values).compactMap { segment -> AutomationSentence.Token? in
                    if case .token(let token, _) = segment { return token }
                    return nil
                }
                XCTAssertEqual(Set(tokens), Set(AutomationSentence.Token.allCases), "\(locale): \(key)")
                // The choices every summary names stay outside the optional groups.
                let required = AutomationSentence.resolvingOptionalGroups(template, values: [:])
                for token in [AutomationSentence.Token.when, .range, .where] {
                    XCTAssertTrue(required.contains("{\(token.rawValue)}"), "\(locale): \(key) must keep {\(token.rawValue)}")
                }
            }
        }
    }
}
#endif
