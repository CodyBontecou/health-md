package com.healthmd.domain.model

import kotlinx.serialization.Serializable
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

@Serializable
data class MetricTrackingConfig(
    val trackIndividually: Boolean = false,
    val customFolder: String? = null,
)

@Serializable
data class IndividualTrackingSettings(
    val globalEnabled: Boolean = false,
    /**
     * Legacy Android v1 list. Kept so saved settings that only contain `enabledMetrics` decode
     * cleanly; new mutations keep it in sync with [metricConfigs].
     */
    val enabledMetrics: Set<String> = emptySet(),
    val metricConfigs: Map<String, MetricTrackingConfig> = emptyMap(),
    val entriesFolder: String = "entries",
    val organizeByCategory: Boolean = true,
    /**
     * Android's original names (`{metric}-{date}-{time}`, ISO date, `HH-mm`, readable metric name)
     * remain the stored default so anything saved before iPhone naming existed keeps its file
     * names. New installs get [iphoneDefaults].
     */
    val filenameTemplate: String = LEGACY_FILENAME_TEMPLATE,
    /**
     * Use iPhone's meaning of the template tokens. Absent in anything saved before it existed,
     * which therefore keeps the original Android naming.
     */
    val iphoneNaming: Boolean = false,
    /**
     * Use iPhone's category names (`body_measurements`, `reproductive_health`) for the category
     * folder and the `type` property. Separate from [iphoneNaming] because installs that already
     * had that flag wrote files under `body` and `reproductive`; absent in their saved settings,
     * so those files stay where they are.
     */
    val iphoneCategoryNames: Boolean = false,
) {
    val trackedMetricIds: Set<String>
        get() = migratedMetricIds(rawTrackedMetricIds)

    val trackedMetricCount: Int
        get() = trackedMetricIds.count { it in HealthMetrics.allMetrics.map { metric -> metric.id }.toSet() }

    val requiresGranularData: Boolean
        get() = globalEnabled && trackedMetricIds.any { it in GRANULAR_TRACKING_METRICS }

    /**
     * Source detail individual entries need internally, per detail group. Capture reads it even
     * when compatibility files summarize that group; writers never emit it unless requested.
     */
    fun requiredDetailSelection(): ExportDetailSelection {
        if (!globalEnabled) return ExportDetailSelection.SUMMARY
        val tracked = trackedMetricIds.filter { it in GRANULAR_TRACKING_METRICS }.toSet()
        fun any(vararg ids: String) = ids.any { it in tracked }
        val sleep = tracked.any { it.startsWith("sleep_") }
        return ExportDetailSelection(
            sleepSessions = sleep,
            sleepStages = sleep,
            activity = any("steps"),
            heart = any("avg_hr", "min_hr", "max_hr", "walking_hr", "hrv"),
            vitals = any("blood_oxygen", "respiratory_rate", "body_temp", "bp_systolic", "bp_diastolic", "blood_glucose"),
            mindfulness = any("mindful_minutes", "mindful_sessions"),
            workouts = any("workouts"),
        )
    }

    fun isMetricEnabled(metricId: String): Boolean = metricId in trackedMetricIds

    fun shouldTrackIndividually(metricId: String): Boolean = globalEnabled && isMetricEnabled(metricId)

    fun shouldTrackAny(vararg metricIds: String): Boolean = globalEnabled && metricIds.any { isMetricEnabled(it) }

    fun configFor(metricId: String): MetricTrackingConfig {
        val direct = metricConfigs[metricId]
        if (direct != null) return direct
        val legacyKey = when (metricId) {
            "bp_systolic", "bp_diastolic" -> "blood_pressure"
            else -> metricId
        }
        return if (legacyKey in enabledMetrics) MetricTrackingConfig(trackIndividually = true) else MetricTrackingConfig()
    }

    fun enableAll(allMetrics: List<String> = HealthMetrics.allMetrics.map { it.id }): IndividualTrackingSettings =
        withTrackedMetricIds(allMetrics.toSet())

    fun disableAll(): IndividualTrackingSettings = copy(enabledMetrics = emptySet(), metricConfigs = emptyMap())

    fun enableSuggested(): IndividualTrackingSettings = withTrackedMetricIds(suggestedMetrics)

    fun toggleMetric(metric: String): IndividualTrackingSettings {
        val normalized = migratedMetricIds(setOf(metric))
        val currentlyEnabled = normalized.any { it in trackedMetricIds }
        val next = if (currentlyEnabled) trackedMetricIds - normalized else trackedMetricIds + normalized
        return withTrackedMetricIds(next)
    }

    fun enableCategory(category: HealthMetricCategory): IndividualTrackingSettings {
        val metricIds = HealthMetrics.metricsForCategory(category).map { it.id }.toSet()
        return withTrackedMetricIds(trackedMetricIds + metricIds)
    }

    fun disableCategory(category: HealthMetricCategory): IndividualTrackingSettings {
        val metricIds = HealthMetrics.metricsForCategory(category).map { it.id }.toSet()
        return withTrackedMetricIds(trackedMetricIds - metricIds)
    }

    fun toggleCategory(category: HealthMetricCategory): IndividualTrackingSettings =
        if (isCategoryFullyEnabled(category)) disableCategory(category) else enableCategory(category)

    fun enabledCountForCategory(category: HealthMetricCategory): Int =
        HealthMetrics.metricsForCategory(category).count { it.id in trackedMetricIds }

    fun totalMetricCount(category: HealthMetricCategory): Int =
        HealthMetrics.metricsForCategory(category).size

    fun isCategoryFullyEnabled(category: HealthMetricCategory): Boolean {
        val total = totalMetricCount(category)
        return total > 0 && enabledCountForCategory(category) == total
    }

    fun isCategoryPartiallyEnabled(category: HealthMetricCategory): Boolean {
        val total = totalMetricCount(category)
        val enabled = enabledCountForCategory(category)
        return total > 0 && enabled in 1 until total
    }

    /**
     * New-install defaults for an explicit reset. [iphoneCategoryNames] records which folders this
     * install already writes, not a choice, so it stays: a reset never starts a second folder.
     */
    fun resetToDefaults(): IndividualTrackingSettings =
        iphoneDefaults().copy(iphoneCategoryNames = iphoneCategoryNames)

    /** The category folder and the `type` property of an entry note (workout notes use `workout` as type). */
    fun categoryName(category: HealthMetricCategory): String =
        if (iphoneCategoryNames) category.templateName() else category.folderName()

    fun relativePathFor(
        metricId: String,
        metricSlug: String,
        category: HealthMetricCategory,
        timestamp: LocalDateTime,
    ): String {
        val categoryFolder = categoryName(category)
        val rawName = if (!iphoneNaming) {
            filenameTemplate
                .replace("{metric}", metricSlug.toPathSegment())
                .replace("{date}", timestamp.toLocalDate().toString())
                .replace("{time}", timestamp.format(LEGACY_TIME_FORMATTER))
                .replace("{category}", categoryFolder)
        } else {
            filenameTemplate
                .replace("{date}", timestamp.format(DATE_FORMATTER))
                .replace("{time}", timestamp.format(TIME_FORMATTER))
                .replace("{metric}", appleMetricId(metricId))
                .replace("{category}", category.templateName())
        }
        val filename = rawName
            .let { if (it.endsWith(".md", ignoreCase = true)) it else "$it.md" }
            .toPathSegment(allowDot = true)

        val customFolder = configFor(metricId).customFolder?.trim('/')?.takeIf { it.isNotBlank() }
        val folder = customFolder ?: categoryFolder.takeIf { organizeByCategory }
        return joinRelativePath(entriesFolder.trim('/'), folder, filename)
    }

    private fun withTrackedMetricIds(metricIds: Set<String>): IndividualTrackingSettings {
        val migrated = migratedMetricIds(metricIds)
        val nextConfigs = migrated.associateWith { metricId ->
            configFor(metricId).copy(trackIndividually = true)
        }
        return copy(enabledMetrics = migrated, metricConfigs = nextConfigs)
    }

    private val rawTrackedMetricIds: Set<String>
        get() = buildSet {
            addAll(enabledMetrics)
            metricConfigs.forEach { (metricId, config) ->
                if (config.trackIndividually) add(metricId)
            }
        }

    companion object {
        const val DEFAULT_FILENAME_TEMPLATE = "{date}_{time}_{metric}"
        const val LEGACY_FILENAME_TEMPLATE = "{metric}-{date}-{time}"

        /** Settings for a new install: iPhone's default template, token meaning and category names. */
        fun iphoneDefaults(): IndividualTrackingSettings =
            IndividualTrackingSettings(
                filenameTemplate = DEFAULT_FILENAME_TEMPLATE,
                iphoneNaming = true,
                iphoneCategoryNames = true,
            )

        private val DATE_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy_MM_dd")
        private val TIME_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("HHmm")
        private val LEGACY_TIME_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("HH-mm")

        /** Apple metric ids for the Android ids that differ (see SharedSetupCanonicalAliases). */
        private val APPLE_METRIC_IDS = mapOf(
            "avg_hr" to "heart_rate_avg",
            "min_hr" to "heart_rate_min",
            "max_hr" to "heart_rate_max",
            "walking_hr" to "walking_heart_rate",
            "resting_hr" to "resting_heart_rate",
            "body_temp" to "body_temperature",
            "bp_systolic" to "blood_pressure_systolic",
            "bp_diastolic" to "blood_pressure_diastolic",
            "sleep_light" to "sleep_core",
        )

        internal fun appleMetricId(androidMetricId: String): String =
            APPLE_METRIC_IDS[androidMetricId] ?: androidMetricId

        /** Apple's category folder, `type` and `{category}`: the display name lowercased with spaces as underscores. */
        private fun HealthMetricCategory.templateName(): String = when (this) {
            HealthMetricCategory.BODY -> "body_measurements"
            HealthMetricCategory.REPRODUCTIVE -> "reproductive_health"
            else -> name.lowercase()
        }

        val suggestedMetrics = setOf(
            "workouts",
            "bp_systolic",
            "bp_diastolic",
            "blood_glucose",
            "weight",
            "steps",
            "avg_hr",
            "hrv",
            "blood_oxygen",
            "respiratory_rate",
            "body_temp",
            "sleep_total",
            "mindful_sessions",
        )

        fun isSuggested(metricId: String): Boolean = metricId in suggestedMetrics

        private val GRANULAR_TRACKING_METRICS = setOf(
            "steps",
            "avg_hr",
            "min_hr",
            "max_hr",
            "walking_hr",
            "hrv",
            "blood_oxygen",
            "respiratory_rate",
            "body_temp",
            "bp_systolic",
            "bp_diastolic",
            "blood_glucose",
            "sleep_total",
            "sleep_deep",
            "sleep_rem",
            "sleep_light",
            "sleep_awake",
            "sleep_in_bed",
            "mindful_minutes",
            "mindful_sessions",
            "workouts",
        )

        private fun migratedMetricIds(metricIds: Set<String>): Set<String> = buildSet {
            metricIds.forEach { metricId ->
                when (metricId) {
                    "blood_pressure" -> {
                        add("bp_systolic")
                        add("bp_diastolic")
                    }
                    "blood_pressure_systolic" -> add("bp_systolic")
                    "blood_pressure_diastolic" -> add("bp_diastolic")
                    "mindful_minutes" -> add("mindful_minutes")
                    else -> add(metricId)
                }
            }
        }
    }
}

/** Android's original category names, kept for installs without [IndividualTrackingSettings.iphoneCategoryNames]. */
private fun HealthMetricCategory.folderName(): String = when (this) {
    HealthMetricCategory.SLEEP -> "sleep"
    HealthMetricCategory.ACTIVITY -> "activity"
    HealthMetricCategory.HEART -> "heart"
    HealthMetricCategory.RESPIRATORY -> "respiratory"
    HealthMetricCategory.VITALS -> "vitals"
    HealthMetricCategory.BODY -> "body"
    HealthMetricCategory.NUTRITION -> "nutrition"
    HealthMetricCategory.MOBILITY -> "mobility"
    HealthMetricCategory.CYCLING -> "cycling"
    HealthMetricCategory.HEARING -> "hearing"
    HealthMetricCategory.MINDFULNESS -> "mindfulness"
    HealthMetricCategory.REPRODUCTIVE -> "reproductive"
    HealthMetricCategory.SYMPTOMS -> "symptoms"
    HealthMetricCategory.MEDICATIONS -> "medications"
    HealthMetricCategory.OTHER -> "other"
    HealthMetricCategory.WORKOUTS -> "workouts"
}

private fun String.toPathSegment(allowDot: Boolean = false): String {
    val allowed = map { char ->
        when {
            char.isLetterOrDigit() -> char
            char == '-' || char == '_' || (allowDot && char == '.') -> char
            else -> '-'
        }
    }.joinToString("")
        .trim('-', '_', '.')
        .replace(Regex("-+"), "-")
    return allowed.ifBlank { "entry" }
}

private fun joinRelativePath(vararg parts: String?): String {
    val cleaned = mutableListOf<String>()
    for (part in parts) {
        val normalized = part?.trim('/')?.takeIf { it.isNotBlank() } ?: continue
        if (cleaned.isNotEmpty()) {
            val current = cleaned.joinToString("/")
            if (normalized == current || normalized.startsWith("$current/")) {
                cleaned.clear()
                cleaned.addAll(normalized.split('/').filter { it.isNotBlank() })
                continue
            }
        }
        cleaned.addAll(normalized.split('/').filter { it.isNotBlank() })
    }
    return cleaned.joinToString("/")
}
