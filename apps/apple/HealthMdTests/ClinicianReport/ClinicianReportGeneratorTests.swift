import XCTest
@testable import HealthMd

final class ClinicianReportGeneratorTests: XCTestCase {
    private var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: "America/New_York")!
        return value
    }

    func testRangesAreInclusiveFutureClampedAndDSTSafe() {
        let today = date(2026, 8, 8)
        let range = ReportDateRange.preset(.days30, today: today, calendar: calendar)
        XCTAssertEqual(range.inclusiveDayCount(calendar: calendar), 30)
        let reversed = ReportDateRange.normalized(start: date(2026, 8, 12), end: date(2026, 8, 4), today: today, calendar: calendar)
        XCTAssertEqual(reversed.startDate, date(2026, 8, 4))
        XCTAssertEqual(reversed.endDate, today)
        let spring = ReportDateRange(startDate: date(2026, 3, 8), endDate: date(2026, 3, 8)).interval(calendar: calendar)
        XCTAssertEqual(spring.upperBound.timeIntervalSince(spring.lowerBound), 23 * 3600)
        XCTAssertTrue(spring.contains(spring.lowerBound))
        XCTAssertFalse(spring.contains(spring.upperBound))
    }

    func testMedianCoverageAndStableIdentityDedupe() {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 30))
        let configuration = ReportConfiguration(dateRange: range, selectedMetrics: [.heartRate], detailLevel: .summaryAndReadings)
        let input = ClinicianReportInput(
            configuration: configuration,
            calendar: calendar,
            generatedAt: date(2026, 3, 31),
            scalarObservations: [
                .init(metric: .heartRate, timestamp: date(2026, 3, 1, 10), value: 60, stableID: "same", source: .init(label: "Watch")),
                .init(metric: .heartRate, timestamp: date(2026, 3, 1, 10), value: 60, stableID: "same", source: .init(label: "Watch")),
                .init(metric: .heartRate, timestamp: date(2026, 3, 1, 11), value: 64),
                .init(metric: .heartRate, timestamp: date(2026, 3, 2, 11), value: 66)
            ]
        )
        let section = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(input).sections[0]
        XCTAssertEqual(section.facts.first { $0.label == "Readings" }?.value, "3")
        XCTAssertEqual(section.facts.first { $0.label == "Median" }?.value, "64.0 bpm")
        XCTAssertEqual(section.table?.rows.count, 3)
        XCTAssertEqual(section.table?.columns, ["Date", "Time", "Value"])
        XCTAssertEqual(section.availabilitySummary, "Days with data: 2/30")
        XCTAssertFalse(section.facts.contains { $0.label == "Days with data" })
    }

    func testBloodPressureMeansAndPulseIsAbsent() {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 30))
        let input = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.bloodPressure], detailLevel: .summaryAndReadings),
            calendar: calendar,
            generatedAt: date(2026, 3, 31),
            bloodPressureObservations: [
                .init(timestamp: date(2026, 3, 3, 8), systolic: 120, diastolic: 80, stableID: nil, source: nil),
                .init(timestamp: date(2026, 3, 4, 8), systolic: 140, diastolic: 90, stableID: nil, source: nil)
            ]
        )
        let section = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(input).sections[0]
        XCTAssertEqual(section.facts.first { $0.label == "Average" }?.value, "130/85 mmHg")
        XCTAssertFalse(section.table?.columns.contains("Pulse") ?? true)
        XCTAssertFalse(section.table?.columns.contains("Source") ?? true)
    }

    func testUnitConversionsAndLargeReadingTable() {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 30))
        let weightInput = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.weight], unitPreference: .imperial),
            calendar: calendar,
            generatedAt: date(2026, 3, 31),
            dailyValues: [
                .init(metric: .weight, date: range.startDate, value: 80),
                .init(metric: .weight, date: range.endDate, value: 78)
            ]
        )
        let weightFacts = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(weightInput).sections[0].facts
        XCTAssertTrue(weightFacts.first { $0.label == "First" }?.value.contains("176.4 lbs") == true)
        XCTAssertTrue(weightFacts.first { $0.label == "Change over period" }?.value.contains("-4.4 lbs") == true)

        let start = range.interval(calendar: calendar).lowerBound
        let readings = (0..<10_001).map { ScalarReportObservation(metric: .heartRate, timestamp: start.addingTimeInterval(Double($0)), value: 50 + Double($0 % 100)) }
        let largeInput = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.heartRate], detailLevel: .summaryAndReadings),
            calendar: calendar,
            generatedAt: date(2026, 3, 31),
            scalarObservations: readings
        )
        XCTAssertEqual(ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(largeInput).sections[0].table?.rows.count, 10_001)
    }

    func testEmptySelectedMetricStillProducesSection() {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 1))
        let input = ClinicianReportInput(configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.bloodGlucose]), calendar: calendar, generatedAt: date(2026, 3, 2))
        let copy = ClinicianReportCopy(locale: Locale(identifier: "en_US"))
        let report = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(input)
        XCTAssertEqual(report.sections[0].noDataMessage, copy.string(.no_data))
        XCTAssertFalse(report.hasReportableData)
        XCTAssertEqual(report.noReportableDataMessage, copy.string(.no_reportable_data))
    }

    func testRecommendedDefaultsAndAvailabilityOverviewStayFocused() {
        XCTAssertEqual(ReportConfiguration().selectedMetrics, ReportMetric.recommended)
        XCTAssertFalse(ReportMetric.recommended.contains(.heartRate))
        XCTAssertFalse(ReportMetric.recommended.contains(.steps))
        XCTAssertFalse(ReportMetric.recommended.contains(.workouts))

        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 3))
        let input = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.steps, .weight]),
            calendar: calendar,
            generatedAt: date(2026, 3, 4),
            dailyValues: [.init(metric: .steps, date: range.startDate, value: 1_234)],
            warnings: ["Some data could not be read.", "Some data could not be read."]
        )
        let report = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(input)
        XCTAssertEqual(report.availableSections.map(\.metric), [.steps])
        XCTAssertEqual(report.unavailableSections.map(\.metric), [.weight])
        XCTAssertEqual(report.availabilityOverview, "1 of 2 measurements include data.")
        XCTAssertEqual(report.unavailableMeasurementsSummary, "No data: Weight")
        XCTAssertEqual(report.warnings, ["Some data could not be read."])
        XCTAssertEqual(report.completeness, .partial)
        XCTAssertFalse(report.timeZoneLabel.contains("_"))
        XCTAssertEqual(
            report.practiceLine,
            ClinicianReportCopy(locale: Locale(identifier: "en_US")).practiceLine
        )
    }

    func testRepeatedDailyWarningsCollapseIntoOneAvailabilitySummary() {
        let copy = ClinicianReportCopy(locale: Locale(identifier: "en_US"))
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 7))
        let input = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.weight]),
            calendar: calendar,
            generatedAt: date(2026, 3, 8),
            warnings: (1...7).map { "Read warning for day \($0)" } + [
                copy.string(.warning_apple_summary_fallback)
            ]
        )

        let report = ClinicianReportGenerator(locale: Locale(identifier: "en_US")).generate(input)

        XCTAssertEqual(report.warnings, [
            copy.string(.warning_read_failure),
            copy.string(.warning_apple_summary_fallback)
        ])
        XCTAssertEqual(report.completeness, .partial)
    }

    func testLocaleIsPinnedAcrossModelVocabularyAndPlaceholderFormatting() {
        XCTAssertEqual(ClinicianReportCopy.Key.allCases.count, 216)
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 3))
        let input = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.steps]),
            calendar: calendar,
            generatedAt: date(2026, 3, 4),
            dailyValues: [.init(metric: .steps, date: range.startDate, value: 1234)]
        )
        let germanCopy = ClinicianReportCopy(locale: Locale(identifier: "de_DE"))
        XCTAssertEqual(germanCopy.format(.coverage, "1", "3", "2"), "Daten für 1 von 3 Tagen verfügbar. Für die verbleibenden 2 Tage waren in Health.md keine Daten verfügbar.")
        let german = ClinicianReportGenerator(locale: Locale(identifier: "de_DE")).generate(input)
        XCTAssertEqual(german.title, "Arztbericht")
        XCTAssertEqual(german.languageTag, "de")
        XCTAssertEqual(german.sections[0].localizedTitle, "Schritte")
        XCTAssertEqual(german.sections[0].availabilitySummary, "Tage mit Daten: 1/3")
        XCTAssertFalse(german.sections[0].facts.contains { $0.label == "Tage mit Daten" })

        let japanese = ClinicianReportGenerator(locale: Locale(identifier: "ja_JP")).generate(input)
        XCTAssertEqual(japanese.title, "医療従事者向けレポート")
        XCTAssertEqual(japanese.sections[0].localizedTitle, "歩数")
        XCTAssertFalse(japanese.disclaimer.contains("This report summarizes"))
    }

    func testLocaleResolutionUsesSupportedResourcesAndEnglishFallback() {
        let unsupported = ClinicianReportCopy(locale: Locale(identifier: "cs_CZ"))
        XCTAssertEqual(unsupported.localeIdentifier, "en")
        XCTAssertEqual(unsupported.languageTag, "en")
        XCTAssertEqual(unsupported.paperRegionCode, "CZ")
        XCTAssertEqual(unsupported.string(.document_title), "Health Summary")
        let fallbackRange = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 1))
        let fallbackInput = ClinicianReportInput(
            configuration: ReportConfiguration(dateRange: fallbackRange, selectedMetrics: []),
            calendar: calendar,
            generatedAt: date(2026, 3, 2)
        )
        let fallbackReport = ClinicianReportGenerator(locale: Locale(identifier: "cs_CZ")).generate(fallbackInput)
        XCTAssertEqual(fallbackReport.languageTag, "en")
        XCTAssertEqual(fallbackReport.paperRegionCode, "CZ")
        XCTAssertEqual(fallbackReport.title, "Clinician Report")

        for (identifier, resource) in [("da_DK", "da"), ("fi_FI", "fi"), ("nb_NO", "nb"), ("no_NO", "nb"), ("pl_PL", "pl"), ("sv_SE", "sv")] {
            let copy = ClinicianReportCopy(locale: Locale(identifier: identifier))
            XCTAssertEqual(copy.localeIdentifier, resource)
            XCTAssertNotEqual(copy.string(.document_title), "Health Summary", identifier)
        }

        let german = ClinicianReportCopy(locale: Locale(identifier: "de_DE"))
        XCTAssertEqual(german.localeIdentifier, "de")
        XCTAssertEqual(german.paperRegionCode, "DE")
        XCTAssertEqual(german.string(.document_title), "Gesundheitsübersicht")
        XCTAssertEqual(WorkoutType.allCases.count, 84)
        XCTAssertTrue(WorkoutType.allCases.allSatisfy {
            !german.workoutType($0).isEmpty && !german.workoutType($0).hasPrefix("clinician_report_")
        })

        let brazilianPortuguese = ClinicianReportCopy(locale: Locale(identifier: "pt_BR"))
        XCTAssertEqual(brazilianPortuguese.localeIdentifier, "pt-BR")
        XCTAssertEqual(brazilianPortuguese.string(.metric_workouts), "Exercício / Treinos")

        let simplifiedChinese = ClinicianReportCopy(locale: Locale(identifier: "zh_Hans_CN"))
        XCTAssertEqual(simplifiedChinese.localeIdentifier, "zh-Hans")
        XCTAssertEqual(simplifiedChinese.string(.metric_workouts), "锻炼 / 体能训练")
    }

    func testWorkoutTypesRespiratoryUnitAndWeightNumbersUseResolvedLocale() {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 2))
        let input = ClinicianReportInput(
            configuration: ReportConfiguration(
                dateRange: range,
                selectedMetrics: [.respiratoryRate, .weight, .workouts],
                detailLevel: .summaryAndReadings,
                unitPreference: .metric
            ),
            calendar: calendar,
            generatedAt: date(2026, 3, 3),
            scalarObservations: [
                .init(metric: .respiratoryRate, timestamp: date(2026, 3, 1, 8), value: 15)
            ],
            dailyValues: [
                .init(metric: .weight, date: range.startDate, value: 80.26),
                .init(metric: .weight, date: range.endDate, value: 79.75)
            ],
            workoutObservations: [
                .init(timestamp: date(2026, 3, 1, 9), type: .running, durationMinutes: 30, stableID: nil, source: nil)
            ]
        )
        let report = ClinicianReportGenerator(locale: Locale(identifier: "de_DE")).generate(input)
        let respiratory = try! XCTUnwrap(report.sections.first { $0.metric == .respiratoryRate })
        XCTAssertTrue(respiratory.facts.contains { $0.value.contains("Atemzüge/min") })
        let weight = try! XCTUnwrap(report.sections.first { $0.metric == .weight })
        XCTAssertTrue(weight.facts.contains { $0.value.contains("80,3 kg") })
        let workouts = try! XCTUnwrap(report.sections.first { $0.metric == .workouts })
        XCTAssertTrue(workouts.facts.contains { $0.value.contains("Laufen") })
        XCTAssertEqual(workouts.table?.rows.first?[2], "Laufen")
    }

    func testLabResultsAreListedAsTheLabWroteThemAlsoInSummaryMode() throws {
        let range = ReportDateRange(startDate: date(2026, 3, 1), endDate: date(2026, 3, 30))
        func result(_ id: String, _ collected: String, status: String = "final", _ change: (inout LabResult) -> Void) -> LabResult {
            var value = LabResult(id: id, status: status, collected: collected)
            change(&value)
            return value
        }
        func report(_ level: ReportDetailLevel, _ locale: String, _ results: [LabResult]) throws -> MetricReportSummary {
            let input = ClinicianReportInput(
                configuration: ReportConfiguration(dateRange: range, selectedMetrics: [.labResults], detailLevel: level),
                calendar: calendar, generatedAt: date(2026, 3, 31), labResults: results)
            return try XCTUnwrap(ClinicianReportGenerator(locale: Locale(identifier: locale)).generate(input).sections.first)
        }
        let results = [
            // 03:00 UTC is still the evening before in New York.
            result("a", "2026-03-12T03:00:00Z") {
                $0.name = "LDL Cholesterol"; $0.value = 131.25; $0.unit = "mg/dL"
                $0.referenceRange = .init(low: 0, high: 99.5); $0.flag = "H"
            },
            result("b", "2026-03-10", status: "preliminary") {
                $0.name = "hs-CRP"; $0.value = 0.3; $0.comparator = "<"; $0.unit = "mg/L"; $0.referenceRange = .init(high: 3)
            },
            result("c", "2026-03-10") { $0.name = "Culture"; $0.valueOmitted = true },
            result("d", "2026-03-09") { $0.name = "HCV antibody"; $0.text = "non-reactive"; $0.referenceRange = .init(low: 1) },
            result("e", "2026-03-08", status: "entered-in-error") { _ in },
        ]
        for level in ReportDetailLevel.allCases {
            let section = try report(level, "en_US", results)
            XCTAssertNil(section.noDataMessage)
            XCTAssertEqual(section.table?.columns, ["Date", "Test", "Result", "Reference range", "Lab flag"])
            XCTAssertEqual(section.table?.rows, [
                ["Mar 11, 2026", "LDL Cholesterol", "131.25 mg/dL", "0–99.5", "H"],
                ["Mar 10, 2026", "hs-CRP", "<0.3 mg/L (preliminary)", "≤ 3", ""],
                ["Mar 10, 2026", "Culture", "Not shown. See the lab’s report.", "", ""],
                ["Mar 9, 2026", "HCV antibody", "non-reactive", "≥ 1", ""],
            ])
            XCTAssertEqual(section.facts, [ReportFact(label: "Results", value: "4"),
                                           ReportFact(label: "Most recent", value: "Mar 11, 2026")])
        }
        XCTAssertEqual(try report(.summary, "de_DE", results).table?.rows.first?[2], "131,25 mg/dL")
        XCTAssertNotNil(try report(.summary, "en_US", [results[4]]).noDataMessage, "a withdrawn result is not a result")
        XCTAssertFalse(ReportMetric.recommended.contains(.labResults))
    }

    private func date(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
    }
}
