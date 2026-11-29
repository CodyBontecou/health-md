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
fun ExportSettings.withPlacementFieldsEnabled(metricIds: Iterable<String>): ExportSettings {
    val keys = metricIds.flatMapTo(mutableSetOf()) { placementFrontmatterKeys(it) }
    val config = formatCustomization.frontmatterConfig
    if (config.fields.none { !it.isEnabled && it.originalKey in keys }) return this
    val fields = config.fields.map { if (it.originalKey in keys) it.copy(isEnabled = true) else it }
    return copy(formatCustomization = formatCustomization.copy(frontmatterConfig = config.copy(fields = fields)))
}

/**
 * Turns off the placement fields (see [placementFrontmatterKeys]) of the given metrics. A key
 * with no entry counts as on (export, counts and conflict checks), so it gets an entry that is
 * off, with the key style a migrated field would take.
 */
fun ExportSettings.withPlacementFieldsDisabled(metricIds: Iterable<String>): ExportSettings {
    val keys = metricIds.flatMapTo(mutableSetOf()) { placementFrontmatterKeys(it) }
    val config = formatCustomization.frontmatterConfig
    val listed = config.fields.map { it.originalKey }.toSet()
    val missing = (keys - listed).sorted()
    if (missing.isEmpty() && config.fields.none { it.isEnabled && it.originalKey in keys }) return this
    val fields = config.fields.map { if (it.originalKey in keys) it.copy(isEnabled = false) else it } +
        missing.map { CustomFrontmatterField(it, config.keyStyle.apply(it), isEnabled = false) }
    return copy(formatCustomization = formatCustomization.copy(frontmatterConfig = config.copy(fields = fields)))
}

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
