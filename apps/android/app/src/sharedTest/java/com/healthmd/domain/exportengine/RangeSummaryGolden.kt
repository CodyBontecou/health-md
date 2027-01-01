package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.MobilityData
import com.healthmd.domain.model.NutritionData
import com.healthmd.domain.model.ReproductiveHealthData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.VitalsData
import com.healthmd.domain.model.WorkoutData
import com.healthmd.domain.model.WorkoutType
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals

/**
 * The synthetic days behind Apple's `rollup-summary/v9` fixtures (`GeneratedRollupReferenceDocsTests`),
 * as Android data. The same days have to give the same bytes, apart from keys only Apple writes.
 */
internal object RangeSummaryGolden {
    private val start = LocalDate.of(2026, 7, 6)
    private val end = LocalDate.of(2026, 7, 11)

    /** Apple-only VO2 max provenance and miles, and the workout extrema Android leaves out of v9. */
    private val appleOnlyKeys = setOf(
        "vo2_max_age_seconds", "vo2_max_carried_forward", "vo2_max_source_end", "vo2_max_source_start",
        "vo2_max_source_uuid", "workout_distance_mi", "workout_max_heart_rate", "workout_min_heart_rate",
    )

    val days = listOf(
        day(6, "22:30", "06:30", 480, 4_000, 70.0, 50.0, 160.0, 70.4, 42.1, "light",
            workout(6, WorkoutType.RUNNING, 30, 240.0, 5_000.0, 100.0, 90.0, 160.0)),
        day(8, "23:15", "07:00", 465, 7_500, null, 48.0, 175.0, null, null, "medium",
            workout(8, WorkoutType.CYCLING, 60, 510.0, 24_000.0, 140.0, 100.0, 175.0)),
        day(11, "21:45", "06:00", 495, 6_000, 76.0, 52.0, 165.0, 69.8, 40.2, "light",
            workout(11, WorkoutType.RUNNING, 15, 130.0, 2_500.0, 120.0, 95.0, 165.0)),
    )

    fun request(
        settings: ExportSettings = ExportSettings(
            subfolder = "health", exportFormats = ExportFormat.entries.toSet(), generateRangeSummary = true,
        ),
        days: List<HealthData> = this.days,
        attribution: SleepDayAttribution = SleepDayAttribution.NIGHT_BEGINS,
    ) = RangeSummaryRequest(
        startDate = start,
        endDate = end,
        days = days.map(RangeSummaryDay::capture),
        settings = settings,
        zoneId = ZoneId.of("UTC"),
        sleepDayAttribution = attribution,
        generatedAt = Instant.parse("2026-07-13T12:00:00Z"),
    )

    fun verify(fixture: (String) -> String) {
        val files = runBlocking { RustRangeSummaryPlanner().plan(request()) }
        assertEquals(
            listOf("md", "-bases.md", "json", "csv").map {
                "health/Rollups/Range/2026-07-06_to_2026-07-11${if (it.startsWith("-")) it else ".$it"}"
            }.toSet(),
            files.map { it.relativePath }.toSet(),
        )
        val byFormat = files.associate { it.format to it.content.decodeToString() }
        assertEquals(withoutAppleLines(fixture("range-v9.md")), byFormat.getValue(ExportFormat.MARKDOWN))
        assertEquals(withoutAppleLines(fixture("range-v9.csv")), byFormat.getValue(ExportFormat.CSV))
        assertEquals(
            withoutAppleLines(withoutAppleBlocks(fixture("range-v9-bases.md"))),
            byFormat.getValue(ExportFormat.OBSIDIAN_BASES),
        )
        assertEquals(
            withoutAppleMetrics(Json.parseToJsonElement(fixture("range-v9.json"))),
            Json.parseToJsonElement(byFormat.getValue(ExportFormat.JSON)),
        )
    }

    /**
     * Values worked out by hand from Apple's rules, for days where rounding and weights matter.
     * v9 reduces the rounded daily values (`HealthRollupGenerator`, `HealthMetricsDictionary.build`);
     * v11 reduces exact ones (`HealthMdSemanticInputAdapter.wakeDateValue`, `workoutRangeWeight`).
     */
    fun verifyUnevenDays() {
        fun timed(dayOfMonth: Int, type: WorkoutType, seconds: Int, heartRate: Double?) =
            workout(dayOfMonth, type, 0, 100.0, 1_000.0, 0.0, 0.0, 0.0)
                .copy(duration = seconds.seconds, averageHeartRate = heartRate, heartRateMin = null, heartRateMax = null)
        val days = listOf(
            HealthData(
                date = start,
                // 7 h 29 min 59 s: 7.50, and 7.48 when the seconds are dropped.
                sleep = SleepData(totalDuration = (7 * 3_600 + 29 * 60 + 59).seconds),
                activity = ActivityData(swimmingDistance = 750.9),
                heart = HeartData(averageHeartRate = 72.6),
                vitals = VitalsData(bloodOxygenAvg = 0.973),
                body = BodyData(weight = 70.25, height = 1.756, bodyFatPercentage = 0.2126),
                nutrition = NutritionData(iron = 8.126, calcium = 800.46),
                workouts = listOf(
                    timed(6, WorkoutType.RUNNING, 1_800, 100.0),
                    timed(6, WorkoutType.YOGA, 5_400, null),
                ),
            ),
            HealthData(
                date = start.plusDays(2),
                // 29.5 + 31 min are 60 whole minutes for the day, and 59 when each is cut to whole minutes first.
                workouts = listOf(
                    timed(8, WorkoutType.CYCLING, 1_770, 140.0),
                    timed(8, WorkoutType.CYCLING, 1_860, 140.0),
                ),
            ),
        )
        fun check(attribution: SleepDayAttribution, expected: Map<String, String>, vararg disabled: String) {
            val defaults = FormatCustomization()
            val fields = defaults.frontmatterConfig.fields.map {
                if (it.originalKey in disabled) it.copy(isEnabled = false) else it
            }
            val settings = ExportSettings(
                exportFormats = setOf(ExportFormat.JSON), generateRangeSummary = true,
                formatCustomization = defaults.copy(frontmatterConfig = defaults.frontmatterConfig.copy(fields = fields)),
            )
            val file = runBlocking { RustRangeSummaryPlanner().plan(request(settings, days, attribution)) }.single()
            val metrics = metrics(file.content)
            assertEquals(expected, expected.mapValues { (key, _) ->
                metrics[key]?.getValue("primary_value")?.jsonPrimitive?.content
            })
            disabled.forEach { assertEquals(null, metrics[it]) }
        }

        // (100 × 120 min + 140 × 60 min) / 180 min
        check(SleepDayAttribution.NIGHT_BEGINS, mapOf(
            "workout_avg_heart_rate" to "113.33", "workout_minutes" to "180", "sleep_total_hours" to "7.5",
            "swimming_m" to "750", "average_heart_rate" to "72", "blood_oxygen" to "97", "weight_kg" to "70.2",
            "height_m" to "1.76", "body_fat_percent" to "21.3", "iron_mg" to "8.13", "calcium_mg" to "800.5",
        ))
        check(SleepDayAttribution.NIGHT_BEGINS, mapOf("workout_avg_heart_rate" to "113.33"), "workout_minutes")
        // (100 × 1,800 s + 140 × 3,630 s) / 5,430 s; v11 files keep every digit.
        check(SleepDayAttribution.MORNING_ENDS, mapOf(
            "workout_avg_heart_rate" to "126.74033149171271", "workout_minutes" to "180.5", "swimming_m" to "750.9",
            "average_heart_rate" to "72.6", "blood_oxygen" to "97.3", "weight_kg" to "70.25",
            "body_fat_percent" to "21.26", "calcium_mg" to "800.46",
        ))
    }

    private fun withoutAppleLines(text: String): String {
        val key = Regex(appleOnlyKeys.joinToString("|", "(?<![a-z_])(", ")(?![a-z_])"))
        return text.split("\n").filterNot(key::containsMatchIn).joinToString("\n")
    }

    /** Drops each Apple-only entry of Bases' nested `rollup_metrics`. */
    private fun withoutAppleBlocks(text: String): String {
        var dropping = false
        return text.split("\n").filter { line ->
            if (!line.startsWith("   ")) dropping = line.trim().removeSuffix(":") in appleOnlyKeys
            !dropping
        }.joinToString("\n")
    }

    private fun withoutAppleMetrics(element: JsonElement): JsonElement = when (element) {
        is JsonObject -> JsonObject(element.filterKeys { it !in appleOnlyKeys }.mapValues { withoutAppleMetrics(it.value) })
        is JsonArray -> JsonArray(element.filterNot {
            (it as? JsonObject)?.get("canonical_key")?.jsonPrimitive?.content in appleOnlyKeys
        }.map(::withoutAppleMetrics))
        else -> element
    }

    fun metrics(json: ByteArray): Map<String, JsonObject> =
        Json.parseToJsonElement(json.decodeToString()).jsonObject.let { root ->
            (root["categories"]?.jsonObject?.values?.flatMap { it as JsonArray } ?: root.getValue("metrics") as JsonArray)
                .associate { it.jsonObject.getValue("canonical_key").jsonPrimitive.content to it.jsonObject }
        }

    private fun day(
        dayOfMonth: Int, bedtime: String, wake: String, sleepMinutes: Int, steps: Int, averageHeartRate: Double?,
        minimumHeartRate: Double, maximumHeartRate: Double, weight: Double?, vo2Max: Double?, flow: String,
        workout: WorkoutData,
    ): HealthData {
        val date = start.withDayOfMonth(dayOfMonth)
        return HealthData(
            date = date,
            sleep = SleepData(
                totalDuration = sleepMinutes.minutes,
                sessionStart = date.atTime(LocalTime.parse(bedtime)),
                sessionEnd = date.plusDays(1).atTime(LocalTime.parse(wake)),
            ),
            activity = ActivityData(steps = steps),
            heart = HeartData(
                averageHeartRate = averageHeartRate, heartRateMin = minimumHeartRate, heartRateMax = maximumHeartRate,
            ),
            body = BodyData(weight = weight),
            mobility = MobilityData(vo2Max = vo2Max),
            reproductiveHealth = ReproductiveHealthData(menstrualFlow = flow),
            workouts = listOf(workout),
        )
    }

    private fun workout(
        dayOfMonth: Int, type: WorkoutType, minutes: Int, calories: Double, distance: Double,
        average: Double, minimum: Double, maximum: Double,
    ) = WorkoutData(
        workoutType = type,
        startTime = start.withDayOfMonth(dayOfMonth).atTime(12, 0),
        duration = minutes.minutes,
        calories = calories,
        distance = distance,
        averageHeartRate = average,
        heartRateMin = minimum,
        heartRateMax = maximum,
    )
}
