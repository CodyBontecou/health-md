package com.healthmd.domain.model

// Metric selection and Format → Custom frontmatter fields (iOS `ExportSettingsSnapshot`
// `setMetricSelection`, `enableFrontmatterFields` and `writesFrontmatter`).

/**
 * Replaces the metric selection. A metric turned on also turns on its frontmatter fields: a note
 * writes a field only when its metric is selected *and* the field is on in Format → Custom, so a
 * field switched off there earlier silently dropped a metric the user had just picked. Fields of
 * metrics that stay on, or are turned off, are unchanged, so Format → Custom still trims a
 * metric's fields (for example Workouts').
 */
fun ExportSettings.withMetricSelection(selection: MetricSelectionState): ExportSettings {
    val newlyEnabled = selection.enabledMetrics - metricSelection.enabledMetrics
    return copy(metricSelection = selection).withFrontmatterFieldsEnabled(newlyEnabled)
}

/** Turns on every Format → Custom field of the given metrics. */
fun ExportSettings.withFrontmatterFieldsEnabled(metricIds: Iterable<String>): ExportSettings {
    val keys = metricIds.flatMapTo(mutableSetOf()) { HealthDataFields.frontmatterKeys(it) }
    val config = formatCustomization.frontmatterConfig
    if (config.fields.none { !it.isEnabled && it.originalKey in keys }) return this
    val fields = config.fields.map { if (it.originalKey in keys) it.copy(isEnabled = true) else it }
    return copy(formatCustomization = formatCustomization.copy(frontmatterConfig = config.copy(fields = fields)))
}

/**
 * Whether [metricId] reaches a daily note's frontmatter: it is selected and at least one of its
 * fields is on in Format → Custom (a field missing from the list counts as on, as in export).
 */
fun ExportSettings.writesFrontmatter(metricId: String): Boolean {
    if (!metricSelection.isEnabled(metricId)) return false
    val keys = HealthDataFields.frontmatterKeys(metricId)
    if (keys.isEmpty()) return true
    val config = formatCustomization.frontmatterConfig
    return keys.any { config.isFieldEnabled(it) }
}


/**
 * The fields the composer's placement (property / text only) acts on for [metricId]: the keys it
 * owns alone. sleep_bedtime and sleep_wake belong to both Total Sleep and In Bed Time on Android,
 * so "Text only" on one must not switch off the other's fields; shared keys stay with Format →
 * Custom. A metric that owns no key alone falls back to all of its keys.
 */
fun placementFrontmatterKeys(metricId: String): List<String> {
    val keys = HealthDataFields.frontmatterKeys(metricId)
    return keys.filter { HealthDataFields.owningMetricIds(it).size <= 1 }.ifEmpty { keys }
}

/**
 * Turns on the placement fields (see [placementFrontmatterKeys]) of the given metrics, leaving
 * keys shared with another metric to Format → Custom.
 */
fun ExportSettings.withPlacementFieldsEnabled(metricIds: Iterable<String>): ExportSettings =
    withFrontmatterConfig { it.withFieldsEnabled(metricIds.flatMapTo(mutableSetOf()) { id -> placementFrontmatterKeys(id) }, true) }

/**
 * Turns off the placement fields (see [placementFrontmatterKeys]) of the given metrics. A key
 * with no entry counts as on (export, counts and conflict checks), so it gets an entry that is
 * off, with the key style a migrated field would take.
 */
fun ExportSettings.withPlacementFieldsDisabled(metricIds: Iterable<String>): ExportSettings =
    withFrontmatterConfig { it.withFieldsEnabled(metricIds.flatMapTo(mutableSetOf()) { id -> placementFrontmatterKeys(id) }, false) }

/** How many of [metricId]'s placement fields are on (missing counts as on), out of how many. */
fun ExportSettings.frontmatterFieldCounts(metricId: String): Pair<Int, Int> {
    val keys = placementFrontmatterKeys(metricId)
    val config = formatCustomization.frontmatterConfig
    return keys.count { config.isFieldEnabled(it) } to keys.size
}

/** The frontmatter keys, as written (renamed), that the selected metrics produce. */
val ExportSettings.writtenMetricFrontmatterKeys: Set<String>
    get() {
        val config = formatCustomization.frontmatterConfig
        return metricSelection.enabledMetrics.flatMapTo(mutableSetOf()) { id ->
            HealthDataFields.frontmatterKeys(id).mapNotNull { config.outputKey(it) }
        }
    }

private fun ExportSettings.withFrontmatterConfig(
    transform: (FrontmatterConfiguration) -> FrontmatterConfiguration,
): ExportSettings {
    val config = formatCustomization.frontmatterConfig
    val updated = transform(config)
    if (updated == config) return this
    return copy(formatCustomization = formatCustomization.copy(frontmatterConfig = updated))
}

/**
 * Switches the given Format → Custom fields on or off. A key with no entry counts as on (export,
 * counts and conflict checks), so switching one off adds an entry that is off, with the key style
 * a migrated field would take; switching one on leaves it missing. Returns this configuration
 * when nothing changes.
 */
fun FrontmatterConfiguration.withFieldsEnabled(keys: Set<String>, enabled: Boolean): FrontmatterConfiguration {
    val listed = fields.map { it.originalKey }.toSet()
    val missing = if (enabled) emptyList() else (keys - listed).sorted()
    if (missing.isEmpty() && fields.none { it.isEnabled != enabled && it.originalKey in keys }) return this
    return copy(
        fields = fields.map { if (it.originalKey in keys) it.copy(isEnabled = enabled) else it } +
            missing.map { CustomFrontmatterField(it, keyStyle.apply(it), isEnabled = false) },
    )
}

/**
 * Which of a metric's frontmatter fields are written is chosen with the metric, in Metrics (#546).
 * A metric "has field choice" when it owns more than one field alone (Workouts' workout_count,
 * workout_minutes, …, or a vital's avg/min/max). Keys shared with another metric (sleep_bedtime,
 * sleep_wake) are not one metric's choice, so they keep their switch in Format → Custom, as with
 * the composer's placement (see [placementFrontmatterKeys]). The choice is stored where it always
 * was, in each field's [CustomFrontmatterField.isEnabled], so saved profiles export the same data.
 */
object MetricFieldChoice {
    /** The fields of [metricId] chosen in Metrics, in registry order. */
    fun fieldKeys(metricId: String): List<String> = placementFrontmatterKeys(metricId)

    /** Whether [metricId] shows a Fields row in Metrics. */
    fun hasFieldChoice(metricId: String): Boolean = fieldKeys(metricId).size > 1

    /** Whether this Format → Custom field is switched in Metrics rather than in Format → Custom. */
    fun isChosenInMetrics(frontmatterKey: String): Boolean =
        HealthDataFields.owningMetricIds(frontmatterKey).any { hasFieldChoice(it) && frontmatterKey in fieldKeys(it) }

    /** How many of [metricId]'s fields are on (missing counts as on), out of how many. */
    fun enabledCount(config: FrontmatterConfiguration, metricId: String): Pair<Int, Int> {
        val keys = fieldKeys(metricId)
        return keys.count { config.isFieldEnabled(it) } to keys.size
    }

    /** The key a field is written as: its rename, else the key style applied to it. */
    fun outputKey(config: FrontmatterConfiguration, frontmatterKey: String): String =
        config.fields.find { it.originalKey == frontmatterKey }?.outputKey ?: config.keyStyle.apply(frontmatterKey)

    /** Switches one of [metricId]'s fields; a key that isn't one of its fields is ignored. */
    fun withField(config: FrontmatterConfiguration, metricId: String, key: String, enabled: Boolean): FrontmatterConfiguration =
        if (key in fieldKeys(metricId)) config.withFieldsEnabled(setOf(key), enabled) else config

    /** "All" / "None": switches every field of [metricId]. */
    fun withAllFields(config: FrontmatterConfiguration, metricId: String, enabled: Boolean): FrontmatterConfiguration =
        config.withFieldsEnabled(fieldKeys(metricId).toSet(), enabled)

    /**
     * [metricId]'s field switches as [edited] has them (original key → on). The fields page keeps
     * only these and saves them onto the stored profile with [withFieldSwitches], so it never
     * touches another metric's fields, renames or a change saved elsewhere.
     */
    fun switches(edited: FrontmatterConfiguration, metricId: String): Map<String, Boolean> =
        fieldKeys(metricId).associateWith { edited.isFieldEnabled(it) }
}

/** Applies field switches (original key → on), as [withFieldsEnabled] does for each. */
fun FrontmatterConfiguration.withFieldSwitches(switches: Map<String, Boolean>): FrontmatterConfiguration =
    withFieldsEnabled(switches.filterValues { it }.keys, true)
        .withFieldsEnabled(switches.filterValues { !it }.keys, false)
