import XCTest
@testable import HealthMd

private enum HealthRollupTestSettings {
    static func make() -> AdvancedExportSettings {
        let suiteName = "healthmd.tests.rollups.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        let settings = AdvancedExportSettings(userDefaults: defaults)
        settings.exportFormats = [.markdown]
        settings.generateWeeklyRollups = true
        settings.generateMonthlyRollups = true
        settings.generateYearlyRollups = true
        settings.formatCustomization.unitPreference = .metric
        return LifecycleHarness.retain(settings)
    }
}

final class HealthRollupExporterTests: XCTestCase {

    func testWeeklyRollupAggregatesRepresentativeRules() throws {
        let settings = HealthRollupTestSettings.make()
        let summaries = HealthRollupExporter.makeSummaries(
            from: [makeDay(2026, 3, 14, steps: 1_000, activeCalories: 100, restingHR: 60, bloodOxygenMin: 0.95, workoutAverageHR: 100, workoutDuration: 3_600),
                   makeDay(2026, 3, 15, steps: 2_000, activeCalories: 150, restingHR: 70, bloodOxygenMin: 0.92, workoutAverageHR: 150, workoutDuration: 7_200)],
            settings: settings,
            periods: [.weekly],
            generatedAt: makeDate(2026, 6, 14)
        )

        let summary = try XCTUnwrap(summaries.first)
        XCTAssertEqual(summary.period, .weekly)
        XCTAssertEqual(summary.periodID, "2026-W11")
        XCTAssertEqual(summary.daysExpected, 7)
        XCTAssertEqual(summary.daysCounted, 2)
        XCTAssertEqual(summary.coveragePercent, 100.0 * 2.0 / 7.0, accuracy: 0.01)

        XCTAssertEqual(try metric("steps", in: summary).primaryValue, "3,000")
        XCTAssertEqual(try metric("active_calories", in: summary).primaryValue, "250")
        XCTAssertEqual(try metric("resting_heart_rate", in: summary).primaryValue, "65")
        XCTAssertEqual(try metric("blood_oxygen_min", in: summary).primaryValue, "92")
        XCTAssertEqual(try metric("workout_avg_heart_rate", in: summary).primaryValue, "133.33")
        XCTAssertEqual(try metric("workout_avg_heart_rate", in: summary).rule, "weighted_average")
    }

    func testRangeV9KeepsRequestedBoundsWhenEndpointsFail() throws {
        let settings = HealthRollupTestSettings.make()
        settings.generateRangeSummary = true
        settings.exportFormats = [.json, .csv]
        let requestedRange = try HealthRollupRangeRequest(
            startDate: makeUTCDate(2026, 7, 6),
            endDate: makeUTCDate(2026, 7, 11),
            calendarTimeZoneIdentifier: "UTC"
        )
        let successfulDays = [
            makeDay(2026, 7, 7, steps: 1_000),
            HealthData(date: makeUTCDate(2026, 7, 8)),
            makeDay(2026, 7, 10, steps: 2_000),
        ]

        let summary = try XCTUnwrap(HealthRollupExporter.makeSummaries(
            from: successfulDays,
            requestedRange: requestedRange,
            settings: settings,
            generatedAt: makeUTCDate(2026, 7, 12)
        ).first)

        XCTAssertEqual(summary.period, .range)
        XCTAssertEqual(summary.periodID, "2026-07-06_to_2026-07-11")
        XCTAssertEqual(summary.daysExpected, 6)
        XCTAssertEqual(summary.daysCounted, 3)
        XCTAssertEqual(summary.coveragePercent, 50, accuracy: 0.001)
        XCTAssertTrue(summary.toRollupJSON().contains("\"schema_version\" : 9"))
        XCTAssertTrue(summary.toRollupJSON().contains("\"calendar_timezone\" : \"UTC\""))
        XCTAssertTrue(summary.toRollupMarkdown().contains("calendar_timezone: UTC"))
        XCTAssertTrue(summary.toRollupObsidianBases().contains("calendar_timezone: UTC"))
        XCTAssertTrue(summary.toRollupCSV().hasPrefix("Schema,Schema Version,Source Schema,Source Schema Version,Rollup Rules Version,Calendar Timezone"))
        XCTAssertTrue(summary.toRollupCSV().contains("healthmd.rollup_summary,9,healthmd.health_data,8,8,UTC,range,"))
    }

    func testRangeRequestSupportsAllTimeBeyondFourHundredDays() throws {
        let request = try HealthRollupRangeRequest(
            startDate: makeUTCDate(2020, 1, 1),
            endDate: makeUTCDate(2022, 12, 31),
            calendarTimeZoneIdentifier: "UTC"
        )

        XCTAssertEqual(request.daysExpected, 1_096)
        XCTAssertEqual(request.periodID, "2020-01-01_to_2022-12-31")
    }

    func testRangeRequestAcceptsExactLimitAndRejectsLimitPlusOneOrReversedBounds() throws {
        let exact = try HealthRollupRangeRequest(
            startDate: makeUTCDate(2000, 1, 1),
            endDate: makeUTCDate(2027, 5, 18),
            calendarTimeZoneIdentifier: "UTC"
        )

        XCTAssertEqual(exact.daysExpected, 10_000)
        XCTAssertThrowsError(try HealthRollupRangeRequest(
            startDate: makeUTCDate(2000, 1, 1),
            endDate: makeUTCDate(2027, 5, 19),
            calendarTimeZoneIdentifier: "UTC"
        )) { error in
            XCTAssertEqual(error as? HealthRollupRangeRequest.ValidationError, .exceedsDayLimit)
        }
        XCTAssertThrowsError(try HealthRollupRangeRequest(
            startDate: makeUTCDate(2027, 5, 18),
            endDate: makeUTCDate(2000, 1, 1),
            calendarTimeZoneIdentifier: "UTC"
        )) { error in
            XCTAssertEqual(error as? HealthRollupRangeRequest.ValidationError, .invalidBounds)
        }
    }

    func testRangeRequestFreezesTimezoneAcrossDSTAndDefaultTimezoneMutation() throws {
        let timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let request = try HealthRollupRangeRequest(
            startDate: try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 7, hour: 12))),
            endDate: try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: 12))),
            calendarTimeZoneIdentifier: timeZone.identifier
        )
        let originalDefault = NSTimeZone.default
        NSTimeZone.default = TimeZone(identifier: "Asia/Tokyo")!
        defer { NSTimeZone.default = originalDefault }

        XCTAssertEqual(request.daysExpected, 4)
        XCTAssertEqual(request.periodID, "2026-03-07_to_2026-03-10")
        XCTAssertEqual(request.calendarTimeZoneIdentifier, "America/Los_Angeles")
    }

    func testWHOOPRemainsInDailyRecordButIsExcludedFromRangeV9() throws {
        let settings = HealthRollupTestSettings.make()
        settings.generateRangeSummary = true
        let day = ExportFixtures.whoopDay
        let daily = day.export(format: .json, settings: settings)
        XCTAssertTrue(daily.contains("\"schema_version\" : 13"))
        XCTAssertTrue(daily.contains("\"whoop\""))

        let request = try HealthRollupRangeRequest(
            startDate: day.date,
            endDate: day.date,
            calendarTimeZoneIdentifier: day.timeContext.calendarTimeZoneIdentifier
        )
        let summary = try XCTUnwrap(HealthRollupExporter.makeSummaries(
            from: [day],
            requestedRange: request,
            settings: settings
        ).first)
        let whoopKeys = Set(WHOOPFlatMetricDefinition.all.map(\.key))
        XCTAssertTrue(summary.metrics.allSatisfy { !whoopKeys.contains($0.canonicalKey) })
        XCTAssertFalse(summary.toRollupJSON().contains("whoop_"))
    }

    func testWeeklyRollupRendersISOWeekBoundsInSuppliedCalendarTimeZone() throws {
        let settings = HealthRollupTestSettings.make()
        var utcCalendar = Calendar(identifier: .iso8601)
        utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let sourceDate = try XCTUnwrap(utcCalendar.date(from: DateComponents(
            calendar: utcCalendar,
            timeZone: utcCalendar.timeZone,
            year: 2026,
            month: 7,
            day: 11,
            hour: 12
        )))
        var data = HealthData(date: sourceDate)
        data.activity.steps = 1_000

        let summary = try XCTUnwrap(HealthRollupGenerator.generate(
            from: [data],
            settings: settings,
            periods: [.weekly],
            generatedAt: sourceDate,
            calendar: utcCalendar
        ).first)
        let json = try XCTUnwrap(summary.toRollupJSON().data(using: .utf8))
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: json) as? [String: Any])

        XCTAssertEqual(summary.periodID, "2026-W28")
        XCTAssertEqual(payload["start_date"] as? String, "2026-07-06")
        XCTAssertEqual(payload["end_date"] as? String, "2026-07-12")
        XCTAssertNil(payload["calendar_timezone"], "Historical v8 JSON bytes must not gain v9 fields")
        XCTAssertTrue(summary.toRollupMarkdown().contains("start_date: 2026-07-06"))
        XCTAssertFalse(summary.toRollupMarkdown().contains("calendar_timezone:"))
        XCTAssertTrue(summary.toRollupObsidianBases().contains("end_date: 2026-07-12"))
        XCTAssertFalse(summary.toRollupObsidianBases().contains("calendar_timezone:"))
        XCTAssertTrue(summary.toRollupCSV().contains("weekly,2026-W28,2026-07-06,2026-07-12"))
        XCTAssertFalse(summary.toRollupCSV().contains("Calendar Timezone"))
    }

    func testWeeklyRollupCountsFetchedSourceDaysEvenWhenMetricsAreEmpty() throws {
        let settings = HealthRollupTestSettings.make()
        var fullWeek: [HealthData] = []
        for day in 9...15 {
            if day <= 13 {
                fullWeek.append(makeDay(2026, 3, day, steps: 1_000))
            } else {
                fullWeek.append(HealthData(date: makeDate(2026, 3, day)))
            }
        }

        let summary = try XCTUnwrap(HealthRollupExporter.makeSummaries(
            from: fullWeek,
            settings: settings,
            periods: [.weekly],
            generatedAt: makeDate(2026, 6, 14)
        ).first)

        XCTAssertEqual(summary.daysExpected, 7)
        XCTAssertEqual(summary.daysCounted, 7)
        XCTAssertEqual(summary.coveragePercent, 100.0, accuracy: 0.01)
        XCTAssertEqual(try metric("steps", in: summary).primaryValue, "5,000")
        XCTAssertEqual(try metric("steps", in: summary).daysCounted, 5)
    }

    func testMarkdownRollupIsSelfDescribingAndHumanReadable() throws {
        let settings = HealthRollupTestSettings.make()
        let summary = try XCTUnwrap(HealthRollupExporter.makeSummaries(
            from: [makeDay(2026, 3, 15, steps: 12_500, activeCalories: 520, restingHR: 58, bloodOxygenMin: 0.95, workoutAverageHR: 142, workoutDuration: 1_800)],
            settings: settings,
            periods: [.weekly],
            generatedAt: makeDate(2026, 6, 14)
        ).first)

        let markdown = summary.markdown()
        XCTAssertTrue(markdown.contains("schema: healthmd.rollup_summary"))
        XCTAssertTrue(markdown.contains("schema_version: \(HealthMdExportSchema.appleV8Version)"))
        XCTAssertTrue(markdown.contains("rollup_period: weekly"))
        XCTAssertTrue(markdown.contains("period_id: 2026-W11"))
        XCTAssertTrue(markdown.contains("days_expected: 7"))
        XCTAssertTrue(markdown.contains("days_counted: 1"))
        XCTAssertTrue(markdown.contains("units:"))
        XCTAssertTrue(markdown.contains("  steps: steps"))
        XCTAssertTrue(markdown.contains("# Weekly Health Summary — 2026-W11"))
        XCTAssertTrue(markdown.contains("## Activity"))
        XCTAssertTrue(markdown.contains("| Steps | `steps` | 12,500 | steps | 1/7 | sum |"))
        XCTAssertTrue(markdown.contains("## Roll-up notes"))
    }

    func testMarkdownRollupKeepsMultilineValuesInsideTableCells() throws {
        let window = HealthRollupPeriodWindow.window(
            containing: makeDate(2026, 6, 28),
            period: .weekly,
            calendar: Calendar(identifier: .gregorian)
        )
        let summary = RollupDataSnapshot(
            window: window,
            generatedAt: makeDate(2026, 6, 28),
            sourceDates: [makeDate(2026, 6, 28)],
            metrics: [
                HealthRollupMetricSummary(
                    key: "medication_details",
                    canonicalKey: "medication_details",
                    displayName: "Medication Details",
                    category: "Medications",
                    unit: "",
                    rule: "latest",
                    primaryValue: "  - name: \"Aspirin, 81 mg\"\n    concept_identifier: \"rxnorm:123\"\n    note: \"contains | pipe\"",
                    daysCounted: 1,
                    statistics: [],
                    notes: nil
                )
            ]
        )

        let markdown = summary.markdown()
        let row = try XCTUnwrap(markdown
            .split(separator: "\n", omittingEmptySubsequences: false)
            .first { $0.contains("`medication_details`") })

        XCTAssertTrue(row.contains("Aspirin, 81 mg"))
        XCTAssertTrue(row.contains("<br>    concept_identifier"))
        XCTAssertTrue(row.contains("contains \\| pipe"))
        XCTAssertFalse(markdown.contains("\n    concept_identifier:"))
        XCTAssertTrue(markdown.contains("## Roll-up notes"))
    }

    func testRollupsRequireAnEnabledPeriodToggle() {
        let settings = HealthRollupTestSettings.make()
        settings.generateWeeklyRollups = false
        settings.generateMonthlyRollups = false
        settings.generateYearlyRollups = false

        let summaries = HealthRollupExporter.makeSummaries(
            from: [makeDay(2026, 3, 15, steps: 1_000)],
            settings: settings
        )

        XCTAssertTrue(summaries.isEmpty)
    }

    func testOutputTargetsCoverEverySelectedFormat() throws {
        let settings = HealthRollupTestSettings.make()
        settings.exportFormats = [.markdown, .obsidianBases, .json, .csv]
        settings.generateWeeklyRollups = true
        settings.generateMonthlyRollups = false
        settings.generateYearlyRollups = false

        let summary = try XCTUnwrap(HealthRollupExporter.makeSummaries(
            from: [makeDay(2026, 3, 15, steps: 1_000)],
            settings: settings,
            periods: [.weekly]
        ).first)

        let targets = HealthRollupExporter.outputTargets(
            for: [summary],
            healthSubfolder: "Health",
            settings: settings
        )

        XCTAssertEqual(targets.map(\.format), [.csv, .json, .markdown, .obsidianBases])
        XCTAssertEqual(targets.map(\.filename), ["2026-W11.csv", "2026-W11.json", "2026-W11.md", "2026-W11-bases.md"])
        XCTAssertTrue(try XCTUnwrap(targets.first { $0.format == .json }).content.contains("\"schema\" : \"healthmd.rollup_summary\""))
        XCTAssertTrue(try XCTUnwrap(targets.first { $0.format == .csv }).content.contains("Period,Period ID,Start Date"))
        XCTAssertTrue(try XCTUnwrap(targets.first { $0.format == .obsidianBases }).content.contains("rollup_metrics:"))
    }

    private func metric(_ key: String, in summary: HealthRollupSummary) throws -> HealthRollupMetricSummary {
        try XCTUnwrap(summary.metrics.first { $0.key == key }, "Missing roll-up metric: \(key)")
    }

    private func makeDay(
        _ year: Int,
        _ month: Int,
        _ day: Int,
        steps: Int,
        activeCalories: Double? = nil,
        restingHR: Double? = nil,
        bloodOxygenMin: Double? = nil,
        workoutAverageHR: Double? = nil,
        workoutDuration: TimeInterval? = nil
    ) -> HealthData {
        let date = makeDate(year, month, day)
        var data = HealthData(date: date)
        data.activity.steps = steps
        data.activity.activeCalories = activeCalories
        data.heart.restingHeartRate = restingHR
        data.vitals.bloodOxygenMin = bloodOxygenMin
        if let workoutAverageHR, let workoutDuration {
            data.workouts = [
                WorkoutData(
                    workoutType: .running,
                    startTime: date,
                    duration: workoutDuration,
                    calories: nil,
                    distance: nil,
                    avgHeartRate: workoutAverageHR
                )
            ]
        }
        return data
    }

    private func makeUTCDate(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar.date(from: DateComponents(
            timeZone: calendar.timeZone,
            year: year,
            month: month,
            day: day,
            hour: 12
        ))!
    }

    private func makeDate(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var components = DateComponents()
        components.year = year
        components.month = month
        components.day = day
        components.hour = 12
        components.minute = 0
        components.second = 0
        return Calendar.current.date(from: components)!
    }
}

final class HealthRollupClockTimeStatisticsTests: XCTestCase {
    func testTimesAcrossMidnightAverageToMidnight() {
        let result = HealthRollupGenerator.clockTimeStatistics(minutes: [23 * 60 + 30, 30])
        XCTAssertEqual(result.earliest, 23 * 60 + 30)
        XCTAssertEqual(result.latest, 30)
        XCTAssertEqual(result.average, 0)
    }

    func testTimesBeforeMidnightKeepPlainStatistics() {
        let result = HealthRollupGenerator.clockTimeStatistics(minutes: [22 * 60, 23 * 60])
        XCTAssertEqual(result.earliest, 22 * 60)
        XCTAssertEqual(result.latest, 23 * 60)
        XCTAssertEqual(result.average, 22 * 60 + 30)
    }
}

final class HealthRollupTimeOfDayGeneratorTests: XCTestCase {
    private func bedtimeStats(
        _ times: [(Int, Int)],
        rulesVersion: Int?
    ) throws -> (primary: String, stats: [String: String]) {
        let suite = "healthmd.tests.rollups.tod.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.formatCustomization.timeFormat = .hour24
        let calendar = Calendar.current
        let days = times.enumerated().map { index, time -> HealthData in
            let day = calendar.date(from: DateComponents(year: 2026, month: 7, day: 7 + index, hour: 12))!
            var data = HealthData(date: day)
            data.sleep.sessionStart = calendar.date(from: DateComponents(
                year: 2026, month: 7, day: 7 + index, hour: time.0, minute: time.1
            ))
            return data
        }
        let range = try HealthRollupRangeRequest(
            startDate: calendar.date(from: DateComponents(year: 2026, month: 7, day: 6, hour: 12))!,
            endDate: calendar.date(from: DateComponents(year: 2026, month: 7, day: 12, hour: 12))!,
            calendarTimeZoneIdentifier: calendar.timeZone.identifier
        )
        let snapshots = rulesVersion.map {
            HealthRollupGenerator.generate(from: days, requestedRange: range, settings: settings, rulesVersion: $0)
        } ?? HealthRollupGenerator.generate(from: days, requestedRange: range, settings: settings)
        let metric = try XCTUnwrap(snapshots.first?.metrics.first { $0.key == "sleep_bedtime" })
        return (metric.primaryValue, Dictionary(uniqueKeysWithValues: metric.statistics.map { ($0.name, $0.value) }))
    }

    func testRules12CrossingMidnightUsesClockOrder() throws {
        let result = try bedtimeStats([(23, 30), (0, 30)], rulesVersion: 12)
        XCTAssertEqual(result.primary, "00:00")
        XCTAssertEqual(result.stats["average_time_of_day"], "00:00")
        XCTAssertEqual(result.stats["earliest_time"], "23:30")
        XCTAssertEqual(result.stats["latest_time"], "00:30")
    }

    func testRules12BeforeMidnightMatchesPlainStatistics() throws {
        let result = try bedtimeStats([(22, 0), (23, 0)], rulesVersion: 12)
        XCTAssertEqual(result.stats["average_time_of_day"], "22:30")
        XCTAssertEqual(result.stats["earliest_time"], "22:00")
        XCTAssertEqual(result.stats["latest_time"], "23:00")
    }

    func testShippedRules8OutputIsUnchangedForMidnightCrossingTimes() throws {
        for version in [nil, 8] as [Int?] {
            let result = try bedtimeStats([(23, 30), (0, 30)], rulesVersion: version)
            XCTAssertEqual(result.stats["average_time_of_day"], "12:00")
            XCTAssertEqual(result.stats["earliest_time"], "00:30")
            XCTAssertEqual(result.stats["latest_time"], "23:30")
        }
        let plain = try bedtimeStats([(22, 0), (23, 0)], rulesVersion: nil)
        XCTAssertEqual(plain.stats["average_time_of_day"], "22:30")
    }
}
