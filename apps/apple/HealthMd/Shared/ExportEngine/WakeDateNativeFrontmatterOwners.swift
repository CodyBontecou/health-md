import Foundation

/// Format → Custom fields that own each "Morning ends" native Bases frontmatter block (#353).
///
/// Native records stay in JSON, CSV and the Markdown body. A record's lines go into Bases
/// frontmatter only while at least one field that owns it is switched on (a blood pressure
/// pair needs both). Android applies the same rule in `HealthMdRenderInputAdapter.kt`.
nonisolated enum WakeDateNativeFrontmatterOwners {
    /// Quantity sample arrays, keyed by their JSON field, and the fields that own them.
    static let quantity: [String: [String]] = [
        "heartRateSamples": ["average_heart_rate", "heart_rate_min", "heart_rate_max"],
        "hrvSamples": ["hrv_ms"],
        "hrvRMSSDSamples": ["hrv_rmssd_ms"],
        "bloodOxygenSamples": ["blood_oxygen", "blood_oxygen_avg", "blood_oxygen_min", "blood_oxygen_max"],
        "bloodGlucoseSamples": ["blood_glucose", "blood_glucose_avg", "blood_glucose_min", "blood_glucose_max"],
        "respiratoryRateSamples": ["respiratory_rate", "respiratory_rate_avg", "respiratory_rate_min", "respiratory_rate_max"],
    ]

    /// Sleep stage names and the field that owns each.
    static let sleepStage: [String: String] = [
        "deep": "sleep_deep_hours", "rem": "sleep_rem_hours", "core": "sleep_core_hours",
        "awake": "sleep_awake_hours", "inBed": "sleep_in_bed_hours", "unspecified": "sleep_total_hours",
    ]

    /// Both halves of a blood pressure pair must be on.
    static let correlation = ["blood_pressure_systolic", "blood_pressure_diastolic"]

    static let mindfulness = ["mood_entries", "mood_labels", "mood_associations"]

    /// The Workouts group owns the workout block: `workouts` and every `workout_*` key, which
    /// includes the structured `workout_details` block. A rule rather than a list, as on Android, so
    /// a new workout field joins it without an edit here.
    ///
    /// The block shows while any Workouts field is on (#353). Each record in it is trimmed to the
    /// properties whose Workouts field is on (#465, `WorkoutRecordFrontmatterProjection`).
    static func isWorkoutField(_ key: String) -> Bool { key == "workouts" || key.hasPrefix("workout_") }

    static func showsQuantity(field: String, _ isEnabled: (String) -> Bool) -> Bool {
        (quantity[field] ?? []).contains(where: isEnabled)
    }

    static func showsSleepStage(_ stage: String, _ isEnabled: (String) -> Bool) -> Bool {
        sleepStage[stage].map(isEnabled) ?? false
    }

    static func showsCorrelation(_ isEnabled: (String) -> Bool) -> Bool { correlation.allSatisfy(isEnabled) }
    static func showsMindfulness(_ isEnabled: (String) -> Bool) -> Bool { mindfulness.contains(where: isEnabled) }
    /// `fieldKeys` are the keys Format → Custom lists (see `FrontmatterConfiguration.nativeOwnerCandidateKeys`).
    static func showsWorkouts(fieldKeys: [String], _ isEnabled: (String) -> Bool) -> Bool {
        fieldKeys.contains { isWorkoutField($0) && isEnabled($0) }
    }
}

extension FrontmatterConfiguration {
    /// Every key Format → Custom lists for this configuration, including defaults an older saved
    /// configuration lacks (those read as switched on).
    var nativeOwnerCandidateKeys: [String] {
        fields.map(\.originalKey) + Self.defaultFields.map(\.originalKey)
    }

    /// Which workout record properties may enter frontmatter for this configuration (#465).
    var workoutRecordGate: WorkoutRecordFrontmatterProjection.Gate {
        WorkoutRecordFrontmatterProjection.Gate(fieldKeys: nativeOwnerCandidateKeys, isEnabled: isFieldEnabled)
    }
}

/// Trims each per-workout frontmatter record to the properties the profile's Format → Custom
/// Workouts fields switch on (#465). Android applies the same table in `NativeFrontmatterOwners.kt`;
/// both are pinned to `packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json`.
///
/// A record property listed here stays only while at least one of its owning fields is on. Owners
/// the platform does not list in Format → Custom are ignored, and a property with no listed owner
/// stays. Unlisted properties (type, sport, times, duration, identity, source, metadata, elevation,
/// route, laps and splits structure) describe the workout itself and always stay, so a record
/// remains identifiable. The Markdown table, CSV and JSON keep every property.
nonisolated enum WorkoutRecordFrontmatterProjection {
    static let distance = ["workout_distance_km", "workout_distance_mi"]
    static let calories = ["workout_calories"]
    static let heartRateAvg = ["workout_avg_heart_rate"]
    static let heartRateMax = ["workout_max_heart_rate"]
    static let heartRateMin = ["workout_min_heart_rate"]
    static let heartRate = heartRateAvg + heartRateMax + heartRateMin
    static let runningCadence = ["workout_running_cadence"]
    static let cyclingCadence = ["workout_cycling_cadence"]
    static let cadence = runningCadence + cyclingCadence
    static let strideLength = ["workout_running_stride_length"]
    static let groundContact = ["workout_running_ground_contact"]
    static let verticalOscillation = ["workout_running_vertical_oscillation"]
    static let powerAvg = ["workout_avg_power"]
    static let powerMax = ["workout_max_power"]
    static let power = powerAvg + powerMax

    /// Native JSON record properties (`native_workout_details`, "Morning ends"), at the record and
    /// inside each `laps`/`splits` entry. Keys from both platforms' JSON mappers.
    static let recordProperties: [String: [String]] = {
        var map: [String: [String]] = [:]
        for key in ["distance", "distanceFormatted", "distanceKm", "distanceMi", "length",
                    "speedKmh", "speedMph", "averageSpeed", "maxSpeed", "averagePaceSecondsPerKm",
                    "avgPaceFormatted", "avgSpeedFormatted", "avgPacePerKmFormatted", "avgPacePerMiFormatted",
                    "avgPacePer100mFormatted", "avgPacePer100ydFormatted", "avgSpeedKmhFormatted", "avgSpeedMphFormatted",
                    "paceFormatted", "pacePerKmFormatted", "pacePerMiFormatted", "pacePer100mFormatted",
                    "pacePer100ydFormatted", "speedKmhFormatted", "speedMphFormatted"] { map[key] = distance }
        map["calories"] = calories
        for key in ["avgHeartRate", "averageHeartRate"] { map[key] = heartRateAvg }
        for key in ["maxHeartRate", "heartRateMax"] { map[key] = heartRateMax }
        for key in ["minHeartRate", "heartRateMin"] { map[key] = heartRateMin }
        for key in ["avgRunningCadence", "stepsCadenceAvg", "maxStepsCadence"] { map[key] = runningCadence }
        for key in ["avgCyclingCadence", "cyclingCadenceAvg", "maxCyclingCadence"] { map[key] = cyclingCadence }
        map["avgStrideLength"] = strideLength
        map["avgGroundContactTime"] = groundContact
        map["avgVerticalOscillation"] = verticalOscillation
        for key in ["avgPower", "powerAvg"] { map[key] = powerAvg }
        for key in ["maxPower", "powerMax"] { map[key] = powerMax }
        // Android also writes each series as a flat sample array.
        map["heartRateSamples"] = heartRate
        map["speedSamples"] = distance
        map["powerSamples"] = power
        map["stepsCadenceSamples"] = runningCadence
        map["cyclingCadenceSamples"] = cyclingCadence
        return map
    }()

    /// Arrays of interval records trimmed with `recordProperties`.
    static let intervalArrays: Set<String> = ["laps", "splits"]

    /// `timeSeries` members and their owners; `altitude` has no Workouts field and stays.
    static let timeSeries: [String: [String]] = [
        "heartRate": heartRate, "speed": distance, "power": power, "cadence": cadence,
        "stepsCadence": runningCadence, "cyclingCadence": cyclingCadence,
        "strideLength": strideLength, "groundContactTime": groundContact, "verticalOscillation": verticalOscillation,
    ]

    /// Which Workouts owners are on for one Format → Custom configuration. Resolved once, so it is
    /// `Sendable` and can travel to the composition worker.
    struct Gate: Sendable, Equatable {
        private let listed: Set<String>
        private let enabled: Set<String>
        /// True while every listed Workouts field is on: records pass through unchanged.
        var keepsEverything: Bool { listed == enabled }

        init(fieldKeys: [String], isEnabled: (String) -> Bool) {
            listed = Set(fieldKeys.filter(WakeDateNativeFrontmatterOwners.isWorkoutField))
            enabled = listed.filter(isEnabled)
        }

        /// Callers without a Format → Custom configuration (such as the API) keep every property.
        static let all = Gate(fieldKeys: [], isEnabled: { _ in true })

        func keeps(_ owners: [String]) -> Bool {
            let present = owners.filter(listed.contains)
            return present.isEmpty || present.contains(where: enabled.contains)
        }
    }

    /// The record with unowned-and-off properties removed. Lazy arrays stay lazy.
    static func project(_ value: Any, gate: Gate) -> Any {
        guard !gate.keepsEverything, let record = value as? [String: Any] else { return value }
        return projectRecord(record, gate: gate)
    }

    private static func projectRecord(_ record: [String: Any], gate: Gate) -> [String: Any] {
        var result: [String: Any] = [:]
        for (key, value) in record {
            if let owners = recordProperties[key], !gate.keeps(owners) { continue }
            if intervalArrays.contains(key) {
                result[key] = projectIntervals(value, gate: gate)
            } else if key == "timeSeries", let series = value as? [String: Any] {
                let kept = series.filter { timeSeries[$0.key].map(gate.keeps) ?? true }
                if !kept.isEmpty { result[key] = kept }
            } else {
                result[key] = value
            }
        }
        return result
    }

    private static func projectIntervals(_ value: Any, gate: Gate) -> Any {
        func one(_ item: Any) -> Any { (item as? [String: Any]).map { projectRecord($0, gate: gate) } ?? item }
        if let lazy = value as? FoundationJSONLazyArray { return lazy.mapped(one) }
        if let array = value as? [Any] { return array.map(one) }
        return value
    }
}
