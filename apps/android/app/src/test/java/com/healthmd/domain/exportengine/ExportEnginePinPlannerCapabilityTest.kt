package com.healthmd.domain.exportengine

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.ExportMode
import java.time.ZoneId
import org.junit.Test

class ExportEnginePinPlannerCapabilityTest {
    @Test
    fun folderAndDirectPinsRequireTheCompleteSimpleOverwriteOperation() {
        val supported = simpleSettings()
        val unsupported = listOf(
            supported.copy(writeMode = WriteMode.APPEND),
            supported.copy(writeMode = WriteMode.UPDATE),
            supported.copy(dailyNoteInjection = DailyNoteInjectionSettings(enabled = true)),
            supported.copy(individualTracking = IndividualTrackingSettings(globalEnabled = true)),
            supported.copy(exportMode = ExportMode.RAW_SNAPSHOT),
            supported.copy(exportFormats = emptySet()),
        )

        assertThat(
            ExportEnginePinPlanner.supportsNewScheduledPin(
                supported,
                ExportTarget.DEVICE_FOLDER,
            ),
        ).isTrue()
        assertThat(ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(supported)).isTrue()
        unsupported.forEach { settings ->
            assertThat(
                ExportEnginePinPlanner.supportsNewScheduledPin(
                    settings,
                    ExportTarget.DEVICE_FOLDER,
                ),
            ).isFalse()
            assertThat(
                ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(settings),
            ).isFalse()
        }
    }

    @Test
    fun rangeSummarySettingsDoNotChangeTheDirectPin() {
        for (entries in listOf(false, true)) {
            val off = simpleSettings().copy(individualTracking = IndividualTrackingSettings(globalEnabled = entries))
            val on = off.copy(generateRangeSummary = true, summaryOnlyExport = true)
            assertThat(ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(on))
                .isEqualTo(ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(off))
        }
    }

    @Test
    fun gatewayPinsUseFolderCapabilitiesWithoutChangingTheDestination() {
        val gateway = simpleSettings().copy(exportTarget = ExportTarget.AGENT_DATA_GATEWAY)
        assertThat(ExportEnginePinPlanner.supportsNewScheduledPin(gateway, ExportTarget.AGENT_DATA_GATEWAY)).isTrue()
        for (unsupported in listOf(gateway.copy(writeMode = WriteMode.APPEND),
            gateway.copy(dailyNoteInjection = DailyNoteInjectionSettings(enabled = true)),
            gateway.copy(exportMode = ExportMode.RAW_SNAPSHOT))) {
            assertThat(ExportEnginePinPlanner.supportsNewScheduledPin(unsupported, ExportTarget.AGENT_DATA_GATEWAY)).isFalse()
        }
        assertThat(gateway.exportTarget).isEqualTo(ExportTarget.AGENT_DATA_GATEWAY)
    }

    @Test
    fun apiPinsRequireCompatibilityRecordsAndAtLeastOneFormatButIgnoreFileWriteMode() {
        val supported = simpleSettings().copy(writeMode = WriteMode.APPEND)

        assertThat(
            ExportEnginePinPlanner.supportsNewScheduledPin(
                supported,
                ExportTarget.API_ENDPOINT,
            ),
        ).isTrue()
        assertThat(
            ExportEnginePinPlanner.supportsNewScheduledPin(
                supported.copy(exportFormats = emptySet()),
                ExportTarget.API_ENDPOINT,
            ),
        ).isFalse()
        assertThat(
            ExportEnginePinPlanner.supportsNewScheduledPin(
                supported.copy(exportMode = ExportMode.RAW_SNAPSHOT),
                ExportTarget.API_ENDPOINT,
            ),
        ).isFalse()
    }

    /** Scheduled snapshots with Morning ends need this pin, so refusing it refuses the whole run. */
    @Test
    fun morningEndsAcceptsNoFormatsOnlyWithDailyNotesOnly() {
        val morning = simpleSettings().copy(
            exportFormats = emptySet(),
            writeMode = WriteMode.UPDATE,
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true),
            individualTracking = IndividualTrackingSettings(globalEnabled = true),
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.MORNING_ENDS,
                exportProfileID = "android-sleep-v6"),
        )
        val off = morning.copy(dailyNoteInjection = morning.dailyNoteInjection.copy(dailyNotesOnly = false))

        for (target in listOf(ExportTarget.DEVICE_FOLDER, ExportTarget.API_ENDPOINT)) {
            assertThat(ExportEnginePinPlanner.supportsNewScheduledPin(morning, target)).isTrue()
            assertThat(ExportEnginePinPlanner.supportsNewScheduledPin(off, target)).isFalse()
        }
        assertThat(ExportEnginePinPlanner.supportsWakeDateDailyNote(morning)).isTrue()
        assertThat(ExportEnginePinPlanner.supportsWakeDateDailyNote(off)).isFalse()
        assertThat(ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(morning)).isTrue()
        assertThat(ExportEnginePinPlanner.supportsNewDirectGeneratedFilesPin(off)).isFalse()
        // Saved formats apply again with the mode off.
        assertThat(ExportEnginePinPlanner.supportsNewScheduledPin(
            off.copy(exportFormats = setOf(ExportFormat.JSON)), ExportTarget.DEVICE_FOLDER)).isTrue()
    }

    private fun simpleSettings(): ExportSettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        writeMode = WriteMode.OVERWRITE,
    )
}
