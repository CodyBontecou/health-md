import Foundation

@MainActor
final class AppleClinicianReportDataSource {
    typealias Fetch = (_ date: Date, _ selection: MetricSelectionState, _ timeZone: TimeZone) async throws -> HealthData
    typealias FetchLabRecords = (_ start: Date) async throws -> [LabResults.Record]
    typealias ProgressHandler = (_ completedDays: Int, _ totalDays: Int) -> Void

    private let fetch: Fetch
    private let fetchLabRecords: FetchLabRecords
    private let now: () -> Date
    private let sourceAdapter: AppleClinicianReportSourceAdapter
    private let resolveCaptureContext: (TimeZone) throws -> AppleSleepCaptureContext?

    init(
        fetch: @escaping Fetch,
        fetchLabRecords: @escaping FetchLabRecords = { _ in [] },
        now: @escaping () -> Date = Date.init,
        sourceAdapter: AppleClinicianReportSourceAdapter = AppleClinicianReportSourceAdapter(),
        resolveCaptureContext: @escaping (TimeZone) throws -> AppleSleepCaptureContext? = { _ in nil }
    ) {
        self.fetch = fetch
        self.fetchLabRecords = fetchLabRecords
        self.now = now
        self.sourceAdapter = sourceAdapter
        self.resolveCaptureContext = resolveCaptureContext
    }

    convenience init(healthKitManager: HealthKitManager, now: @escaping () -> Date = Date.init) {
        self.init(fetch: { date, selection, timeZone in
            #if DEBUG
            if TestMode.useHealthKitExportPreviewFixtures {
                return UITestHealthKitFixtures.exportPreviewHealthData(
                    for: date,
                    includeGranularData: true
                )
            }
            #endif

            return try await healthKitManager.fetchHealthData(
                for: date,
                detailPolicy: .detailedTimeSeries,
                metricSelection: selection,
                timeZone: timeZone
            )
        }, fetchLabRecords: { start in
            #if DEBUG
            if TestMode.useHealthKitExportPreviewFixtures { return UITestHealthKitFixtures.labRecords(today: now()) }
            #endif
            // Apple's Health Records prompt, only for a report that includes lab results.
            await healthKitManager.requestLabResultsAuthorization()
            return try await healthKitManager.fetchLabRecords(collectedSince: start)
        }, now: now, resolveCaptureContext: { timeZone in
            let context = AppleSleepCaptureContext.resolve(timeZone: timeZone, attribution: healthKitManager.sleepDayAttribution)
            try context.requireShippedProfile()
            return context
        })
    }

    func load(
        configuration: ReportConfiguration,
        timeZone: TimeZone = .current,
        locale: Locale = .current,
        progress: ProgressHandler = { _, _ in }
    ) async throws -> ClinicianReportInput {
        let captureContext = try resolveCaptureContext(timeZone)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let generationDate = now()
        let normalizedRange = configuration.dateRange.normalized(today: generationDate, calendar: calendar)
        let normalizedConfiguration = ReportConfiguration(
            dateRange: normalizedRange,
            selectedMetrics: configuration.selectedMetrics,
            detailLevel: configuration.detailLevel,
            unitPreference: configuration.unitPreference,
            displayName: configuration.displayName
        )
        let selection = Self.metricSelection(for: normalizedConfiguration.selectedMetrics)
        let copy = ClinicianReportCopy(locale: locale)
        var input = ClinicianReportInput(
            configuration: normalizedConfiguration,
            calendar: calendar,
            generatedAt: generationDate
        )

        // A report of lab results alone reads no daily data.
        let dates = selection.enabledMetrics.isEmpty ? [] : normalizedRange.dates(calendar: calendar)
        progress(0, dates.count)
        for (index, date) in dates.enumerated() {
            try Task.checkCancellation()
            do {
                let healthData = try await AppleSleepCaptureContext.pinned.withValue(captureContext) {
                    try await fetch(date, selection, timeZone)
                }
                try Task.checkCancellation()
                let day = sourceAdapter.adapt(
                    healthData,
                    configuration: normalizedConfiguration,
                    calendar: calendar,
                    copy: copy
                )
                try Task.checkCancellation()
                input.scalarObservations.append(contentsOf: day.scalars)
                input.bloodPressureObservations.append(contentsOf: day.bloodPressure)
                input.dailyValues.append(contentsOf: day.daily)
                input.sleepObservations.append(contentsOf: day.sleep)
                input.workoutObservations.append(contentsOf: day.workouts)
                input.warnings.append(contentsOf: day.warnings)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                input.warnings.append(copy.format(
                    .warning_apple_read_failure_date,
                    Self.isoDate(date, calendar: calendar)
                ))
            }
            progress(index + 1, dates.count)
        }
        if normalizedConfiguration.selectedMetrics.contains(.labResults) {
            do {
                let window = LabResults.Window(start: LabResults.day(normalizedRange.startDate, timeZone: timeZone),
                                               end: LabResults.day(normalizedRange.endDate, timeZone: timeZone))
                input.labResults = LabResults.normalize(
                    try await fetchLabRecords(calendar.startOfDay(for: normalizedRange.startDate)),
                    window: window, timeZone: timeZone
                ).results
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                input.warnings.append(copy.string(.warning_lab_read_failure))
            }
            try Task.checkCancellation()
        }
        input.warnings = input.warnings.uniqued()
        return input
    }

    static func metricSelection(for metrics: Set<ReportMetric>) -> MetricSelectionState {
        let selection = MetricSelectionState()
        selection.deselectAll()
        var ids = Set<String>()
        for metric in metrics {
            switch metric {
            case .bloodPressure:
                ids.formUnion(["blood_pressure_systolic", "blood_pressure_diastolic"])
            case .restingHeartRate: ids.insert("resting_heart_rate")
            case .heartRate: ids.insert("heart_rate_avg")
            case .weight: ids.insert("weight")
            case .bloodGlucose: ids.insert("blood_glucose")
            case .oxygenSaturation: ids.insert("blood_oxygen")
            case .respiratoryRate: ids.insert("respiratory_rate")
            case .bodyTemperature: ids.insert("body_temperature")
            case .sleepDuration: ids.insert("sleep_total")
            case .steps: ids.insert("steps")
            case .workouts: ids.insert("workouts")
            case .labResults: break // read apart from the days, as `LabResults`
            }
        }
        selection.enabledMetrics = ids.intersection(HealthMetrics.availableMetricIDsInCurrentBuild)
        selection.enabledCategories = Set(
            HealthMetrics.availableInCurrentBuild
                .filter { selection.enabledMetrics.contains($0.id) }
                .map { $0.category.rawValue }
        )
        return selection
    }

    private static func isoDate(_ date: Date, calendar: Calendar) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}

private extension Array where Element: Hashable {
    func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
