package com.healthmd.automation

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportProfileResolution
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import org.junit.Test
import java.time.ZoneId

class AutomationProfileResolutionTest {
    @Test
    fun `single automation reference resolves stable id before profile name`() {
        val idMatch = profile(id = "stable-id", name = "Archive")
        val nameMatch = profile(id = "other-id", name = "stable-id")

        val resolution = resolveAutomationProfileReference(
            profiles = listOf(nameMatch, idMatch),
            reference = "stable-id",
        )

        assertThat((resolution as ExportProfileResolution.Resolved).profile)
            .isEqualTo(idMatch)
    }

    @Test
    fun `single automation reference falls back to trimmed case-insensitive name`() {
        val archive = profile(id = "archive-id", name = "Weekly Archive")

        val resolution = resolveAutomationProfileReference(
            profiles = listOf(archive),
            reference = "  weekly archive  ",
        )

        assertThat((resolution as ExportProfileResolution.Resolved).profile)
            .isEqualTo(archive)
    }

    @Test
    fun `resolved profile with invalid snapshot fails closed instead of using live settings`() {
        val profile = profile(id = "invalid", name = "Invalid")

        assertThat(hasInvalidAutomationProfileSnapshot(profile, restoredSettings = null)).isTrue()
        assertThat(
            hasInvalidAutomationProfileSnapshot(profile, restoredSettings = ExportSettings()),
        ).isFalse()
        assertThat(
            hasInvalidAutomationProfileSnapshot(profile = null, restoredSettings = null),
        ).isFalse()
    }

    @Test
    fun `endpoint profile runs with its own destination whatever the live settings hold`() {
        val clinic = "https://intake.clinic.example/upload"
        val profile = endpointProfile(snapshotEndpoint = clinic, profileEndpoint = clinic)

        for (live in listOf("", "https://my.server.example/health")) {
            val restored = restoreAutomationProfileSettings(profile, ExportSettings(apiEndpointUrl = live))

            assertThat(restored?.apiEndpointUrl).isEqualTo(clinic)
            assertThat(restored?.exportTarget).isEqualTo(ExportTarget.API_ENDPOINT)
        }
    }

    @Test
    fun `endpoint profile whose snapshot belongs to another destination fails closed`() {
        val profile = endpointProfile(
            snapshotEndpoint = "https://intake.clinic.example/upload",
            profileEndpoint = "https://other.example/upload",
        )

        assertThat(restoreAutomationProfileSettings(profile, ExportSettings())).isNull()
    }

    private fun endpointProfile(snapshotEndpoint: String, profileEndpoint: String): ExportProfile {
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = snapshotEndpoint,
        )
        return profile(id = "clinic", name = "Clinic").copy(
            settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = ZoneId.of("UTC")),
            ),
            target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = profileEndpoint,
        )
    }

    private fun profile(id: String, name: String) = ExportProfile(
        id = id,
        name = name,
        settingsSnapshotJson = "snapshot",
        target = ExportTarget.DEVICE_FOLDER,
        createdAtEpochMillis = 1L,
        updatedAtEpochMillis = 1L,
    )
}
