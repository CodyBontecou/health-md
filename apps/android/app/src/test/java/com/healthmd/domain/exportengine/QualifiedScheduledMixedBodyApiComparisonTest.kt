package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.testing.syntheticExportEnginePin
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QualifiedScheduledMixedBodyApiComparisonTest {
    @Test fun admitsOnlyTheSettingsSnapshotUsedForNativeCapture() {
        val day = LocalDate.of(2026, 7, 27)
        val context = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val pin = syntheticExportEnginePin(zoneId = "UTC").copy(registrySha256 = HEALTHMD_CORE_REGISTRY_SHA256)
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://synthetic.invalid/scheduled",
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = true),
            includeMetadata = true,
            groupByCategory = true,
            includeGranularData = false,
        )
        fun snapshot(value: ExportSettings) = AndroidExportSettingsSnapshot.capture(value, pin, context.zoneId, context)
        val original = snapshot(settings)
        val accepted = original.restoreOnto(settings).copy(executionEnginePin = pin)
        val request = FrozenAPIExportRequest.capture(
            listOf(day), listOf(HealthData(day, activity = ActivityData(steps = 11),
                body = BodyData(weight = 80.0, height = 2.0, bmi = 20.0))),
            emptyList(), accepted, ExportEngineMode.shadow, APIExportIds("request", "session"),
            "UTC", Instant.parse("2026-07-28T00:00:00Z"),
        )
        fun admits(value: AndroidExportSettingsSnapshot) = QualifiedScheduledMixedBodyApiComparison.admits(
            request, "profile-api-synthetic", AndroidExportSettingsSnapshotCodec.encodeCanonical(value),
            settings.apiEndpointUrl,
        )

        assertTrue(admits(original))
        assertFalse(admits(snapshot(settings.copy(includeMetadata = false))))
        assertFalse(admits(snapshot(settings.copy(apiEndpointUrl = "https://synthetic.invalid/other"))))
    }
}
