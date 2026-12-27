package com.healthmd.domain.billing

import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.rawexport.ExportMode

/**
 * What a clinic-bound send may contain (fix spec S4), applied at send time to whatever settings
 * the run restored, so no editor, inherited setting or stale snapshot can widen it:
 *
 * - the metric selection is intersected with the policy's data types (never widened);
 * - only Health Connect is read: connected apps (WHOOP and other external providers) are excluded;
 * - the patient's own advanced settings (metadata, individual tracking, granular detail, detail
 *   overrides, daily-note injection, native fields, format customizations) are not inherited;
 *   the payload is the compatibility JSON with defaults.
 */
object ClinicSendScope {
    const val HEALTH_CONNECT_PROVIDER_ID = "health_connect"

    fun restrict(settings: ExportSettings, types: Collection<ClinicDataType>): ExportSettings {
        val allowed = ClinicPolicyMetrics.metricIds(types)
        return settings.copy(
            exportMode = ExportMode.COMPATIBILITY,
            exportFormat = ExportFormat.JSON,
            exportFormats = setOf(ExportFormat.JSON),
            dataTypes = dataTypes(types),
            metricSelection = MetricSelectionState(enabledMetrics = settings.metricSelection.enabledMetrics.intersect(allowed)),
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

    /** Only the Health Connect categories the policy's types read. */
    fun dataTypes(types: Collection<ClinicDataType>): DataTypeSelection = DataTypeSelection().deselectAll().copy(
        sleep = ClinicDataType.SLEEP in types,
        heart = ClinicDataType.HEART_RATE in types || ClinicDataType.HEART_RATE_VARIABILITY in types,
        activity = ClinicDataType.STEPS in types,
        workouts = ClinicDataType.WORKOUTS in types,
        body = ClinicDataType.BODY_MASS in types,
    )
}
