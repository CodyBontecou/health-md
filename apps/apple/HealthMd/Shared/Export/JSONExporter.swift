import Foundation

nonisolated enum AppleWakeDateJSONError: Error, LocalizedError, Equatable {
    case incompatibleCaptureAuthority
    case incompatibleSessionOwner

    var errorDescription: String? {
        switch self {
        case .incompatibleCaptureAuthority:
            return "wake-date JSON capture authority is incompatible"
        case .incompatibleSessionOwner:
            return "wake-date JSON session owner is incompatible"
        }
    }
}

// MARK: - JSON Export

extension HealthData {
    /// Compatibility convenience for previews and older callers. Production
    /// writers use `toJSONThrowing` so a canonical-record encoding failure can
    /// never be mistaken for a successful daily export.
    func toJSON(customization: FormatCustomization? = nil) -> String {
        do {
            return try toJSONThrowing(customization: customization)
        } catch {
            let timeContext = self.timeContext
            let fallback: [String: Any] = [
                "schema": HealthMdExportSchema.identifier,
                "schema_version": dailySchemaVersion,
                "type": "health-data-serialization-error",
                "time_context": [
                    "calendar_timezone": timeContext.calendarTimeZoneIdentifier,
                    "timestamp_timezone": ExportTimeContext.timestampTimeZoneIdentifier,
                ],
                "serialization_error": [
                    "code": "canonical_export_encoding_failed",
                    "output_complete": false,
                ],
            ]
            guard let data = try? JSONSerialization.data(
                withJSONObject: fallback,
                options: [.prettyPrinted, .sortedKeys]
            ) else {
                return "{\"serialization_error\":{\"code\":\"canonical_export_encoding_failed\",\"output_complete\":false}}"
            }
            return String(data: data, encoding: .utf8) ??
                "{\"serialization_error\":{\"code\":\"canonical_export_encoding_failed\",\"output_complete\":false}}"
        }
    }

    func toJSONThrowing(
        customization: FormatCustomization? = nil,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> String {
        let config = customization ?? FormatCustomization()
        return try toJSONThrowing(
            snapshot: exportSnapshot(customization: config),
            config: config,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
    }

    /// Explicit successor preparation is independent of the production profile
    /// gate. Omitted context retains historical Night begins bytes; a captured
    /// Morning day may never silently become an Apple-v8 document.
    func toJSONDataThrowing(
        customization: FormatCustomization? = nil,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> Data {
        let config = customization ?? FormatCustomization()
        return try toJSONDataThrowing(
            snapshot: exportSnapshot(customization: config),
            config: config,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
    }

    func writeJSONThrowing(
        to stream: OutputStream,
        customization: FormatCustomization? = nil,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> Int {
        let sink = OutputStreamExportByteSink(
            stream: stream,
            mediaType: "application/json"
        )
        try writeJSONThrowing(
            to: sink,
            customization: customization,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
        let descriptor = try sink.finish()
        guard let count = Int(exactly: descriptor.byteCount), count > 0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        return count
    }

    func writeJSONThrowing(
        to sink: ExportByteSink,
        customization: FormatCustomization? = nil,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws {
        let config = customization ?? FormatCustomization()
        try writeJSONThrowing(
            to: sink,
            snapshot: exportSnapshot(customization: config),
            config: config,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
    }

    func toJSONThrowing(
        snapshot: ExportDataSnapshot,
        config: FormatCustomization,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> String {
        let data = try toJSONDataThrowing(
            snapshot: snapshot,
            config: config,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
        guard let value = String(data: data, encoding: .utf8) else {
            throw CocoaError(.fileWriteInapplicableStringEncoding)
        }
        return value
    }

    func toJSONDataThrowing(
        snapshot: ExportDataSnapshot,
        config: FormatCustomization,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> Data {
        let sink = MemoryExportByteSink(mediaType: "application/json")
        try writeJSONThrowing(
            to: sink,
            snapshot: snapshot,
            config: config,
            outputFormatting: outputFormatting,
            captureContext: captureContext
        )
        _ = try sink.finish()
        return sink.data
    }

    /// The same native mapper used by the established writer, without buffering
    /// any workout or nested route/series JSON. Construct and consume on one worker.
    func wakeDateWorkoutJSONArray(captureContext: AppleSleepCaptureContext,
        timeFormat: TimeFormatPreference) throws -> FoundationJSONLazyArray {
        guard captureContext.sleepDayAttribution == .morningEnds, !workouts.isEmpty else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        let source = HealthData(date: date, timeContext: timeContext, workouts: workouts)
        let config = FormatCustomization()
        config.timeFormat = timeFormat
        let root = try source.canonicalJSONObject(snapshot: source.exportSnapshot(customization: config),
            config: config, includeHealthKitRecordArchive: false, captureContext: captureContext,
            includePartialFailures: false)
        guard let records = root["workouts"] as? FoundationJSONLazyArray else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        return records
    }

    func wakeDateStateOfMindJSONArray(captureContext: AppleSleepCaptureContext,
        timeFormat: TimeFormatPreference) throws -> FoundationJSONLazyArray {
        guard captureContext.sleepDayAttribution == .morningEnds, !mindfulness.exportedStateOfMindEntries.isEmpty else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        let config = FormatCustomization()
        config.timeFormat = timeFormat
        let root = try canonicalJSONObject(snapshot: exportSnapshot(customization: config), config: config,
            includeHealthKitRecordArchive: false, captureContext: captureContext, includePartialFailures: false)
        guard let mood = root["mindfulness"] as? [String: Any], let records = mood["stateOfMindEntries"] as? FoundationJSONLazyArray else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        return records
    }

    /// Bounded daily attestation; canonical source bytes are composed independently.
    func aggregateJSONDataThrowing(customization: FormatCustomization,
        captureContext: AppleSleepCaptureContext, includeWorkoutRecords: Bool = true, includeStateOfMindRecords: Bool = true) throws -> Data {
        let sink = MemoryExportByteSink(mediaType: "application/json")
        try writeJSONThrowing(to: sink, snapshot: exportSnapshot(customization: customization),
            config: customization, captureContext: captureContext, includeCanonicalArchive: false, includePartialFailures: false, includeWorkoutRecords: includeWorkoutRecords, includeStateOfMindRecords: includeStateOfMindRecords)
        _ = try sink.finish()
        return sink.data
    }

    func writeJSONThrowing(
        to sink: ExportByteSink,
        snapshot: ExportDataSnapshot,
        config: FormatCustomization,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil,
        includeCanonicalArchive: Bool = true,
        includePartialFailures: Bool = true,
        includeWorkoutRecords: Bool = true,
        includeStateOfMindRecords: Bool = true
    ) throws {
        let object = try canonicalJSONObject(
            snapshot: snapshot,
            config: config,
            includeHealthKitRecordArchive: false,
            captureContext: captureContext,
            includePartialFailures: includePartialFailures,
            includeWorkoutRecords: includeWorkoutRecords,
            includeStateOfMindRecords: includeStateOfMindRecords
        )
        try HealthKitRecordArchiveSerializer.writeDailyJSONObject(
            object,
            archive: includeCanonicalArchive ? snapshot.healthKitRecordArchive : nil,
            to: sink,
            outputFormatting: outputFormatting
        )
    }

    /// Buffered pre-streaming oracle retained for exact differential tests.
    func bufferedJSONDataForParityTesting(
        snapshot: ExportDataSnapshot,
        config: FormatCustomization,
        outputFormatting: JSONSerialization.WritingOptions = [.prettyPrinted, .sortedKeys],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> Data {
        try JSONSerialization.data(
            withJSONObject: materializedFoundationJSON(try canonicalJSONObject(
                snapshot: snapshot,
                config: config,
                includeHealthKitRecordArchive: true,
                captureContext: captureContext
            )),
            options: outputFormatting
        )
    }

    /// Native writer validation, not fresh/durable production acceptance. A
    /// draft context stays draft; no preference or timezone fallback is read.
    private func wakeDateJSONContext(
        snapshot: ExportDataSnapshot,
        captureContext: AppleSleepCaptureContext?
    ) throws -> AppleSleepCaptureContext? {
        let attribution = snapshot.timeContext.sleepDayAttribution ?? .nightBegins
        guard let context = captureContext else {
            guard attribution == .nightBegins else {
                throw AppleWakeDateJSONError.incompatibleCaptureAuthority
            }
            return nil
        }
        // Foundation normalizes UTC to GMT in capture contexts. Normalize a
        // valid source identifier as well; equal offsets at one instant are not
        // enough to admit a different calendar clock (especially across DST).
        guard let sourceZone = TimeZone(identifier: snapshot.timeContext.calendarTimeZoneIdentifier),
              sourceZone.identifier == context.calendarTimeZoneIdentifier,
              context.sleepDayAttribution == attribution else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        if attribution == .nightBegins {
            guard context.exportProfileID == nil || context.exportProfileID == "apple-v8" else {
                throw AppleWakeDateJSONError.incompatibleCaptureAuthority
            }
            return nil
        }
        guard context.exportProfileID == "apple-v11" else {
            throw AppleWakeDateJSONError.incompatibleCaptureAuthority
        }
        guard snapshot.workouts.allSatisfy({
            $0.startTime.timeIntervalSince1970.isFinite && $0.endTime.timeIntervalSince1970.isFinite
                && $0.endTime >= $0.startTime && $0.duration.isFinite && $0.duration >= 0
                && CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: $0.startTime) != nil
                && CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: $0.endTime) != nil
        }) else { throw AppleWakeDateJSONError.incompatibleCaptureAuthority }
        let bounds = snapshot.sleep.sourceSessionBounds
        let sourceStart = bounds == nil ? snapshot.sleep.bedtime : bounds?.start
        let sourceEnd = bounds == nil ? snapshot.sleep.wakeTime : bounds?.end
        guard snapshot.sleep.bedtime == nil || snapshot.sleep.bedtime == sourceStart,
              snapshot.sleep.wakeTime == nil || snapshot.sleep.wakeTime == sourceEnd else {
            throw AppleWakeDateJSONError.incompatibleSessionOwner
        }
        if let start = sourceStart, let end = sourceEnd {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = context.timeZone
            guard start.timeIntervalSince1970.isFinite, end.timeIntervalSince1970.isFinite,
                  start < end, calendar.isDate(end, inSameDayAs: snapshot.date) else {
                throw AppleWakeDateJSONError.incompatibleSessionOwner
            }
            guard CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: start) != nil,
                  CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: end) != nil else {
                throw AppleWakeDateJSONError.incompatibleCaptureAuthority
            }
        } else if snapshot.sleep.hasData || !snapshot.sleep.stages.isEmpty ||
                    sourceStart != nil || sourceEnd != nil {
            throw AppleWakeDateJSONError.incompatibleSessionOwner
        }
        return context
    }

    private func materializedFoundationJSON(_ value: Any) throws -> Any {
        if let lazy = value as? FoundationJSONLazyArray {
            return try lazy.materialized().map(materializedFoundationJSON)
        }
        if let object = value as? [String: Any] {
            return try object.mapValues(materializedFoundationJSON)
        }
        if let array = value as? [Any] {
            return try array.map(materializedFoundationJSON)
        }
        return value
    }

    private func canonicalJSONObject(
        snapshot: ExportDataSnapshot,
        config: FormatCustomization,
        includeHealthKitRecordArchive: Bool,
        captureContext: AppleSleepCaptureContext? = nil,
        includePartialFailures: Bool = true,
        includeWorkoutRecords: Bool = true,
        includeStateOfMindRecords: Bool = true
    ) throws -> [String: Any] {
        let wakeDateContext = try wakeDateJSONContext(snapshot: snapshot, captureContext: captureContext)
        let canonicalDisplayConverter = UnitConverter(preference: .metric)
        let imperialDisplayConverter = UnitConverter(preference: .imperial)
        let metricUnits = Dictionary(uniqueKeysWithValues: snapshot.frontmatterMetrics.keys.compactMap { key -> (String, String)? in
            guard let unit = HealthMetricDataDictionary.unit(for: key, converter: snapshot.converter), !unit.isEmpty else {
                return nil
            }
            return (key, unit)
        })

        var json: [String: Any] = [
            "schema": HealthMdExportSchema.identifier,
            "schema_version": snapshot.dailySchemaVersion,
            "date": snapshot.dateString,
            "type": "health-data",
            "time_context": [
                "calendar_timezone": snapshot.timeContext.calendarTimeZoneIdentifier,
                "timestamp_timezone": ExportTimeContext.timestampTimeZoneIdentifier
            ],
            "unit_system": "metric",
            "units": metricUnits,
            "raw_capture_status": HealthKitRecordArchiveSerializer.captureStatusString(
                snapshot.healthKitRecordCaptureStatus
            )
        ]

        if wakeDateContext == nil, snapshot.detailExpansion != nil {
            json["schema_version"] = AppleDetailExpansionSchema.version
            json["schema_profile"] = AppleDetailExpansionSchema.profile
        }

        if let context = wakeDateContext {
            json["schema_version"] = 11
            json["schema_profile"] = "apple-v11"
            json["date"] = HealthKitDailyOwnershipMetadata.ownerDate(
                for: snapshot.date, calendarTimeZoneIdentifier: context.calendarTimeZoneIdentifier
            )
            json["time_context"] = [
                "calendar_timezone": context.calendarTimeZoneIdentifier,
                "timestamp_timezone": ExportTimeContext.timestampTimeZoneIdentifier,
                "sleep_day_attribution": "morning_ends",
                "sleep_owner_day_rule": "session_end_date",
                "sleep_interval_clipping": "none",
            ]
        }

        let preservesReferencePrecision = wakeDateContext != nil
        let sourceTimestamp: @Sendable (Date) throws -> String = { [preservesReferencePrecision] date in
            guard preservesReferencePrecision else { return CanonicalRFC3339UTC.string(from: date) }
            guard let value = CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: date) else {
                throw AppleWakeDateJSONError.incompatibleCaptureAuthority
            }
            return value
        }
        func sleepTimestamp(_ date: Date) throws -> String {
            try wakeDateContext == nil ? snapshot.formatUTCTimestamp(date) : sourceTimestamp(date)
        }

        func attachMetadata(_ metadata: [String: String], to dict: inout [String: Any]) {
            if !metadata.isEmpty {
                dict["metadata"] = metadata
            }
        }

        func encodedSourceRevision(_ source: HealthKitSourceRevision) -> [String: Any] {
            var dict: [String: Any] = [
                "name": source.name,
                "bundleIdentifier": source.bundleIdentifier
            ]
            if let version = source.version { dict["version"] = version }
            if let productType = source.productType { dict["productType"] = productType }
            if let os = source.operatingSystemVersion {
                dict["operatingSystemVersion"] = [
                    "majorVersion": os.majorVersion,
                    "minorVersion": os.minorVersion,
                    "patchVersion": os.patchVersion
                ]
            }
            return dict
        }

        func encodedDevice(_ device: HealthKitDeviceProvenance) -> [String: Any] {
            var dict: [String: Any] = [:]
            if let value = device.name { dict["name"] = value }
            if let value = device.manufacturer { dict["manufacturer"] = value }
            if let value = device.model { dict["model"] = value }
            if let value = device.hardwareVersion { dict["hardwareVersion"] = value }
            if let value = device.firmwareVersion { dict["firmwareVersion"] = value }
            if let value = device.softwareVersion { dict["softwareVersion"] = value }
            if let value = device.localIdentifier { dict["localIdentifier"] = value }
            if let value = device.udiDeviceIdentifier { dict["udiDeviceIdentifier"] = value }
            return dict
        }

        func encodedTimeSample(_ sample: TimeSample, isoFormatter: ISO8601DateFormatter) throws -> [String: Any] {
            var dict: [String: Any] = [
                "timestamp": wakeDateContext == nil ? isoFormatter.string(from: sample.timestamp)
                    : try sourceTimestamp(sample.timestamp),
                "value": sample.value
            ]
            attachMetadata(sample.metadata, to: &dict)
            return dict
        }

        func encodedBloodPressureSample(_ sample: BloodPressureSample) throws -> [String: Any] {
            var dict: [String: Any] = [
                "timestamp": try sourceTimestamp(sample.startDate),
                "endDate": try sourceTimestamp(sample.endDate),
                "systolic": sample.systolic,
                "diastolic": sample.diastolic,
                "unit": "mmHg"
            ]
            if let uuid = sample.correlationUUID { dict["id"] = uuid.uuidString }
            if let source = sample.sourceRevision { dict["sourceRevision"] = encodedSourceRevision(source) }
            if let device = sample.device { dict["device"] = encodedDevice(device) }
            attachMetadata(sample.metadata, to: &dict)
            return dict
        }

        func addDistanceVariants(_ meters: Double, prefix: String, to dict: inout [String: Any]) {
            dict["\(prefix)Km"] = meters / 1000.0
            dict["\(prefix)Mi"] = meters / 1609.344
        }

        func speedKmh(meters: Double, duration: TimeInterval) -> Double {
            guard meters > 0, duration > 0 else { return 0 }
            return (meters / 1000.0) / (duration / 3600.0)
        }

        func speedMph(meters: Double, duration: TimeInterval) -> Double {
            guard meters > 0, duration > 0 else { return 0 }
            return (meters / 1609.344) / (duration / 3600.0)
        }

        func addWorkoutRateVariants(
            for workoutType: WorkoutType,
            meters: Double,
            duration: TimeInterval,
            to dict: inout [String: Any]
        ) {
            switch workoutType {
            case .swimming:
                if let pace100m = canonicalDisplayConverter.formatSwimPace(meters: meters, duration: duration) {
                    dict["avgPacePer100mFormatted"] = pace100m
                }
                if let pace100yd = imperialDisplayConverter.formatSwimPace(meters: meters, duration: duration) {
                    dict["avgPacePer100ydFormatted"] = pace100yd
                }
            case .cycling, .skatingSports, .snowSports, .waterSports:
                if let speedKmh = canonicalDisplayConverter.formatSpeed(meters: meters, duration: duration) {
                    dict["avgSpeedKmhFormatted"] = speedKmh
                }
                if let speedMph = imperialDisplayConverter.formatSpeed(meters: meters, duration: duration) {
                    dict["avgSpeedMphFormatted"] = speedMph
                }
            default:
                if let paceKm = canonicalDisplayConverter.formatPace(meters: meters, duration: duration) {
                    dict["avgPacePerKmFormatted"] = paceKm
                }
                if let paceMi = imperialDisplayConverter.formatPace(meters: meters, duration: duration) {
                    dict["avgPacePerMiFormatted"] = paceMi
                }
            }
        }

        func addIntervalRateVariants(
            for workoutType: WorkoutType,
            meters: Double,
            duration: TimeInterval,
            to dict: inout [String: Any]
        ) {
            switch workoutType {
            case .swimming:
                if let pace100m = canonicalDisplayConverter.formatSwimPace(meters: meters, duration: duration) {
                    dict["pacePer100mFormatted"] = pace100m
                }
                if let pace100yd = imperialDisplayConverter.formatSwimPace(meters: meters, duration: duration) {
                    dict["pacePer100ydFormatted"] = pace100yd
                }
            case .cycling, .skatingSports, .snowSports, .waterSports:
                if let speedKmh = canonicalDisplayConverter.formatSpeed(meters: meters, duration: duration) {
                    dict["speedKmhFormatted"] = speedKmh
                }
                if let speedMph = imperialDisplayConverter.formatSpeed(meters: meters, duration: duration) {
                    dict["speedMphFormatted"] = speedMph
                }
            default:
                if let paceKm = canonicalDisplayConverter.formatPace(meters: meters, duration: duration) {
                    dict["pacePerKmFormatted"] = paceKm
                }
                if let paceMi = imperialDisplayConverter.formatPace(meters: meters, duration: duration) {
                    dict["pacePerMiFormatted"] = paceMi
                }
            }
        }

        // Sleep
        if snapshot.sleep.hasData || (wakeDateContext != nil && !snapshot.sleep.stages.isEmpty) {
            var sleepDict: [String: Any] = [:]
            if snapshot.sleep.totalDurationSeconds > 0 {
                sleepDict["totalDuration"] = snapshot.sleep.totalDurationSeconds
                sleepDict["totalDurationFormatted"] = formatDuration(snapshot.sleep.totalDurationSeconds)
            }
            if let bedtime = snapshot.sleep.bedtime {
                sleepDict["bedtime"] = snapshot.formatCalendarTime(bedtime)
                sleepDict["bedtimeISO"] = try sleepTimestamp(bedtime)
            }
            if let wake = snapshot.sleep.wakeTime {
                sleepDict["wakeTime"] = snapshot.formatCalendarTime(wake)
                sleepDict["wakeTimeISO"] = try sleepTimestamp(wake)
            }
            if snapshot.sleep.deepSleepSeconds > 0 {
                sleepDict["deepSleep"] = snapshot.sleep.deepSleepSeconds
                sleepDict["deepSleepFormatted"] = formatDuration(snapshot.sleep.deepSleepSeconds)
            }
            if snapshot.sleep.remSleepSeconds > 0 {
                sleepDict["remSleep"] = snapshot.sleep.remSleepSeconds
                sleepDict["remSleepFormatted"] = formatDuration(snapshot.sleep.remSleepSeconds)
            }
            if snapshot.sleep.coreSleepSeconds > 0 {
                sleepDict["coreSleep"] = snapshot.sleep.coreSleepSeconds
                sleepDict["coreSleepFormatted"] = formatDuration(snapshot.sleep.coreSleepSeconds)
            }
            if snapshot.sleep.awakeSeconds > 0 {
                sleepDict["awakeTime"] = snapshot.sleep.awakeSeconds
                sleepDict["awakeTimeFormatted"] = formatDuration(snapshot.sleep.awakeSeconds)
            }
            if snapshot.sleep.inBedSeconds > 0 {
                sleepDict["inBedTime"] = snapshot.sleep.inBedSeconds
                sleepDict["inBedTimeFormatted"] = formatDuration(snapshot.sleep.inBedSeconds)
            }
            if !snapshot.sleep.stages.isEmpty {
                // apple-v12 adds per-stage source attribution; apple-v8 stage objects are unchanged.
                let attributesSources = snapshot.detailExpansion != nil
                sleepDict["sleepStages"] = FoundationJSONLazyArray(snapshot.sleep.stages) { stage -> [String: Any] in
                    var dict: [String: Any] = [
                        "stage": stage.stage,
                        "startDate": try sleepTimestamp(stage.startDate),
                        "endDate": try sleepTimestamp(stage.endDate),
                        "durationSeconds": stage.endDate.timeIntervalSince(stage.startDate)
                    ]
                    attachMetadata(stage.metadata, to: &dict)
                    if attributesSources {
                        if let uuid = stage.sourceUUID { dict["sourceUUID"] = uuid.uuidString }
                        if let source = stage.source { dict["source"] = source }
                        if let sourceName = stage.sourceName { dict["sourceName"] = sourceName }
                    }
                    return dict
                }
            }
            if let session = snapshot.sleep.sessionSamples, !session.isEmpty {
                // Readings from bedtime to wake time, including after midnight. A labelled
                // copy: heart/vitals sample arrays and daily aggregates are unchanged.
                var sessionDict: [String: Any] = [:]
                let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
                for (key, samples) in [
                    ("heartRateSamples", session.heartRateSamples), ("hrvSamples", session.hrvSamples),
                    ("respiratoryRateSamples", session.respiratoryRateSamples),
                    ("bloodOxygenSamples", session.bloodOxygenSamples),
                ] where !samples.isEmpty {
                    sessionDict[key] = FoundationJSONLazyArray(samples) { sample -> [String: Any] in
                        try encodedTimeSample(sample, isoFormatter: isoFormatter)
                    }
                }
                sleepDict["sessionSamples"] = sessionDict
            }
            json["sleep"] = sleepDict
        }

        // Activity
        if snapshot.activity.hasData || snapshot.hasCategoryData(.activity) {
            var activityDict: [String: Any] = [:]
            if let steps = snapshot.activity.steps {
                activityDict["steps"] = steps
            }
            if let calories = snapshot.activity.activeCalories {
                activityDict["activeCalories"] = calories
            }
            if let basal = snapshot.activity.basalEnergyBurned {
                activityDict["basalEnergyBurned"] = basal
            }
            if let exercise = snapshot.activity.exerciseMinutes {
                activityDict["exerciseMinutes"] = exercise
            }
            if let standTimeMinutes = snapshot.activity.standTimeMinutes {
                activityDict["standTimeMinutes"] = standTimeMinutes
            }
            if let standHours = snapshot.activity.standHours {
                activityDict["standHours"] = standHours
            }
            if let flights = snapshot.activity.flightsClimbed {
                activityDict["flightsClimbed"] = flights
            }
            if let distance = snapshot.activity.walkingRunningDistanceMeters {
                activityDict["walkingRunningDistance"] = distance
                activityDict["walkingRunningDistanceKm"] = distance / 1000
                activityDict["walkingRunningDistanceMi"] = distance / 1609.344
            }
            if let cycling = snapshot.activity.cyclingDistanceMeters {
                activityDict["cyclingDistance"] = cycling
                activityDict["cyclingDistanceKm"] = cycling / 1000
                activityDict["cyclingDistanceMi"] = cycling / 1609.344
            }
            if let swimming = snapshot.activity.swimmingDistanceMeters {
                activityDict["swimmingDistance"] = swimming
            }
            if let strokes = snapshot.activity.swimmingStrokes {
                activityDict["swimmingStrokes"] = strokes
            }
            if let pushes = snapshot.activity.wheelchairPushes {
                activityDict["pushCount"] = pushes
            }
            if let vo2 = snapshot.activity.vo2Max {
                activityDict["vo2Max"] = vo2
                if let sourceUUID = snapshot.activity.vo2MaxSourceUUID {
                    activityDict["vo2MaxSourceUUID"] = sourceUUID.uuidString
                }
                if let startDate = snapshot.activity.vo2MaxSourceStartDate {
                    activityDict["vo2MaxSourceStartDate"] = try sourceTimestamp(startDate)
                }
                if let endDate = snapshot.activity.vo2MaxSourceEndDate {
                    activityDict["vo2MaxSourceEndDate"] = try sourceTimestamp(endDate)
                }
                if let carriedForward = snapshot.activity.vo2MaxCarriedForward {
                    activityDict["vo2MaxCarriedForward"] = carriedForward
                }
                if let ageSeconds = snapshot.activity.vo2MaxAgeSeconds {
                    activityDict["vo2MaxAgeSeconds"] = ageSeconds
                }
            }
            if let wheelchair = snapshot.activity.wheelchairDistanceMeters {
                activityDict["wheelchairDistance"] = wheelchair
                activityDict["wheelchairDistanceKm"] = wheelchair / 1000
                activityDict["wheelchairDistanceMi"] = wheelchair / 1609.344
            }
            if let snow = snapshot.activity.downhillSnowSportsDistanceMeters {
                activityDict["downhillSnowSportsDistance"] = snow
                activityDict["downhillSnowSportsDistanceKm"] = snow / 1000
                activityDict["downhillSnowSportsDistanceMi"] = snow / 1609.344
            }
            if let v = snapshot.frontmatterMetrics["move_minutes"] { activityDict["moveMinutes"] = Int(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["physical_effort"] { activityDict["physicalEffort"] = Double(v) ?? 0 }
            json["activity"] = activityDict
        }

        // Heart
        if snapshot.heart.hasData || snapshot.hasCategoryData(.heart)
            || (wakeDateContext != nil && (!snapshot.heart.heartRateSamples.isEmpty || !snapshot.heart.hrvSamples.isEmpty)) {
            var heartDict: [String: Any] = [:]
            if let hr = snapshot.heart.restingHeartRate {
                heartDict["restingHeartRate"] = hr
            }
            if let walkingHR = snapshot.heart.walkingHeartRateAverage {
                heartDict["walkingHeartRateAverage"] = walkingHR
            }
            if let avgHR = snapshot.heart.averageHeartRate {
                heartDict["averageHeartRate"] = avgHR
            }
            if let minHR = snapshot.heart.minHeartRate {
                heartDict["heartRateMin"] = minHR
            }
            if let maxHR = snapshot.heart.maxHeartRate {
                heartDict["heartRateMax"] = maxHR
            }
            if let hrv = snapshot.heart.hrvMilliseconds {
                heartDict["hrv"] = hrv
            }
            if let v = snapshot.frontmatterMetrics["heart_rate_recovery"] { heartDict["heartRateRecovery"] = Int(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["afib_burden_percent"] { heartDict["atrialFibrillationBurdenPercent"] = Double(v) ?? 0 }
            if !snapshot.heart.heartRateSamples.isEmpty {
                let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
                heartDict["heartRateSamples"] = FoundationJSONLazyArray(snapshot.heart.heartRateSamples) { sample -> [String: Any] in
                    try encodedTimeSample(sample, isoFormatter: isoFormatter)
                }
            }
            if !snapshot.heart.hrvSamples.isEmpty {
                let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
                heartDict["hrvSamples"] = FoundationJSONLazyArray(snapshot.heart.hrvSamples) { sample -> [String: Any] in
                    try encodedTimeSample(sample, isoFormatter: isoFormatter)
                }
            }
            json["heart"] = heartDict
        }

        // Vitals (daily aggregates)
        if snapshot.vitals.hasData || snapshot.hasCategoryData(.vitals) || snapshot.hasCategoryData(.respiratory)
            || (wakeDateContext != nil && (!snapshot.vitals.bloodOxygenSamples.isEmpty
                || !snapshot.vitals.bloodGlucoseSamples.isEmpty || !snapshot.vitals.respiratoryRateSamples.isEmpty)) {
            var vitalsDict: [String: Any] = [:]

            // Respiratory Rate
            if let rrAvg = snapshot.vitals.respiratoryRateAvg {
                vitalsDict["respiratoryRateAvg"] = rrAvg
                vitalsDict["respiratoryRate"] = rrAvg // backward compatibility
            }
            if let rrMin = snapshot.vitals.respiratoryRateMin {
                vitalsDict["respiratoryRateMin"] = rrMin
            }
            if let rrMax = snapshot.vitals.respiratoryRateMax {
                vitalsDict["respiratoryRateMax"] = rrMax
            }

            // Blood Oxygen / SpO2
            if let spo2Avg = snapshot.vitals.bloodOxygenAvg {
                vitalsDict["bloodOxygenAvg"] = spo2Avg
                vitalsDict["bloodOxygen"] = spo2Avg // backward compatibility
                vitalsDict["bloodOxygenPercent"] = spo2Avg * 100
            }
            if let spo2Min = snapshot.vitals.bloodOxygenMin {
                vitalsDict["bloodOxygenMin"] = spo2Min
                vitalsDict["bloodOxygenMinPercent"] = spo2Min * 100
            }
            if let spo2Max = snapshot.vitals.bloodOxygenMax {
                vitalsDict["bloodOxygenMax"] = spo2Max
                vitalsDict["bloodOxygenMaxPercent"] = spo2Max * 100
            }

            // Body Temperature
            if let tempAvg = snapshot.vitals.bodyTemperatureAvgCelsius {
                vitalsDict["bodyTemperatureAvg"] = tempAvg
                vitalsDict["bodyTemperature"] = tempAvg // backward compatibility
            }
            if let tempMin = snapshot.vitals.bodyTemperatureMinCelsius {
                vitalsDict["bodyTemperatureMin"] = tempMin
            }
            if let tempMax = snapshot.vitals.bodyTemperatureMaxCelsius {
                vitalsDict["bodyTemperatureMax"] = tempMax
            }

            // Blood Pressure Systolic
            if let systolicAvg = snapshot.vitals.bloodPressureSystolicAvg {
                vitalsDict["bloodPressureSystolicAvg"] = systolicAvg
                vitalsDict["bloodPressureSystolic"] = systolicAvg // backward compatibility
            }
            if let systolicMin = snapshot.vitals.bloodPressureSystolicMin {
                vitalsDict["bloodPressureSystolicMin"] = systolicMin
            }
            if let systolicMax = snapshot.vitals.bloodPressureSystolicMax {
                vitalsDict["bloodPressureSystolicMax"] = systolicMax
            }

            // Blood Pressure Diastolic
            if let diastolicAvg = snapshot.vitals.bloodPressureDiastolicAvg {
                vitalsDict["bloodPressureDiastolicAvg"] = diastolicAvg
                vitalsDict["bloodPressureDiastolic"] = diastolicAvg // backward compatibility
            }
            if let diastolicMin = snapshot.vitals.bloodPressureDiastolicMin {
                vitalsDict["bloodPressureDiastolicMin"] = diastolicMin
            }
            if let diastolicMax = snapshot.vitals.bloodPressureDiastolicMax {
                vitalsDict["bloodPressureDiastolicMax"] = diastolicMax
            }

            // Blood Glucose
            if let glucoseAvg = snapshot.vitals.bloodGlucoseAvg {
                vitalsDict["bloodGlucoseAvg"] = glucoseAvg
                vitalsDict["bloodGlucose"] = glucoseAvg // backward compatibility
            }
            if let glucoseMin = snapshot.vitals.bloodGlucoseMin {
                vitalsDict["bloodGlucoseMin"] = glucoseMin
            }
            if let glucoseMax = snapshot.vitals.bloodGlucoseMax {
                vitalsDict["bloodGlucoseMax"] = glucoseMax
            }

            // Additional vitals from frontmatter
            if let v = snapshot.frontmatterMetrics["basal_body_temperature"] { vitalsDict["basalBodyTemperature"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["wrist_temperature"] { vitalsDict["wristTemperature"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["electrodermal_activity"] { vitalsDict["electrodermalActivity"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["forced_vital_capacity_l"] { vitalsDict["forcedVitalCapacityL"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["fev1_l"] { vitalsDict["fev1L"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["peak_expiratory_flow"] { vitalsDict["peakExpiratoryFlow"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["inhaler_usage"] { vitalsDict["inhalerUsage"] = Int(v) ?? 0 }

            let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
            if !snapshot.vitals.bloodOxygenSamples.isEmpty {
                vitalsDict["bloodOxygenSamples"] = FoundationJSONLazyArray(snapshot.vitals.bloodOxygenSamples) { sample -> [String: Any] in
                    try encodedTimeSample(sample, isoFormatter: isoFormatter)
                }
            }
            if !snapshot.vitals.bloodGlucoseSamples.isEmpty {
                vitalsDict["bloodGlucoseSamples"] = FoundationJSONLazyArray(snapshot.vitals.bloodGlucoseSamples) { sample -> [String: Any] in
                    try encodedTimeSample(sample, isoFormatter: isoFormatter)
                }
            }
            if !snapshot.vitals.respiratoryRateSamples.isEmpty {
                vitalsDict["respiratoryRateSamples"] = FoundationJSONLazyArray(snapshot.vitals.respiratoryRateSamples) { sample -> [String: Any] in
                    try encodedTimeSample(sample, isoFormatter: isoFormatter)
                }
            }
            if !snapshot.vitals.bloodPressureSamples.isEmpty {
                vitalsDict["bloodPressureSamples"] = FoundationJSONLazyArray(snapshot.vitals.bloodPressureSamples) { sample -> [String: Any] in
                    try encodedBloodPressureSample(sample)
                }
            }
            json["vitals"] = vitalsDict
        }

        // Body
        if snapshot.body.hasData {
            var bodyDict: [String: Any] = [:]
            if let weight = snapshot.body.weightKg {
                bodyDict["weight"] = weight
            }
            if let height = snapshot.body.heightMeters {
                bodyDict["height"] = height
            }
            if let bmi = snapshot.body.bmi {
                bodyDict["bmi"] = bmi
            }
            if let bodyFat = snapshot.body.bodyFatRatio {
                bodyDict["bodyFatPercentage"] = bodyFat
                bodyDict["bodyFatPercent"] = bodyFat * 100
            }
            if let lean = snapshot.body.leanBodyMassKg {
                bodyDict["leanBodyMass"] = lean
            }
            if let waist = snapshot.body.waistCircumferenceMeters {
                bodyDict["waistCircumference"] = waist * 100 // Convert to cm
            }
            json["body"] = bodyDict
        }

        // Nutrition
        if snapshot.nutrition.hasData || snapshot.hasCategoryData(.nutrition) {
            var nutritionDict: [String: Any] = [:]
            if let energy = snapshot.nutrition.dietaryEnergyKcal {
                nutritionDict["dietaryEnergy"] = energy
            }
            if let protein = snapshot.nutrition.proteinGrams {
                nutritionDict["protein"] = protein
            }
            if let carbs = snapshot.nutrition.carbohydratesGrams {
                nutritionDict["carbohydrates"] = carbs
            }
            if let fat = snapshot.nutrition.fatGrams {
                nutritionDict["fat"] = fat
            }
            if let saturatedFat = snapshot.nutrition.saturatedFatGrams {
                nutritionDict["saturatedFat"] = saturatedFat
            }
            if let fiber = snapshot.nutrition.fiberGrams {
                nutritionDict["fiber"] = fiber
            }
            if let sugar = snapshot.nutrition.sugarGrams {
                nutritionDict["sugar"] = sugar
            }
            if let sodium = snapshot.nutrition.sodiumMg {
                nutritionDict["sodium"] = sodium
            }
            if let cholesterol = snapshot.nutrition.cholesterolMg {
                nutritionDict["cholesterol"] = cholesterol
            }
            if let water = snapshot.nutrition.waterLiters {
                nutritionDict["water"] = water
            }
            if let caffeine = snapshot.nutrition.caffeineMg {
                nutritionDict["caffeine"] = caffeine
            }
            if let v = snapshot.frontmatterMetrics["monounsaturated_fat_g"] { nutritionDict["monounsaturatedFat"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["polyunsaturated_fat_g"] { nutritionDict["polyunsaturatedFat"] = Double(v) ?? 0 }
            json["nutrition"] = nutritionDict
        }

        // Mindfulness
        if snapshot.mindfulness.hasData {
            var mindfulnessDict: [String: Any] = [:]
            if let minutes = snapshot.mindfulness.mindfulMinutes {
                mindfulnessDict["mindfulMinutes"] = minutes
            }
            if let sessions = snapshot.mindfulness.mindfulSessions {
                mindfulnessDict["mindfulSessions"] = sessions
            }

            if let avgValence = snapshot.mindfulness.averageValence {
                mindfulnessDict["averageValence"] = avgValence
                mindfulnessDict["averageValencePercent"] = snapshot.mindfulness.averageValencePercent
            }

            if !snapshot.mindfulness.dailyMoods.isEmpty {
                mindfulnessDict["dailyMoodCount"] = snapshot.mindfulness.dailyMoods.count
                if let avgDailyValence = snapshot.mindfulness.averageDailyMoodValence {
                    mindfulnessDict["averageDailyMoodValence"] = avgDailyValence
                }
            }

            if !snapshot.mindfulness.momentaryEmotions.isEmpty {
                mindfulnessDict["momentaryEmotionCount"] = snapshot.mindfulness.momentaryEmotions.count
            }

            if !snapshot.mindfulness.stateOfMindEntries.isEmpty {
                mindfulnessDict["stateOfMindCount"] = snapshot.mindfulness.stateOfMindEntries.count
                if !snapshot.mindfulness.emotionLabels.isEmpty {
                    mindfulnessDict["emotionLabels"] = snapshot.mindfulness.emotionLabels
                }
                if !snapshot.mindfulness.associations.isEmpty {
                    mindfulnessDict["associations"] = snapshot.mindfulness.associations
                }

                if includeStateOfMindRecords {
                    let entriesArray = FoundationJSONLazyArray(snapshot.mindfulness.stateOfMindEntries) { entry -> [String: Any] in
                        var entryDict: [String: Any] = [
                            "id": entry.id.uuidString,
                            "timestamp": try sourceTimestamp(entry.timestamp),
                            "endDate": try sourceTimestamp(entry.endDate),
                            "displayTime": snapshot.formatCalendarTime(entry.timestamp),
                            "kind": entry.kind.rawValue,
                            "valence": entry.valence,
                            "valencePercent": entry.valencePercent,
                            "valenceDescription": entry.valenceDescription
                        ]
                        if let source = entry.sourceRevision {
                            entryDict["sourceRevision"] = encodedSourceRevision(source)
                        }
                        if let device = entry.device {
                            entryDict["device"] = encodedDevice(device)
                        }
                        if !entry.labels.isEmpty {
                            entryDict["labels"] = entry.labels
                        }
                        if !entry.associations.isEmpty {
                            entryDict["associations"] = entry.associations
                        }
                        attachMetadata(entry.metadata, to: &entryDict)
                        return entryDict
                    }
                    mindfulnessDict["stateOfMindEntries"] = entriesArray
                }
            }

            json["mindfulness"] = mindfulnessDict
        }

        // Mobility
        if snapshot.mobility.hasData || snapshot.hasCategoryData(.mobility) {
            var mobilityDict: [String: Any] = [:]
            if let speed = snapshot.mobility.walkingSpeedMps {
                mobilityDict["walkingSpeed"] = speed
            }
            if let stepLength = snapshot.mobility.walkingStepLengthMeters {
                mobilityDict["walkingStepLength"] = stepLength
            }
            if let doubleSupport = snapshot.mobility.walkingDoubleSupportRatio {
                mobilityDict["walkingDoubleSupportPercentage"] = doubleSupport
            }
            if let asymmetry = snapshot.mobility.walkingAsymmetryRatio {
                mobilityDict["walkingAsymmetryPercentage"] = asymmetry
            }
            if let ascent = snapshot.mobility.stairAscentSpeedMps {
                mobilityDict["stairAscentSpeed"] = ascent
            }
            if let descent = snapshot.mobility.stairDescentSpeedMps {
                mobilityDict["stairDescentSpeed"] = descent
            }
            if let sixMin = snapshot.mobility.sixMinuteWalkDistanceMeters {
                mobilityDict["sixMinuteWalkDistance"] = sixMin
            }
            if let v = snapshot.frontmatterMetrics["walking_steadiness_percent"] { mobilityDict["walkingSteadinessPercent"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["running_speed"] { mobilityDict["runningSpeed"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["running_stride_length_m"] { mobilityDict["runningStrideLengthM"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["running_ground_contact_ms"] { mobilityDict["runningGroundContactMs"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["running_vertical_oscillation_cm"] { mobilityDict["runningVerticalOscillationCm"] = Double(v) ?? 0 }
            if let v = snapshot.frontmatterMetrics["running_power_w"] { mobilityDict["runningPowerW"] = Double(v) ?? 0 }
            json["mobility"] = mobilityDict
        }

        // Hearing
        if snapshot.hearing.hasData {
            var hearingDict: [String: Any] = [:]
            if let headphone = snapshot.hearing.headphoneAudioLevelDb {
                hearingDict["headphoneAudioLevel"] = headphone
            }
            if let environmental = snapshot.hearing.environmentalSoundLevelDb {
                hearingDict["environmentalSoundLevel"] = environmental
            }
            json["hearing"] = hearingDict
        }

        // Workouts
        if includeWorkoutRecords, !snapshot.workouts.isEmpty {
            let workoutISOFormatter = ExportDateFormatting.utcISO8601Formatter()
            func workoutTimestamp(_ date: Date) throws -> String {
                try wakeDateContext == nil ? workoutISOFormatter.string(from: date) : sourceTimestamp(date)
            }
            func workoutNumber(_ value: Double) -> Any {
                if wakeDateContext == nil { return Int(value.rounded()) }
                return value
            }
            let workoutsArray = FoundationJSONLazyArray(snapshot.workouts) { workout in
                var workoutDict: [String: Any] = [
                    "id": (workout.sourceUUID ?? workout.id).uuidString,
                    "type": workout.workoutTypeName,
                    "sport": workout.workoutSportName,
                    "startTime": snapshot.formatCalendarTime(workout.startTime),
                    "startTimeISO": try sourceTimestamp(workout.startTime),
                    "endTimeISO": try sourceTimestamp(workout.endTime),
                    "duration": workout.duration,
                    "elapsedDuration": workout.endTime.timeIntervalSince(workout.startTime),
                    "durationFormatted": formatDurationShort(workout.duration)
                ]
                if let source = workout.sourceRevision {
                    workoutDict["sourceRevision"] = encodedSourceRevision(source)
                }
                if let device = workout.device {
                    workoutDict["device"] = encodedDevice(device)
                }
                if let healthKitActivityType = workout.healthKitActivityType {
                    workoutDict["healthKitActivityType"] = healthKitActivityType
                }
                if let rawValue = workout.healthKitActivityTypeRawValue {
                    workoutDict["healthKitActivityTypeRawValue"] = NSNumber(value: rawValue)
                }
                if let isIndoor = workout.isIndoor {
                    workoutDict["isIndoor"] = isIndoor
                    workoutDict["locationType"] = isIndoor ? "indoor" : "outdoor"
                } else if !workout.route.isEmpty {
                    workoutDict["locationType"] = "outdoor"
                }
                if !workout.metadata.isEmpty {
                    workoutDict["metadata"] = workout.metadata
                }
                if let distance = workout.distance, distance > 0 {
                    workoutDict["distance"] = distance
                    addDistanceVariants(distance, prefix: "distance", to: &workoutDict)
                    workoutDict["speedKmh"] = speedKmh(meters: distance, duration: workout.duration)
                    workoutDict["speedMph"] = speedMph(meters: distance, duration: workout.duration)
                    workoutDict["distanceFormatted"] = canonicalDisplayConverter.formatDistance(distance)
                    addWorkoutRateVariants(for: workout.workoutType, meters: distance, duration: workout.duration, to: &workoutDict)
                    if let rate = workout.paceOrSpeed(using: canonicalDisplayConverter) {
                        let key = rate.label == "Avg Speed" ? "avgSpeedFormatted" : "avgPaceFormatted"
                        workoutDict[key] = rate.value
                    }
                }
                if let calories = workout.calories, calories > 0 {
                    workoutDict["calories"] = calories
                }
                if let avgHR = workout.avgHeartRate {
                    workoutDict["avgHeartRate"] = workoutNumber(avgHR)
                }
                if let maxHR = workout.maxHeartRate {
                    workoutDict["maxHeartRate"] = workoutNumber(maxHR)
                }
                if let minHR = workout.minHeartRate {
                    workoutDict["minHeartRate"] = workoutNumber(minHR)
                }
                if let cadence = workout.avgRunningCadence {
                    workoutDict["avgRunningCadence"] = workoutNumber(cadence)
                }
                if let stride = workout.avgStrideLength {
                    workoutDict["avgStrideLength"] = stride
                }
                if let gct = workout.avgGroundContactTime {
                    workoutDict["avgGroundContactTime"] = workoutNumber(gct)
                }
                if let vertOsc = workout.avgVerticalOscillation {
                    workoutDict["avgVerticalOscillation"] = vertOsc
                }
                if let cyclingCadence = workout.avgCyclingCadence {
                    workoutDict["avgCyclingCadence"] = workoutNumber(cyclingCadence)
                }
                if let avgPow = workout.avgPower {
                    workoutDict["avgPower"] = workoutNumber(avgPow)
                }
                if let maxPow = workout.maxPower {
                    workoutDict["maxPower"] = workoutNumber(maxPow)
                }
                if let effort = workout.effortScore {
                    workoutDict["effortScore"] = effort
                }
                if let estimated = workout.estimatedEffortScore {
                    workoutDict["estimatedEffortScore"] = estimated
                }
                if let elevation = workout.elevationGainMeters {
                    workoutDict["elevationGainMeters"] = elevation
                }
                if let elevationLoss = workout.elevationLossMeters {
                    workoutDict["elevationLossMeters"] = elevationLoss
                }
                if !workout.laps.isEmpty {
                    workoutDict["laps"] = FoundationJSONLazyArray(Array(workout.laps.enumerated())) { (i, lap) -> [String: Any] in
                        var dict: [String: Any] = [
                            "index": i + 1,
                            "startTimeISO": try workoutTimestamp(lap.startDate),
                            "endTimeISO": try workoutTimestamp(lap.endDate),
                            "duration": lap.duration,
                        ]
                        if let d = lap.distanceMeters {
                            dict["distance"] = d
                            addDistanceVariants(d, prefix: "distance", to: &dict)
                            if d > 0 {
                                dict["speedKmh"] = speedKmh(meters: d, duration: lap.duration)
                                dict["speedMph"] = speedMph(meters: d, duration: lap.duration)
                                addIntervalRateVariants(for: workout.workoutType, meters: d, duration: lap.duration, to: &dict)
                                if let pace = canonicalDisplayConverter.formatPace(meters: d, duration: lap.duration) {
                                    dict["paceFormatted"] = pace
                                }
                            }
                        }
                        return dict
                    }
                }
                if !workout.splits.isEmpty {
                    workoutDict["splits"] = FoundationJSONLazyArray(workout.splits) { split -> [String: Any] in
                        var dict: [String: Any] = [
                            "index": split.index,
                            "startTimeISO": try workoutTimestamp(split.startDate),
                            "endTimeISO": try workoutTimestamp(split.startDate.addingTimeInterval(split.duration)),
                            "duration": split.duration,
                            "distance": split.distanceMeters,
                        ]
                        addDistanceVariants(split.distanceMeters, prefix: "distance", to: &dict)
                        dict["speedKmh"] = speedKmh(meters: split.distanceMeters, duration: split.duration)
                        dict["speedMph"] = speedMph(meters: split.distanceMeters, duration: split.duration)
                        addIntervalRateVariants(for: workout.workoutType, meters: split.distanceMeters, duration: split.duration, to: &dict)
                        if let pace = canonicalDisplayConverter.formatPace(meters: split.distanceMeters, duration: split.duration) {
                            dict["paceFormatted"] = pace
                        }
                        if let hr = split.avgHeartRate {
                            dict["avgHeartRate"] = workoutNumber(hr)
                        }
                        return dict
                    }
                }
                if !workout.route.isEmpty {
                    workoutDict["route"] = FoundationJSONLazyArray(workout.route) { p -> [String: Any] in
                        var dict: [String: Any] = [
                            "timestamp": wakeDateContext == nil ? ExportDateFormatting.utcTimestamp(p.timestamp) : try sourceTimestamp(p.timestamp),
                            "latitude": p.latitude,
                            "longitude": p.longitude,
                        ]
                        if let alt = p.altitudeMeters { dict["altitude"] = alt }
                        if let speed = p.speedMps { dict["speedMps"] = speed }
                        if let course = p.courseDegrees { dict["courseDegrees"] = course }
                        if let acc = p.horizontalAccuracyMeters { dict["horizontalAccuracyMeters"] = acc }
                        return dict
                    }
                }
                if !workout.timeSeries.isEmpty {
                    let iso = ExportDateFormatting.utcISO8601Formatter()
                    func encodeSamples(_ samples: [TimeSeriesSample]) -> FoundationJSONLazyArray {
                        FoundationJSONLazyArray(samples) { sample in
                            var dict: [String: Any] = [
                                "timestamp": wakeDateContext == nil ? iso.string(from: sample.timestamp) : try sourceTimestamp(sample.timestamp),
                                "value": sample.value
                            ]
                            if !sample.metadata.isEmpty { dict["metadata"] = sample.metadata }
                            return dict
                        }
                    }
                    var ts: [String: Any] = [:]
                    let series = workout.timeSeries
                    if !series.heartRate.isEmpty            { ts["heartRate"] = encodeSamples(series.heartRate) }
                    if !series.speed.isEmpty                { ts["speed"] = encodeSamples(series.speed) }
                    if !series.power.isEmpty                { ts["power"] = encodeSamples(series.power) }
                    if !series.cadence.isEmpty              { ts["cadence"] = encodeSamples(series.cadence) }
                    if !series.strideLength.isEmpty         { ts["strideLength"] = encodeSamples(series.strideLength) }
                    if !series.groundContactTime.isEmpty    { ts["groundContactTime"] = encodeSamples(series.groundContactTime) }
                    if !series.verticalOscillation.isEmpty  { ts["verticalOscillation"] = encodeSamples(series.verticalOscillation) }
                    if !series.altitude.isEmpty             { ts["altitude"] = encodeSamples(series.altitude) }
                    workoutDict["timeSeries"] = ts
                }
                return workoutDict
            }
            json["workouts"] = workoutsArray
        }

        // Reproductive Health
        if snapshot.reproductiveHealth.hasData {
            var dict: [String: Any] = [:]
            for m in snapshot.metricsForCategory(.reproductiveHealth) {
                dict[m.key] = m.value
            }
            json["reproductiveHealth"] = dict
        }

        // Cycling Performance
        if snapshot.cyclingPerformance.hasData {
            var dict: [String: Any] = [:]
            for m in snapshot.metricsForCategory(.cycling) {
                dict[m.key] = Double(m.value) ?? m.value
            }
            json["cyclingPerformance"] = dict
        }

        // Vitamins
        if snapshot.vitamins.hasData {
            var dict: [String: Any] = [:]
            for m in snapshot.metricsForCategory(.vitamins) {
                dict[m.key] = Double(m.value) ?? 0
            }
            json["vitamins"] = dict
        }

        // Minerals
        if snapshot.minerals.hasData {
            var dict: [String: Any] = [:]
            for m in snapshot.metricsForCategory(.minerals) {
                dict[m.key] = Double(m.value) ?? 0
            }
            json["minerals"] = dict
        }

        // Symptoms
        if snapshot.symptoms.hasData {
            json["symptoms"] = snapshot.symptoms.counts
        }

        // Medications
        if snapshot.medications.hasData {
            let medications = snapshot.medications
            let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
            var dict: [String: Any] = [
                "medicationCount": medications.medications.count,
                "activeMedicationCount": medications.activeMedications.count,
                "archivedMedicationCount": medications.archivedMedications.count,
                "doseEventCount": medications.doseEvents.count,
                "takenDoseCount": medications.takenDoseEvents.count,
                "skippedDoseCount": medications.skippedDoseEvents.count
            ]

            if !medications.medications.isEmpty {
                let sortedMedications = medications.medications.sorted { lhs, rhs in
                    if lhs.exportName == rhs.exportName {
                        return lhs.conceptIdentifier < rhs.conceptIdentifier
                    }
                    return lhs.exportName < rhs.exportName
                }
                dict["medications"] = FoundationJSONLazyArray(sortedMedications) { medication -> [String: Any] in
                    var medicationDict: [String: Any] = [
                        "conceptIdentifier": medication.conceptIdentifier,
                        "displayName": medication.displayName,
                        "name": medication.exportName,
                        "generalForm": medication.generalForm,
                        "isArchived": medication.isArchived,
                        "hasSchedule": medication.hasSchedule
                    ]
                    if let nickname = medication.nickname, !nickname.isEmpty {
                        medicationDict["nickname"] = nickname
                    }
                    if !medication.relatedCodings.isEmpty {
                        medicationDict["relatedCodings"] = FoundationJSONLazyArray(medication.relatedCodings) { coding -> [String: Any] in
                            var codingDict: [String: Any] = [
                                "system": coding.system,
                                "code": coding.code
                            ]
                            if let version = coding.version {
                                codingDict["version"] = version
                            }
                            return codingDict
                        }
                    }
                    if !medication.rxNormCodes.isEmpty {
                        medicationDict["rxNormCodes"] = medication.rxNormCodes
                    }
                    return medicationDict
                }
            }

            if !medications.doseEvents.isEmpty {
                let sortedDoseEvents = medications.doseEvents.sorted { lhs, rhs in
                    if lhs.startDate == rhs.startDate {
                        return lhs.id.uuidString < rhs.id.uuidString
                    }
                    return lhs.startDate < rhs.startDate
                }
                dict["doseEvents"] = FoundationJSONLazyArray(sortedDoseEvents) { event -> [String: Any] in
                    var eventDict: [String: Any] = [
                        "id": event.id.uuidString,
                        "medicationConceptIdentifier": event.medicationConceptIdentifier,
                        "medicationName": event.displayMedicationName,
                        "startDate": isoFormatter.string(from: event.startDate),
                        "endDate": isoFormatter.string(from: event.endDate),
                        "logStatus": event.logStatus.rawValue,
                        "logStatusDisplay": event.logStatus.displayName,
                        "scheduleType": event.scheduleType.rawValue,
                        "unit": event.unit
                    ]
                    if let scheduledDate = event.scheduledDate {
                        eventDict["scheduledDate"] = isoFormatter.string(from: scheduledDate)
                    }
                    if let doseQuantity = event.doseQuantity {
                        eventDict["doseQuantity"] = doseQuantity
                    }
                    if let scheduledDoseQuantity = event.scheduledDoseQuantity {
                        eventDict["scheduledDoseQuantity"] = scheduledDoseQuantity
                    }
                    attachMetadata(event.metadata, to: &eventDict)
                    return eventDict
                }
            }

            json["medications"] = dict
        }

        // Other
        if snapshot.otherHealth.hasData {
            var dict: [String: Any] = [:]
            for m in snapshot.metricsForCategory(.other) {
                dict[m.key] = Double(m.value) ?? m.value as Any
            }
            json["other"] = dict
        }

        // apple-v12: one `detailSamples` entry per HealthKit source sample. A category object is
        // created when samples exist without a daily summary so no sample is ever dropped.
        if let expansion = snapshot.detailExpansion {
            for entry in ExportDataSnapshot.DetailExpansion.orderedGroups {
                let samples = expansion.samples(for: entry.group)
                guard !samples.isEmpty else { continue }
                var dict = json[entry.jsonKey] as? [String: Any] ?? [:]
                dict["detailSamples"] = FoundationJSONLazyArray(samples) { sample -> [String: Any] in
                    Self.appleV12DetailSampleJSON(sample)
                }
                json[entry.jsonKey] = dict
            }
        }

        if let providers = snapshot.providers, !providers.isEmpty {
            json["providers"] = try providers.foundationJSONObject()
        }

        if includeHealthKitRecordArchive,
           let archive = snapshot.healthKitRecordArchive {
            json["healthkit_record_archive"] = try HealthKitRecordArchiveSerializer.jsonObject(for: archive)
        }

        if includePartialFailures, !snapshot.partialFailures.isEmpty {
            let failures = try ExportDiagnosticSerializer.sorted(snapshot.partialFailures).map {
                try ExportDiagnosticSerializer.jsonObject(for: $0)
            }
            json["diagnostics"] = ["partial_failures": failures]
        }

        return json
    }

    /// apple-v12 `detailSamples` element. Exact UTC instants (nanosecond grammar shared with
    /// `bloodPressureSamples`); quantity samples carry `value`/`unit`, category samples
    /// `categoryValue`.
    nonisolated static func appleV12DetailSampleJSON(_ sample: DetailSample) -> [String: Any] {
        var dict: [String: Any] = [
            "metric": sample.metric,
            "healthKitType": sample.healthKitType,
            "timestamp": CanonicalRFC3339UTC.string(from: sample.startDate),
            "endDate": CanonicalRFC3339UTC.string(from: sample.endDate),
        ]
        if let value = sample.value { dict["value"] = value }
        if let unit = sample.unit { dict["unit"] = unit }
        if let categoryValue = sample.categoryValue { dict["categoryValue"] = categoryValue }
        if let uuid = sample.sourceUUID { dict["sourceUUID"] = uuid.uuidString }
        if let source = sample.source { dict["source"] = source }
        if let sourceName = sample.sourceName { dict["sourceName"] = sourceName }
        return dict
    }
}
