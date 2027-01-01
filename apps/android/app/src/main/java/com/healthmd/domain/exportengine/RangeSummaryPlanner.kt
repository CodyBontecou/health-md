package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HEALTHMD_WORKOUT_RANGE_REGISTRY_SHA256
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.HealthDataDictionary
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitConverter
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WorkoutData
import com.healthmd.domain.model.WorkoutType
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticSessionRunner
import com.healthmd.domain.semantic.WakeDateSdkQuantities
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt
import kotlin.time.DurationUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * One captured day's reduced values in canonical units, whatever units and time format the daily
 * files use. Small enough to keep for every day of a long range.
 */
class RangeSummaryDay private constructor(
    val date: LocalDate,
    internal val values: Map<String, Value>,
) {
    internal sealed interface Value

    /** A measured quantity before any rounding. [weight] is the seconds behind a workout average. */
    internal data class Quantity(val exact: Double, val unit: String, val weight: Double? = null) : Value

    /** A count, time or text, which both summary contracts take as it is. */
    internal data class Fixed(val element: JsonElement) : Value

    companion object {
        /** [data] is already filtered to the selected metrics; a day without data still counts as captured. */
        fun capture(data: HealthData): RangeSummaryDay {
            val fields = HealthDataFields.extract(
                data,
                UnitConverter(UnitPreference.METRIC),
                TimeFormatPreference.HOUR_24,
                includeLegacyAndroidAliases = true,
            )
            val quantities = WakeDateSdkQuantities.capture(data)
            val values = fields.mapNotNull { field ->
                val source = field.value ?: return@mapNotNull null
                val unit = when (field.key) {
                    "height_m" -> "m" // Daily files write centimetres.
                    "bmi" -> "kg/m²" // The daily files name no unit for it.
                    else -> field.unit
                }
                // Apple's Core sleep is Health Connect's Light.
                val quantity = quantities[if (field.key == "sleep_core_hours") "sleep_light_hours" else field.key]
                val workouts = measuredWorkouts(data.workouts, field.key)
                val value = when {
                    // Android's HRV is RMSSD and Apple's is SDNN, so it has no place under this key.
                    field.key == "hrv_ms" -> return@mapNotNull null
                    // One recorded event per day, which the summary adds up.
                    field.key == "sexual_activity" || field.key == "intermenstrual_bleeding" ->
                        Fixed(HealthMdSemanticInputAdapter.binary64(1.0, "unitless"))
                    workouts != null -> {
                        val seconds = workouts.sumOf { it.second }
                        Quantity(workouts.sumOf { it.first * it.second } / seconds, unit, seconds)
                    }
                    quantity?.value is Double -> Quantity(
                        when {
                            quantity.unit == "ratio_0_1" -> quantity.value * 100
                            field.key.endsWith("_km") -> quantity.value / 1_000
                            else -> quantity.value
                        },
                        unit,
                    )
                    else -> Fixed(HealthMdSemanticInputAdapter.semanticValue(
                        data, field.key, source, unit, HealthMdSemanticInputAdapter.Profile.FROZEN_V4, null,
                    ))
                }
                field.key to value
            }
            return RangeSummaryDay(data.date, values.toMap())
        }

        /** Each measurement behind a duration-weighted workout value and its seconds; null for every other key. */
        private fun measuredWorkouts(workouts: List<WorkoutData>, key: String): List<Pair<Double, Double>>? {
            val measurement: (WorkoutData) -> Double? = when (key) {
                "workout_avg_heart_rate" -> { it -> it.averageHeartRate }
                "workout_avg_power" -> { it -> it.powerAvg }
                "workout_running_cadence" -> { it -> it.stepsCadenceAvg.takeIf { _ -> it.workoutType == WorkoutType.RUNNING } }
                "workout_cycling_cadence" -> { it -> it.cyclingCadenceAvg.takeIf { _ -> it.workoutType == WorkoutType.CYCLING } }
                else -> return null
            }
            return workouts.mapNotNull { workout ->
                measurement(workout)?.let { it to workout.duration.toDouble(DurationUnit.SECONDS) }
            }
        }
    }
}

/**
 * The daily values Apple's v9 summary reduces: the ones its daily files show, rounded as in
 * `HealthMetricsDictionary.build`. The v11 summary reduces the exact quantities instead.
 */
private object AppleDailyRounding {
    private val truncated = setOf(
        "active_calories", "basal_calories", "dietary_calories", "workout_calories", "exercise_minutes",
        "mindful_minutes", WORKOUT_MINUTES, "swimming_m", "sodium_mg", "average_heart_rate", "resting_heart_rate",
        "walking_heart_rate", "heart_rate_min", "heart_rate_max",
    )
    private val truncatedPrefixes = listOf("blood_oxygen", "blood_pressure_")
    private val halfUp = setOf(
        "workout_avg_heart_rate", "workout_avg_power", "workout_running_cadence", "workout_cycling_cadence",
    )

    /** Every key not named here or above has one decimal. */
    private val decimals = mapOf(
        "cycling_cadence_rpm" to 0, "cycling_power_w" to 0, "running_power_w" to 0,
        "height_m" to 2, "water_l" to 2, "walking_speed" to 2, "running_speed" to 2,
        "iron_mg" to 2, "zinc_mg" to 2, "manganese_mg" to 2, "vitamin_b6_mg" to 2, "vitamin_b12_ug" to 2,
        "vitamin_e_mg" to 2, "thiamin_mg" to 2, "riboflavin_mg" to 2, "pantothenic_acid_mg" to 2,
        "copper_mg" to 3,
    )

    fun round(key: String, value: Double): Double {
        val (scale, mode) = when {
            key in truncated || truncatedPrefixes.any(key::startsWith) -> 0 to RoundingMode.DOWN
            key in halfUp -> 0 to RoundingMode.HALF_UP
            key.endsWith("_km") || key.endsWith("_hours") -> 2 to RoundingMode.HALF_EVEN
            else -> (decimals[key] ?: 1) to RoundingMode.HALF_EVEN
        }
        // From the exact binary value, like C's printf. Java's String.format rounds 0.25 to 0.3.
        return BigDecimal(value).setScale(scale, mode).toDouble()
    }
}

private const val WORKOUT_MINUTES = "workout_minutes"

/** Every captured day of one run, and the first and last day the run was asked for. */
data class RangeSummaryRequest(
    val startDate: LocalDate,
    val endDate: LocalDate,
    val days: List<RangeSummaryDay>,
    val settings: ExportSettings,
    val zoneId: ZoneId,
    val sleepDayAttribution: SleepDayAttribution,
    val generatedAt: Instant = Instant.now(),
)

class RangeSummaryFile(val format: ExportFormat, val relativePath: String, val content: ByteArray)

fun interface RangeSummaryPlanner {
    /** One file per selected format, or none when no captured value belongs in a summary. */
    suspend fun plan(request: RangeSummaryRequest): List<RangeSummaryFile>
}

/**
 * Writes Apple's `healthmd.rollup_summary` for a range with the shared Rust core, so the same daily
 * values give the same bytes on both platforms (v9, or v11 when sleep belongs to the morning it ends).
 *
 * Android's own v4–v6 daily profiles have no range period, so their sessions stay as they are. Only
 * keys both platforms define are included; see `docs/features/range-summary.md` for what is left out.
 */
class RustRangeSummaryPlanner(
    private val service: HealthMdCoreService = HealthMdCoreService(),
) : RangeSummaryPlanner {

    override suspend fun plan(request: RangeSummaryRequest): List<RangeSummaryFile> {
        val dayCount = ChronoUnit.DAYS.between(request.startDate, request.endDate) + 1
        require(dayCount in 1..MAX_DAYS) { "A range summary covers at most $MAX_DAYS days" }
        val formats = ExportFormat.entries.filter { it in request.settings.outputPlan.aggregateFormats }
        val authority = Authority.of(request.sleepDayAttribution)
        val registry = authority.registry(service)
        val outputs = outputs(registry, authority, request.settings)
        val days = request.days.sortedBy { it.date }
        val keys = outputs.values.filter { it.isShown }.map { it.key }.filter { key -> days.any { key in it.values } }
        if (formats.isEmpty() || keys.isEmpty()) return emptyList()

        val sessionId = "range-summary-${UUID.randomUUID()}"
        // Metrics reduce independently, so a long range is split by metric to stay within one
        // session's size limit.
        val keysPerSession = (MAX_SESSION_RECORDS / days.size.coerceAtLeast(1)).coerceAtLeast(1)
        val results = keys.chunked(keysPerSession).map { sessionKeys ->
            val shown = sessionKeys.map(outputs::getValue)
            // v9 weighs a workout average by all of that day's workout minutes, so the core needs them
            // next to it even when the field is turned off or belongs to another session.
            val needsMinutes = authority == Authority.NIGHT_BEGINS && shown.any { it.isWeighted } && WORKOUT_MINUTES !in sessionKeys
            val sessionOutputs = if (needsMinutes) shown + outputs.getValue(WORKOUT_MINUTES) else shown
            val bytes = HealthMdSemanticSessionRunner.process(
                semanticConfiguration(request, authority, registry, sessionId, sessionOutputs),
                batches(authority, sessionId, days, sessionOutputs),
                service,
            )
            Json.parseToJsonElement(bytes.decodeToString()).jsonObject to sessionKeys.toSet()
        }
        val summary = summaryOnlyResult(results)
        val plan = service.createRenderSession(
            renderConfiguration(request, authority, registry, sessionId, formats, keys.map(outputs::getValue)),
            HealthMdSemanticInputAdapter.canonicalBytes(summary),
        ).use { session ->
            session.processBatch(HealthMdSemanticInputAdapter.canonicalBytes(buildJsonObject {
                put("schema", "healthmd.render_input")
                put("render_input_version", authority.inputVersion)
                put("session_id", sessionId)
                put("batch_index", 0)
                put("final_batch", true)
                put("days", JsonArray(emptyList()))
            }))
            session.finish()
        }
        val files = plan.items.associateBy { it.relativePath }
        return formats.map { format ->
            val path = request.settings.rangeSummaryRelativePath(request.startDate, request.endDate, format)
            val item = checkNotNull(files[path]) { "The range summary for $format is missing" }
            RangeSummaryFile(format, path, item.content)
        }.also { check(it.size == plan.items.size) { "The range summary has unexpected files" } }
    }

    /** Which Apple contract the run's sleep rule maps to. */
    private enum class Authority(
        val profileId: String,
        val inputVersion: Int,
        val registryVersion: Int,
    ) {
        NIGHT_BEGINS("apple_health_data_v8", 1, 1),
        MORNING_ENDS("apple_health_data_v11", 2, 3);

        fun registry(service: HealthMdCoreService): CoreMetricRegistrySnapshot = when (this) {
            NIGHT_BEGINS -> service.getMetricRegistry(CoreMetricRegistryProfile.APPLE_HEALTH_DATA_V8)
            MORNING_ENDS -> service.getMetricRegistryAtAuthority(
                CoreMetricRegistryProfile.APPLE_HEALTH_DATA_V11, 3u, HEALTHMD_WORKOUT_RANGE_REGISTRY_SHA256,
            )
        }

        /**
         * Keys whose meaning differs from Android's. The older rules add up workout minima and maxima,
         * which is not a value to put in a file; the newer ones have no Light-as-Core sleep.
         */
        val excludedKeys: Set<String>
            get() = if (this == NIGHT_BEGINS) WORKOUT_EXTREMA else setOf("sleep_core_hours")

        companion object {
            fun of(attribution: SleepDayAttribution) = when (attribution) {
                SleepDayAttribution.NIGHT_BEGINS -> NIGHT_BEGINS
                SleepDayAttribution.MORNING_ENDS -> MORNING_ENDS
            }
        }
    }

    /** A summary metric: what the core needs to reduce it, and how the file names it. */
    private class Output(
        val key: String,
        val selectionId: String,
        val semanticId: String,
        val isWeighted: Boolean,
        /** False for a field turned off in Format → Custom. */
        val isShown: Boolean,
        val presentation: JsonObject,
    )

    /** Keyed by canonical key, in registry order. */
    private fun outputs(
        registry: CoreMetricRegistrySnapshot,
        authority: Authority,
        settings: ExportSettings,
    ): Map<String, Output> {
        val metrics = registry.metrics.associateBy { it.selectionId }
        val frontmatter = settings.formatCustomization.frontmatterConfig
        return registry.outputs.filter { it.key !in authority.excludedKeys }.mapNotNull { output ->
            val metric = output.selectionIds.firstNotNullOfOrNull(metrics::get) ?: return@mapNotNull null
            val key = frontmatter.outputKey(output.key)
            val isCorrectedWorkout = authority == Authority.MORNING_ENDS &&
                (output.key == "workouts" || output.key.startsWith("workout_"))
            // Apple keeps the older statistic list for these keys under both rules.
            val rules = HealthDataDictionary.rollup(
                dailyAggregation = if (output.key in WORKOUT_EXTREMA) "count" else output.dailyAggregation,
                latestIsPrimary = output.rollup == "latest",
            )
            output.key to Output(
                key = output.key,
                selectionId = metric.selectionId,
                semanticId = metric.semanticId,
                isWeighted = output.rollup == "weighted_average",
                isShown = key != null,
                presentation = buildJsonObject {
                    put("key", key ?: output.key)
                    put("canonical_key", output.key)
                    put("display_name", if (isCorrectedWorkout) workoutLabel(output.key) else metric.referenceName)
                    put("category", metric.categoryId)
                    put("unit", output.unit.takeUnless { it == "unitless" }.orEmpty())
                    put("notes", if (isCorrectedWorkout) workoutNotes(output.rollup) else rules.getValue("notes") as String)
                    put("statistic_order", JsonArray((rules.getValue("statistics") as List<*>).map { JsonPrimitive(it as String) }))
                },
            )
        }.toMap()
    }

    private fun semanticConfiguration(
        request: RangeSummaryRequest,
        authority: Authority,
        registry: CoreMetricRegistrySnapshot,
        sessionId: String,
        outputs: List<Output>,
    ): ByteArray = HealthMdSemanticInputAdapter.canonicalBytes(buildJsonObject {
        put("schema", "healthmd.semantic_session_config")
        put("semantic_input_version", authority.inputVersion)
        put("canonical_model_version", authority.inputVersion)
        put("registry_version", authority.registryVersion)
        put("registry_sha256", registry.registrySha256)
        put("profile_revision", RANGE_PROFILE_REVISION)
        put("session_id", sessionId)
        put("profile", authority.profileId)
        put("calendar_time_zone", request.zoneId.id)
        put("selected_selection_ids", JsonArray(outputs.map { it.selectionId }.distinct().map(::JsonPrimitive)))
        put("disabled_output_keys", JsonArray(emptyList()))
        put("retain_platform_extensions", false)
        put("rollup_periods", JsonArray(listOf(JsonPrimitive("range"))))
        put("rollup_range", buildJsonObject {
            put("start_date", request.startDate.toString())
            put("end_date", request.endDate.toString())
        })
    })

    private fun batches(
        authority: Authority,
        sessionId: String,
        days: List<RangeSummaryDay>,
        outputs: List<Output>,
    ): List<ByteArray> {
        var ordinal = 0L
        val chunks = days.chunked(DAYS_PER_BATCH)
        return chunks.mapIndexed { index, chunk ->
            HealthMdSemanticInputAdapter.canonicalBytes(buildJsonObject {
                put("schema", "healthmd.semantic_input")
                put("semantic_input_version", authority.inputVersion)
                put("session_id", sessionId)
                put("batch_index", index)
                put("final_batch", index == chunks.lastIndex)
                put("owner_dates", JsonArray(chunk.map { JsonPrimitive(it.date.toString()) }))
                put("records", buildJsonArray {
                    for (day in chunk) for (output in outputs) {
                        val value = day.values[output.key] ?: continue
                        val element = when (value) {
                            is RangeSummaryDay.Fixed -> value.element
                            is RangeSummaryDay.Quantity -> HealthMdSemanticInputAdapter.binary64(
                                if (authority == Authority.NIGHT_BEGINS) AppleDailyRounding.round(output.key, value.exact) else value.exact,
                                HealthMdSemanticInputAdapter.internalUnitId(value.unit),
                            )
                        }
                        // v11 weighs by the seconds of the measured workouts; v9 reads the day's workout minutes.
                        val weight = (value as? RangeSummaryDay.Quantity)?.weight.takeIf { authority == Authority.MORNING_ENDS }
                        add(buildJsonObject {
                            put("record_id", "day-${day.date}-${output.key}")
                            put("source_ordinal", ordinal++.toString())
                            put("owner_date", day.date.toString())
                            put("semantic_id", output.semanticId)
                            put("selection_ids", JsonArray(listOf(JsonPrimitive(output.selectionId))))
                            put("attribution", "direct")
                            put("kind", "sdk_aggregate")
                            put("output_key", output.key)
                            put("aggregation", "pass_through")
                            put("start", JsonNull)
                            put("end", JsonNull)
                            put("value", element)
                            put("weight", weight?.let(::exactNumber) ?: JsonNull)
                        })
                    }
                })
            })
        }
    }

    private fun exactNumber(value: Double): JsonElement =
        HealthMdSemanticInputAdapter.binary64(value, "second").getValue("number")

    /** One result with the range metrics asked of each session, and no daily values: only the summary is rendered. */
    private fun summaryOnlyResult(results: List<Pair<JsonObject, Set<String>>>): JsonObject {
        fun outputKey(value: JsonElement) = value.jsonObject.getValue("output_key").jsonPrimitive.content
        val rollups = results.map { (result, _) -> result.getValue("rollups").jsonArray.single().jsonObject }
        val values = rollups.zip(results) { rollup, (_, keys) ->
            rollup.getValue("values").jsonArray.filter { outputKey(it) in keys }
        }.flatten().sortedBy(::outputKey)
        return JsonObject(results.first().first + mapOf(
            "days" to JsonArray(emptyList()),
            "records_accepted" to JsonPrimitive(0),
            "records_filtered" to JsonPrimitive(0),
            "retained_extensions" to JsonArray(emptyList()),
            "rollups" to JsonArray(listOf(JsonObject(rollups.first() + ("values" to clockTimes(JsonArray(values)))))),
        ))
    }

    /** The core averages bedtimes as minutes of the day; the file shows them as `22:30`, as on Apple. */
    private fun clockTimes(element: JsonElement): JsonElement = when (element) {
        is JsonArray -> JsonArray(element.map(::clockTimes))
        is JsonObject -> if ((element["unit"] as? JsonObject)?.get("id") == JsonPrimitive("time_of_day_minute")) {
            val minutes = Math.floorMod(number(element.getValue("number").jsonObject).roundToInt(), MINUTES_PER_DAY)
            buildJsonObject {
                put("value_type", "text")
                put("text", String.format(Locale.ROOT, "%02d:%02d", minutes / 60, minutes % 60))
            }
        } else {
            JsonObject(element.mapValues { clockTimes(it.value) })
        }
        else -> element
    }

    private fun number(exact: JsonObject): Double = if (exact.getValue("representation").jsonPrimitive.content == "binary64") {
        Double.fromBits(exact.getValue("bits").jsonPrimitive.content.toULong(16).toLong())
    } else {
        exact.getValue("decimal").jsonPrimitive.content.toDouble()
    }

    private fun renderConfiguration(
        request: RangeSummaryRequest,
        authority: Authority,
        registry: CoreMetricRegistrySnapshot,
        sessionId: String,
        formats: List<ExportFormat>,
        outputs: List<Output>,
    ): ByteArray = HealthMdSemanticInputAdapter.canonicalBytes(buildJsonObject {
        val settings = request.settings
        fun folder(format: ExportFormat) = if (settings.organizeFormatsIntoFolders) format.formatFolderName else ""
        put("schema", "healthmd.render_session_config")
        put("render_input_version", authority.inputVersion)
        put("artifact_plan_version", authority.inputVersion)
        put("canonical_model_version", authority.inputVersion)
        put("registry_version", authority.registryVersion)
        put("registry_sha256", registry.registrySha256)
        put("profile_revision", RANGE_PROFILE_REVISION)
        put("render_profile_revision", RANGE_PROFILE_REVISION)
        put("request_id", sessionId)
        put("session_id", sessionId)
        put("profile", authority.profileId)
        put("calendar_time_zone", request.zoneId.id)
        put("locale", "en-US")
        put("formats", JsonArray(formats.map { JsonPrimitive(it.coreId) }))
        put("unit_system", "metric")
        put("include_metadata", true)
        put("group_by_category", true)
        put("include_platform_extensions", false)
        put("raw_capture_status", "not_requested")
        put("write_mode", "overwrite")
        put("markdown", buildJsonObject {
            put("use_emoji", false)
            put("section_header_level", 2)
            put("bullet", "-")
            put("include_summary", true)
            put("custom_template", JsonNull)
        })
        put("frontmatter", buildJsonObject {
            put("include_date", true)
            put("date_key", "date")
            put("include_type", true)
            put("type_key", "type")
            put("type_value", "health-data")
        })
        put("custom_frontmatter", JsonObject(emptyMap()))
        put("placeholder_frontmatter", JsonArray(emptyList()))
        put("disabled_frontmatter_keys", JsonArray(emptyList()))
        put("paths", buildJsonObject {
            put("base_directory", settings.subfolder.trim('/'))
            put("filename_template", "{date}")
            put("folder_template", "")
            put("format_folders", buildJsonObject {
                ExportFormat.entries.forEach { put(it.coreId, folder(it)) }
            })
            put("rollup_directory", ExportSettings.RANGE_SUMMARY_DIRECTORY)
            put("bases_suffix", "-bases")
        })
        put("rollups", buildJsonObject {
            put("generated_at", request.generatedAt.truncatedTo(ChronoUnit.SECONDS).toString())
            put("metrics", JsonObject(outputs.associate { it.key to it.presentation }))
        })
        put("api", JsonNull)
    })

    private val ExportFormat.coreId: String
        get() = when (this) {
            ExportFormat.MARKDOWN -> "markdown"
            ExportFormat.OBSIDIAN_BASES -> "obsidian_bases"
            ExportFormat.JSON -> "json"
            ExportFormat.CSV -> "csv"
        }

    private fun workoutLabel(key: String): String =
        key.split('_').joinToString(" ") { word -> word.replaceFirstChar { it.uppercase(Locale.ROOT) } }

    /** Same wording as Apple's `workoutRangeNotes`. */
    private fun workoutNotes(rule: String): String = when (rule) {
        "weighted_average" ->
            "Weighted by active seconds of workouts with this measurement; missing measurements do not contribute."
        "maximum" -> "Maximum available workout measurement in the requested range."
        "minimum" -> "Minimum available workout measurement in the requested range."
        "sum" -> "Sum of available daily workout values in the requested range."
        "union" -> "Distinct recorded workout types in the requested range."
        else -> "Available recorded workout values in the requested range."
    }

    companion object {
        /** The core's limit for one range, as on Apple. */
        const val MAX_DAYS = 10_000L
        private const val RANGE_PROFILE_REVISION = 2
        private const val DAYS_PER_BATCH = 15
        private const val MAX_SESSION_RECORDS = 50_000
        private const val MINUTES_PER_DAY = 24 * 60
        private val WORKOUT_EXTREMA = setOf("workout_max_heart_rate", "workout_min_heart_rate", "workout_max_power")
    }
}
