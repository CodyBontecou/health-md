package com.healthmd.data.export

import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.MetricSelectionState
import java.util.Collections

internal fun ExportSettings.frozenForAPIAction(): ExportSettings = copy(
    exportFormats = Collections.unmodifiableSet(exportFormats.toSet()),
    metricSelection = MetricSelectionState(
        Collections.unmodifiableSet(metricSelection.enabledMetrics.toSet()),
    ),
    individualTracking = individualTracking.copy(
        enabledMetrics = Collections.unmodifiableSet(individualTracking.enabledMetrics.toSet()),
        metricConfigs = Collections.unmodifiableMap(individualTracking.metricConfigs.toMap()),
    ),
    formatCustomization = formatCustomization.copy(
        frontmatterConfig = formatCustomization.frontmatterConfig.copy(
            fields = Collections.unmodifiableList(
                formatCustomization.frontmatterConfig.fields.map { it.copy() },
            ),
            customFields = Collections.unmodifiableMap(
                formatCustomization.frontmatterConfig.customFields.toMap(),
            ),
            placeholderFields = Collections.unmodifiableList(
                formatCustomization.frontmatterConfig.placeholderFields.toList(),
            ),
        ),
        markdownTemplate = formatCustomization.markdownTemplate.copy(),
    ),
)
