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

    #if DEBUG && targetEnvironment(simulator)
    func testMountedFrameCoalescesNativeTextAroundTheEmphasizedChoice() throws {
        let sentence = AutomationSentence(
            values: [.when: "Every Sunday at 5:15 PM", .range: "yesterday"],
            template: "{when}, write {range}.",
            emphasis: [.when: "Sunday"]
        )
        let frame = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(sentence, direction: "ltr"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any])
        XCTAssertEqual(body["expected"] as? [[String]], [
            ["text", "Every "], ["choice", "when", "Sunday"], ["text", " at 5:15 PM, write "],
            ["choice", "range", "yesterday"], ["text", "."],
        ])
        XCTAssertEqual(body["values"] as? [String: String], ["when": "Every Sunday at 5:15 PM", "range": "yesterday"])
        let summary = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(sentence, direction: "ltr", editable: false))
        let summaryBody = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(summary.utf8)) as? [String: Any])
        XCTAssertEqual(summaryBody["expected"] as? [[String]], body["expected"] as? [[String]])
        XCTAssertEqual(summaryBody["actions"] as? [String: String], [:])
        XCTAssertNil(AutomationSentenceSurfaceFrame.encode(
            AutomationSentence(values: [.where: String(repeating: "é", count: 9_000)], template: "{where}"),
            direction: "ltr"
        ))
    }
    #endif

    #if DEBUG && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
    func testReadOnlyMountedFrameRequiresBothScheduleComparisons() throws {
        var observed = AutomationSentence(values: values, template: "{when}, write {range}.")
        observed.rangeComparison = ComposerDraftComparison.projectRange(
            entry: nil, displayedDays: 1, summary: true, displayedToday: false
        )
        XCTAssertNil(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr", editable: false))
        observed.timingComparison = ComposerDraftComparison.projectTiming(
            entry: nil, summary: true, native: .make(nil, style: .summary, locale: locale, calendar: calendar)
        )
        let readOnly = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr", editable: false))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(readOnly.utf8)) as? [String: Any])
        let schedule = try XCTUnwrap(body["summarySchedule"] as? [[Any]])
        XCTAssertEqual(schedule.count, 4)
        XCTAssertEqual(schedule[0].first as? String, "summary-range")
        XCTAssertEqual(schedule[1].first as? String, "yesterday")
        XCTAssertEqual(schedule[2].prefix(3).compactMap { $0 as? String }, ["timing", "summary", "apple"])
        XCTAssertEqual(schedule[3].first as? String, "manual")
        XCTAssertEqual(body["actions"] as? [String: String], [:])
        XCTAssertNil(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr"))
    }

    func testEditableMountedFrameBindsScheduleAndOutputTogether() throws {
        var observed = AutomationSentence(values: values, template: "{when}, write {range} as {formats}.")
        observed.rangeComparison = ComposerDraftComparison.projectRange(
            entry: nil, displayedDays: 1, summary: false, displayedToday: false
        )
        observed.timingComparison = ComposerDraftComparison.projectTiming(
            entry: nil, summary: false, native: .make(nil, style: .composer, locale: locale, calendar: calendar)
        )
        XCTAssertNil(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr"))
        observed.outputComparison = ComposerDraftComparison.projectOutput(
            metricCount: 5, availableMetricCount: 64, formats: [.csv], formatLabels: ["CSV"],
            noteEnabled: true, metrics: "5 metrics", noteUpdate: "update my daily note",
            noteLeave: "leave daily notes alone", values: values
        )
        let editable = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(editable.utf8)) as? [String: Any])
        let schedule = try XCTUnwrap(body["composerSchedule"] as? [[Any]])
        XCTAssertEqual(schedule[0].prefix(2).compactMap { $0 as? String }, ["range", "apple"])
        XCTAssertEqual(schedule[2].prefix(3).compactMap { $0 as? String }, ["timing", "composer", "apple"])
        XCTAssertEqual((body["composerOutput"] as? [Any])?.first as? String, "output")
        XCTAssertNotNil((body["actions"] as? [String: String])?["formats"])
        XCTAssertNil(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr", editable: false))
    }
    #endif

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

    func testDetailSummaryOutputFramesKeepNativeOmissionsAndLocalizedNames() throws {
        let cases: [(Set<ExportFormat>, Int, Bool)] = [
            ([.markdown, .obsidianBases], 225, false),
            ([.markdown, .obsidianBases], 142, true),
            ([.csv], 225, false),
            ([.markdown, .obsidianBases, .json, .csv], 142, true),
            ([], 0, false),
        ]
        for (formats, count, note) in cases {
            let details = settings(formats: formats, metricCount: count, note: note)
            let native = sentence(details, entry: dailyEntry, destination: "example.invalid/private", style: .summary)
            let ordered = ExportProfileCardSummary.sortedFormats(formats)
            let comparison = try XCTUnwrap(ComposerDraftComparison.projectOutput(
                metricCount: count, availableMetricCount: 225, formats: ordered,
                formatLabels: ordered.map { $0 == .obsidianBases ? "Bases" : $0.localizedDisplayName },
                noteEnabled: note, metrics: "\(count) metrics",
                noteUpdate: "update my daily note", noteLeave: "leave daily notes alone",
                values: native.values, summary: true
            ))
            let request = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(comparison.request.utf8)) as? [Any])
            XCTAssertEqual(request.count, 8)
            XCTAssertEqual(request[0] as? String, "summary-output")
            XCTAssertFalse(comparison.request.contains("example.invalid"))
            let response = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(comparison.expected.utf8)) as? [Any])
            XCTAssertEqual(response.count, 3)
            for (index, token) in [AutomationSentence.Token.metrics, .formats, .note].enumerated() {
                XCTAssertEqual(response[index] as? String, native.values[token])
            }
            #if DEBUG && HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
            var observed = native
            observed.outputComparison = comparison
            let readOnly = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr", editable: false))
            let readOnlyBody = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(readOnly.utf8)) as? [String: Any])
            let output = try XCTUnwrap(readOnlyBody["summaryOutput"] as? [Any])
            XCTAssertEqual(output.count, 8)
            XCTAssertEqual(output[0] as? String, "summary-output")
            XCTAssertEqual(readOnlyBody["actions"] as? [String: String], [:])
            let editable = try XCTUnwrap(AutomationSentenceSurfaceFrame.encode(observed, direction: "ltr"))
            let editableBody = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(editable.utf8)) as? [String: Any])
            XCTAssertNil(editableBody["summaryOutput"])
            #endif
        }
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

    func testComposerComparisonSendsOnlyActionLocalKeysAndBooleanChoices() throws {
        var saved = settings(formats: [.markdown], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps"]
        let before = ComposerDraft(fields: ["weight": false], note: false)
        var after = before
        after.toggleField("steps", saved: saved)
        let comparison = try XCTUnwrap(ComposerDraftComparison.project(
            before: before, after: after, metricID: "steps", saved: saved
        ))
        XCTAssertEqual(comparison.request, "[[[1,false]],false,0,true]")
        XCTAssertEqual(comparison.expected, "[[[0,false],[1,false]],false,false]")

        let oversized = ComposerDraft(fields: Dictionary(uniqueKeysWithValues: (0...150).map {
            ("synthetic-\($0)", false)
        }))
        XCTAssertNil(ComposerDraftComparison.project(
            before: oversized, after: oversized, metricID: nil, saved: saved
        ))
    }

    func testComposerApplicationUsesLatestChoicesAndPreservesAppleNotesOnlyRules() throws {
        var saved = settings(formats: [.markdown], metricCount: 0, note: true)
        saved.metricSelection.enabledMetricIDs = ["steps"]
        saved.dailyNoteInjection.dailyNotesOnly = true
        saved.dailyNoteInjection.folderPath = "Latest folder"
        let draft = ComposerDraft(fields: ["steps": false, "unregistered": true], note: false)
        let effective = draft.settings(from: saved)
        let comparison = try XCTUnwrap(ComposerDraftComparison.projectApplication(
            draft: draft, saved: saved, effective: effective
        ))
        XCTAssertEqual(comparison.request, #"["apply",[[0,false],[1,true]],false,[[0,true,true],[1,false,false]],[true,true]]"#)
        XCTAssertEqual(comparison.expected, "[[[0,false],[1,false]],[false,false]]")
        XCTAssertEqual(effective.dailyNoteInjection.folderPath, "Latest folder")
        XCTAssertNil(ComposerDraftComparison.projectApplication(draft: ComposerDraft(), saved: saved, effective: saved))
    }

    /// A translation that drops a token would silently lose a user's choice.
    func testEveryLocalizedTemplateKeepsEveryToken() throws {
        for locale in ["en", "de", "es", "fr", "it", "ja", "ko", "nl", "pt-BR", "zh-Hans"] {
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
