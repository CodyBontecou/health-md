package com.healthmd.domain.billing

import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.toDataTypeSelection
import com.healthmd.rawexport.ExportMode

/**
 * What a clinic-bound send may contain (fix spec S4), applied at send time to whatever settings
 * the run restored, so no editor, inherited setting or stale snapshot can widen it:
 *
 * - the metric selection is intersected with the types the patient chose (never widened);
 * - medical records are never in it: lab results go as their own message without identity;
 * - only Health Connect is read: connected apps (WHOOP and other external providers) are excluded;
 * - the patient's own advanced settings (metadata, individual tracking, granular detail, detail
 *   overrides, daily-note injection, native fields, format customizations) are not inherited;
 *   the payload is the compatibility JSON with defaults.
 */
object ClinicSendScope {
    const val HEALTH_CONNECT_PROVIDER_ID = "health_connect"

    /** [types]: contract ids from the patient's [ClinicDataChoice]. */
    fun restrict(settings: ExportSettings, types: Collection<String>): ExportSettings {
        val selection = MetricSelectionState(enabledMetrics =
            settings.metricSelection.enabledMetrics.intersect(ClinicDataCatalog.metricIds(types)))
        return settings.copy(
            exportMode = ExportMode.COMPATIBILITY,
            exportFormat = ExportFormat.JSON,
            exportFormats = setOf(ExportFormat.JSON),
            // Only the Health Connect categories those metrics need are read.
            dataTypes = selection.toDataTypeSelection(),
            metricSelection = selection,
            includeMetadata = false,
            individualTracking = IndividualTrackingSettings(),
            includeGranularData = false,
            detailOverrides = emptyMap(),
            dailyNoteInjection = DailyNoteInjectionSettings(),
            formatCustomization = FormatCustomization(),
            executionProviderCaptureAuthority = HealthProviderCaptureAuthority(
                selectedProviderId = HEALTH_CONNECT_PROVIDER_ID,
                providerIds = listOf(HEALTH_CONNECT_PROVIDER_ID),
                connectionIds = emptyMap(),
            ),
            executionProviderCaptureAuthorityIsFrozen = true,
        )
    }
}
