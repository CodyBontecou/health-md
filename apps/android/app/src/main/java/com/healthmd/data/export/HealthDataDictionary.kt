package com.healthmd.data.export

import com.healthmd.domain.model.DailyRecordSchemaProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.UnitConverter
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.registry.DataDictionaryField
import com.healthmd.domain.registry.DataDictionaryFields

/**
 * Renders [ExportSettings.DATA_DICTIONARY_FILENAME], byte for byte in the layout of Apple's
 * `HealthMetricsDictionary` (`JSONEncoder` with `prettyPrinted` and `sortedKeys`, then a line break).
 *
 * It lists every summary key these settings can write, whatever metrics are selected, under the name
 * the user gave it. Rows come from the shared metric registry ([DataDictionaryFields]).
 */
object HealthDataDictionary {
    fun render(settings: ExportSettings): String {
        val customization = settings.formatCustomization
        val config = customization.frontmatterConfig
        val profile = settings.dailyRecordSchemaProfile()
        val writtenKeys = HealthDataFields.writtenKeys(
            isWakeDate = profile == DailyRecordSchemaProfile.ANDROID_SLEEP_V6,
            includeLegacyAndroidAliases = customization.includeLegacyAndroidAliases,
            includeAndroidNativeFields = customization.includeAndroidNativeFields,
        )
        val entries = DataDictionaryFields.all
            .filter { it.key in writtenKeys }
            .map { field ->
                // A field that is turned off keeps its place, under its default name.
                val key = config.outputKey(field.key) ?: config.keyStyle.apply(field.key)
                key to entry(field, key, unit(field, customization.unitConverter), profile.schemaVersion)
            }
            .distinctBy { it.first }
            .sortedBy { it.first }
            .map { it.second }
        return buildString {
            appendJson(entries, indent = 0)
            append('\n')
        }
    }

    /** The unit of the value as written: Android converts these fields to the user's unit system. */
    internal fun unit(field: DataDictionaryField, converter: UnitConverter): String = when (field.key) {
        "body_temperature", "body_temperature_avg", "body_temperature_min", "body_temperature_max",
        "basal_body_temperature" -> converter.temperatureUnit()
        "weight_kg", "lean_body_mass_kg", "body_water_mass_kg", "bone_mass_kg" -> converter.weightUnit()
        // Written as one number of centimetres or inches, never as feet and inches.
        "height_m" -> if (converter.preference == UnitPreference.IMPERIAL) "in" else "cm"
        "water_l" -> converter.volumeUnit()
        else -> field.unit
    }

    private fun entry(field: DataDictionaryField, key: String, unit: String, schemaVersion: Int): Map<String, Any> = mapOf(
        "aggregation" to field.dailyAggregation,
        "canonicalKey" to field.key,
        "category" to field.category,
        "dailyAggregation" to field.dailyAggregation,
        "displayName" to field.displayName,
        "healthKitAggregation" to "none",
        "key" to key,
        "metricId" to field.metricId,
        "metricType" to field.metricType,
        "rollup" to rollup(field.dailyAggregation, field.latestIsPrimary),
        "schemaVersion" to schemaVersion,
        "unit" to unit,
    )

    /** Same rules and wording as Apple's `HealthMetricsDictionary.rollupRule`. */
    internal fun rollup(dailyAggregation: String, latestIsPrimary: Boolean): Map<String, Any> = when (dailyAggregation) {
        "sum", "duration_sum", "count" -> rollup(
            primary = "sum",
            statistics = listOf("sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"),
            notes = "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.",
        )
        "average" -> rollup(
            primary = "average",
            statistics = listOf("average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"),
            notes = "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.",
        )
        "weighted_average" -> rollup(
            primary = "weighted_average",
            statistics = listOf("weighted_average", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"),
            notes = "Daily workout values are duration-weighted. Period roll-ups should recompute from workout details when present; otherwise average daily values.",
            preferredSource = "workout_details_when_available",
            weightedBy = "duration",
        )
        "minimum" -> rollup(
            primary = "minimum",
            statistics = listOf("minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"),
            notes = "Use the minimum of exported daily minima for the period minimum.",
        )
        "maximum" -> rollup(
            primary = "maximum",
            statistics = listOf("maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"),
            notes = "Use the maximum of exported daily maxima for the period maximum.",
        )
        "first_time", "last_time" -> rollup(
            primary = "time_of_day",
            statistics = listOf("earliest_time", "latest_time", "average_time_of_day", "days_counted"),
            notes = "Summarize the time-of-day values across days; keep dates separate from clock-time calculations.",
        )
        "list" -> rollup(
            primary = "union",
            statistics = listOf("union", "value_counts", "days_counted"),
            notes = "Merge list values across days and keep occurrence counts for each value.",
        )
        "category_latest" -> rollup(
            primary = "histogram",
            statistics = listOf("latest", "value_counts", "days_counted"),
            notes = "Keep the latest category value and counts for every category value seen in the period.",
        )
        "latest" -> if (latestIsPrimary) {
            rollup(
                primary = "latest",
                statistics = listOf("latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"),
                notes = "Use the latest daily value as the headline period value, with min/max/average for trend context.",
            )
        } else {
            rollup(
                primary = "average",
                statistics = listOf("average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"),
                notes = "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.",
            )
        }
        else -> error("Unknown daily aggregation $dailyAggregation")
    }

    private fun rollup(
        primary: String,
        statistics: List<String>,
        notes: String,
        preferredSource: String = "daily_frontmatter",
        weightedBy: String? = null,
    ): Map<String, Any> = listOfNotNull(
        "notes" to notes,
        "nullHandling" to "ignore_missing_days_and_report_days_counted",
        "periods" to listOf("weekly", "monthly", "yearly"),
        "preferredSource" to preferredSource,
        "primary" to primary,
        "statistics" to statistics,
        weightedBy?.let { "weightedBy" to it },
    ).toMap()

    /** Maps are written in the order given, which is alphabetical everywhere in this file. */
    private fun StringBuilder.appendJson(value: Any, indent: Int) {
        when (value) {
            is Map<*, *> -> appendContainer('{', '}', value.entries, indent) { (key, child) ->
                appendString(key as String)
                append(" : ")
                appendJson(checkNotNull(child), indent + 1)
            }
            is List<*> -> appendContainer('[', ']', value, indent) { appendJson(checkNotNull(it), indent + 1) }
            is String -> appendString(value)
            else -> append(value)
        }
    }

    private fun <T> StringBuilder.appendContainer(
        open: Char,
        close: Char,
        items: Collection<T>,
        indent: Int,
        appendItem: (T) -> Unit,
    ) {
        append(open).append('\n')
        items.forEachIndexed { index, item ->
            if (index > 0) append(",\n")
            repeat(indent + 1) { append("  ") }
            appendItem(item)
        }
        append('\n')
        repeat(indent) { append("  ") }
        append(close)
    }

    /** Apple's `JSONEncoder` escapes: it writes `/` as `\\/` and leaves other printable text alone. */
    private fun StringBuilder.appendString(value: String) {
        append('"')
        for (char in value) {
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '/' -> append("\\/")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char < ' ') append("\\u%04x".format(java.util.Locale.ROOT, char.code)) else append(char)
            }
        }
        append('"')
    }
}
