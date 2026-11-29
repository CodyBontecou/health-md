package com.healthmd.domain.render

import com.healthmd.domain.model.HealthDataFields
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject

/**
 * Format → Custom fields that own each "Morning ends" native Bases frontmatter block (#353).
 *
 * Native records stay in JSON, CSV and the Markdown body. A record's lines go into Bases
 * frontmatter only while at least one owning field is switched on (a blood pressure pair needs
 * both). Pinned to packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json, which
 * Apple's WakeDateNativeFrontmatterOwners.swift is pinned to as well.
 */
internal object NativeFrontmatterOwners {
    val quantity: Map<String, List<String>> = mapOf(
        "heartRateSamples" to listOf("average_heart_rate", "heart_rate_min", "heart_rate_max"),
        "hrvSamples" to listOf("hrv_ms"),
        "bloodOxygenSamples" to listOf("blood_oxygen", "blood_oxygen_avg", "blood_oxygen_min", "blood_oxygen_max"),
        "bloodGlucoseSamples" to listOf("blood_glucose", "blood_glucose_avg", "blood_glucose_min", "blood_glucose_max"),
        "respiratoryRateSamples" to listOf("respiratory_rate", "respiratory_rate_avg", "respiratory_rate_min", "respiratory_rate_max"),
    )
    val correlation: List<String> = listOf("blood_pressure_systolic", "blood_pressure_diastolic")
    val sleepStage: Map<String, String> = mapOf(
        "deep" to "sleep_deep_hours", "rem" to "sleep_rem_hours", "light" to "sleep_light_hours",
        "awake" to "sleep_awake_hours", "wake" to "sleep_awake_hours", "sleeping" to "sleep_total_hours",
        "unknown" to "sleep_total_hours",
    )
    val sleepSession: List<String> = listOf("sleep_total_hours", "sleep_in_bed_hours")
    val mindfulness: List<String> = listOf("mindful_minutes", "mindful_sessions")
    val activity: Map<String, String> = mapOf("stepSamples" to "steps", "activityIntensity" to "activity_intensity_minutes")
    val plannedWorkouts: List<String> = listOf("planned_workout_count")
    val medicalResources: List<String> = listOf("medical_resource_count")
    val androidRecords: Map<String, List<String>> = mapOf(
        "bodyTemperatureSamples" to listOf("body_temperature", "body_temperature_avg", "body_temperature_min", "body_temperature_max"),
        "basalBodyTemperatureSamples" to listOf("basal_body_temperature"),
        "skinTemperatureDeltas" to listOf("skin_temperature_delta"),
        "meals" to listOf("nutrition_meal_count", "dietary_calories", "protein_g", "carbohydrates_g", "fat_g", "energy_from_fat_kcal"),
        "menstruationPeriods" to listOf("menstruation_period_count", "menstruation_period_days", "menstruation_period_hours"),
    )

    /** Every Workouts field owns the workout block: `workouts` and each `workout_*` key. */
    fun isWorkoutField(key: String): Boolean = key == "workouts" || key.startsWith("workout_")

    /** The Workouts fields Format → Custom lists. */
    val workoutFieldKeys: List<String> by lazy { HealthDataFields.allKeys.filter(::isWorkoutField) }

    /** The workout block shows while any Workouts field is on (#353). */
    fun showsWorkouts(selected: List<String>, isEnabled: (String) -> Boolean): Boolean =
        selected.any { isWorkoutField(it) && isEnabled(it) }
}

/**
 * Trims each `native_workout_details` record to the properties the profile's Format → Custom
 * Workouts fields switch on (#465). Apple applies the same table in
 * `WakeDateNativeFrontmatterOwners.swift`; both are pinned to
 * `packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json`.
 *
 * A listed property stays only while at least one of its owners is on. Owners Format → Custom does
 * not list on Android (such as `workout_distance_mi`) are ignored, and a property with no listed
 * owner stays. Unlisted properties (type, times, duration, identity, metadata, elevation, route,
 * segments, lap and split structure) describe the workout and always stay. The Markdown table, CSV
 * and JSON keep every property.
 */
internal object WorkoutRecordFrontmatterProjection {
    val distance = listOf("workout_distance_km", "workout_distance_mi")
    val calories = listOf("workout_calories")
    val heartRateAvg = listOf("workout_avg_heart_rate")
    val heartRateMax = listOf("workout_max_heart_rate")
    val heartRateMin = listOf("workout_min_heart_rate")
    val heartRate = heartRateAvg + heartRateMax + heartRateMin
    val runningCadence = listOf("workout_running_cadence")
    val cyclingCadence = listOf("workout_cycling_cadence")
    val cadence = runningCadence + cyclingCadence
    val strideLength = listOf("workout_running_stride_length")
    val groundContact = listOf("workout_running_ground_contact")
    val verticalOscillation = listOf("workout_running_vertical_oscillation")
    val powerAvg = listOf("workout_avg_power")
    val powerMax = listOf("workout_max_power")
    val power = powerAvg + powerMax

    /** Record properties, at the record and inside each `laps`/`splits` entry. */
    val recordProperties: Map<String, List<String>> = buildMap {
        listOf("distance", "distanceFormatted", "distanceKm", "distanceMi", "length",
            "speedKmh", "speedMph", "averageSpeed", "maxSpeed", "averagePaceSecondsPerKm",
            "avgPaceFormatted", "avgSpeedFormatted", "avgPacePerKmFormatted", "avgPacePerMiFormatted",
            "avgPacePer100mFormatted", "avgPacePer100ydFormatted", "avgSpeedKmhFormatted", "avgSpeedMphFormatted",
            "paceFormatted", "pacePerKmFormatted", "pacePerMiFormatted", "pacePer100mFormatted",
            "pacePer100ydFormatted", "speedKmhFormatted", "speedMphFormatted").forEach { put(it, distance) }
        put("calories", calories)
        listOf("avgHeartRate", "averageHeartRate").forEach { put(it, heartRateAvg) }
        listOf("maxHeartRate", "heartRateMax").forEach { put(it, heartRateMax) }
        listOf("minHeartRate", "heartRateMin").forEach { put(it, heartRateMin) }
        listOf("avgRunningCadence", "stepsCadenceAvg", "maxStepsCadence").forEach { put(it, runningCadence) }
        listOf("avgCyclingCadence", "cyclingCadenceAvg", "maxCyclingCadence").forEach { put(it, cyclingCadence) }
        put("avgStrideLength", strideLength)
        put("avgGroundContactTime", groundContact)
        put("avgVerticalOscillation", verticalOscillation)
        listOf("avgPower", "powerAvg").forEach { put(it, powerAvg) }
        listOf("maxPower", "powerMax").forEach { put(it, powerMax) }
        // Each series as a flat sample array.
        put("heartRateSamples", heartRate)
        put("speedSamples", distance)
        put("powerSamples", power)
        put("stepsCadenceSamples", runningCadence)
        put("cyclingCadenceSamples", cyclingCadence)
    }

    val intervalArrays: Set<String> = setOf("laps", "splits")

    /** `timeSeries` members; `altitude` has no Workouts field and stays. */
    val timeSeries: Map<String, List<String>> = mapOf(
        "heartRate" to heartRate, "speed" to distance, "power" to power, "cadence" to cadence,
        "stepsCadence" to runningCadence, "cyclingCadence" to cyclingCadence, "strideLength" to strideLength, "groundContactTime" to groundContact,
        "verticalOscillation" to verticalOscillation,
    )

    /** Which Workouts owners are on for one Format → Custom configuration. */
    class Gate(fieldKeys: List<String>, isEnabled: (String) -> Boolean) {
        private val listed = fieldKeys.filter(NativeFrontmatterOwners::isWorkoutField).toSet()
        private val enabled = listed.filter(isEnabled).toSet()
        val keepsEverything: Boolean get() = listed == enabled

        fun keeps(owners: List<String>): Boolean {
            val present = owners.filter(listed::contains)
            return present.isEmpty() || present.any(enabled::contains)
        }
    }

    fun gate(isEnabled: (String) -> Boolean): Gate = Gate(NativeFrontmatterOwners.workoutFieldKeys, isEnabled)

    fun project(record: JsonObject, gate: Gate): JsonObject =
        if (gate.keepsEverything) record else projectRecord(record, gate)

    private fun projectRecord(record: JsonObject, gate: Gate): JsonObject = buildJsonObject {
        for ((key, value) in record) {
            val owners = recordProperties[key]
            if (owners != null && !gate.keeps(owners)) continue
            when {
                key in intervalArrays && value is JsonArray -> put(key, JsonArray(value.map {
                    if (it is JsonObject) projectRecord(it, gate) else it
                }))
                key == "timeSeries" && value is JsonObject -> {
                    val kept = value.filterKeys { timeSeries[it]?.let(gate::keeps) ?: true }
                    if (kept.isNotEmpty()) put(key, JsonObject(kept))
                }
                else -> put(key, value)
            }
        }
    }
}
