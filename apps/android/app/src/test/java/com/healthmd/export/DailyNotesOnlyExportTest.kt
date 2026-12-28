package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Test

class DailyNotesOnlyExportTest {
    private val folderUri = "content://exports"
    private val written = mutableListOf<String>()

    private fun settings(dailyNotesOnly: Boolean) = ExportSettings(
        exportFormat = ExportFormat.MARKDOWN,
        exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON),
        dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = dailyNotesOnly),
    )

    private fun repository(folder: FileExportManager = recordingFolder(written)): ExportRepositoryImpl {
        val settingsRepository = mockk<SettingsRepository>()
        coEvery { settingsRepository.getExportFolderUri() } returns folderUri
        return ExportRepositoryImpl(folder, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), settingsRepository)
    }

    @Test
    fun export_withModeOnWritesOnlyTheDailyNote() = runTest {
        assertThat(repository().exportHealthData(ExportFixtures.fullDay, settings(true))).isTrue()
        assertThat(written).containsExactly("Daily/2026-03-15.md")
    }

    @Test
    fun export_withModeOnAndNoFormatsStillSucceeds() = runTest {
        val s = settings(true).copy(exportFormats = emptySet())
        assertThat(repository().exportHealthData(ExportFixtures.fullDay, s)).isTrue()
        assertThat(written).containsExactly("Daily/2026-03-15.md")
    }

    @Test
    fun export_turningModeOffRestoresAggregateFormats() = runTest {
        assertThat(repository().exportHealthData(ExportFixtures.fullDay, settings(false))).isTrue()
        assertThat(written).containsExactly("aggregate", "aggregate", "Daily/2026-03-15.md")
    }

    @Test
    fun export_withModeOnWritesNoIndividualEntriesOrSidecars() = runTest {
        val tracked = settings(true).copy(individualTracking = ENTRIES)
        assertThat(repository().exportHealthData(ExportFixtures.fullDay, tracked)).isTrue()
        assertThat(written).containsExactly("Daily/2026-03-15.md")
        assertThat(repository().previewHealthData(ExportFixtures.fullDay, tracked).files).isEmpty()

        // The same saved entries come back with the mode off.
        written.clear()
        val off = tracked.copy(dailyNoteInjection = tracked.dailyNoteInjection.copy(dailyNotesOnly = false))
        assertThat(repository().exportHealthData(ExportFixtures.fullDay, off)).isTrue()
        assertThat(written - setOf("aggregate", "Daily/2026-03-15.md")).isNotEmpty()
    }

    @Test
    fun orchestrator_withModeOnWritesNoNativeDetailSnapshots() = runTest {
        val rawDates = mutableListOf<LocalDate>()
        val raw = mockk<RawSnapshotService>()
        coEvery { raw.exportRange(any(), any(), any(), any(), any(), any(), any(), any(), any()) } answers {
            rawDates += firstArg<LocalDate>()
            ExportResult(1, 1, artifactCount = 1)
        }
        val day = ExportFixtures.fullDay.date
        val health = FakeHealthRepository().apply { putData(ExportFixtures.fullDay) }
        val orchestrator = ExportOrchestrator(health, repository(), raw)
        val on = settings(true).let { it.copy(
            metricSelection = it.metricSelection.copy(nativeDetailMetricIds = setOf("steps")),
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            executionSleepCaptureAuthorityIsFrozen = true,
        ) }

        assertThat(orchestrator.exportDates(listOf(day), on).successCount).isEqualTo(1)
        assertThat(rawDates).isEmpty()
        assertThat(written).containsExactly("Daily/2026-03-15.md")

        val off = on.copy(dailyNoteInjection = on.dailyNoteInjection.copy(dailyNotesOnly = false))
        assertThat(orchestrator.exportDates(listOf(day), off).successCount).isEqualTo(1)
        assertThat(rawDates).containsExactly(day)
    }

    /** Runs one day through the orchestrator with the Night begins setting frozen. */
    private suspend fun exportDay(settings: ExportSettings, folder: FileExportManager = recordingFolder(written)): ExportResult {
        val health = FakeHealthRepository().apply { putData(ExportFixtures.fullDay) }
        return ExportOrchestrator(health, repository(folder)).exportDates(listOf(ExportFixtures.fullDay.date), settings.copy(
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            executionSleepCaptureAuthorityIsFrozen = true,
        ))
    }

    private fun ExportSettings.withoutCreating() =
        copy(dailyNoteInjection = dailyNoteInjection.copy(createIfMissing = false))

    @Test
    fun missingNoteWithCreationOffIsAFailedDayWithItsReason() = runTest {
        val result = exportDay(settings(true).withoutCreating())
        assertThat(result.successCount).isEqualTo(0)
        assertThat(result.artifactCount).isEqualTo(0)
        val failure = result.failedDateDetails.single()
        assertThat(failure.reason).isEqualTo(ExportFailureReason.DAILY_NOTE_SKIPPED)
        assertThat(failure.errorDetails).isEqualTo("Daily note not found and creation is disabled")
        assertThat(failure.needsRetry).isFalse()
        assertThat(written).isEmpty()
    }

    @Test
    fun existingNoteWithCreationOffIsExported() = runTest {
        val folder = recordingFolder(written)
        every { folder.fileExistsAtRelativePath(any(), any()) } returns true
        every { folder.readFileAtRelativePath(any(), any()) } returns "My journal"
        every { folder.inspectDurableFile(any(), any()) } returns
            FileExportManager.DurableFileInspection.Found("note", "My journal".encodeToByteArray())
        val result = exportDay(settings(true).withoutCreating(), folder)
        assertThat(result.isFullSuccess).isTrue()
        assertThat(written).containsExactly("Daily/2026-03-15.md")
    }

    @Test
    fun nothingToAddIsAFailedDayEvenWhenCreationIsOn() = runTest {
        val on = settings(true)
        val result = exportDay(on.copy(formatCustomization = on.formatCustomization.copy(
            frontmatterConfig = FrontmatterConfiguration().let { config ->
                config.copy(includeDate = false, fields = config.fields.map { it.copy(isEnabled = false) })
            },
        )))
        val failure = result.failedDateDetails.single()
        assertThat(failure.reason).isEqualTo(ExportFailureReason.DAILY_NOTE_SKIPPED)
        assertThat(failure.errorDetails).isEqualTo("Nothing to add to the daily note")
        assertThat(written).isEmpty()
    }

    @Test
    fun skippedNoteStaysASuccessWhenAggregateFilesAreWritten() = runTest {
        assertThat(exportDay(settings(false).withoutCreating()).isFullSuccess).isTrue()
        assertThat(written).containsExactly("aggregate", "aggregate")
    }

    @Test
    fun preview_forDriveShowsTheFailureInsteadOfANote() = runTest {
        val health = FakeHealthRepository().apply { putData(ExportFixtures.fullDay) }
        val preview = ExportOrchestrator(health, repository())
            .previewDates(listOf(ExportFixtures.fullDay.date), settings(true).copy(exportTarget = ExportTarget.GOOGLE_DRIVE))
        assertThat(preview.totalFileCount).isEqualTo(0)
        assertThat(preview.days.single().failureReason).isEqualTo(ExportFailureReason.UNKNOWN)
    }

    @Test
    fun preview_withModeOnShowsOnlyTheDailyNote() = runTest {
        val preview = repository().previewHealthData(ExportFixtures.fullDay, settings(true).copy(exportFormats = emptySet()))
        assertThat(preview.files).isEmpty()
        assertThat(preview.issues).isEmpty()
        assertThat(preview.sideEffects.map { it.relativePath }).containsExactly("Daily/2026-03-15.md")
    }

    @Test
    fun modeRequiresInjectionAndRoundTripsThroughJson() {
        assertThat(settings(true).outputPlan.dailyNotesOnly).isTrue()
        assertThat(settings(true).copy(dailyNoteInjection = DailyNoteInjectionSettings(enabled = false, dailyNotesOnly = true))
            .outputPlan.dailyNotesOnly).isFalse()
        val on = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true)
        assertThat(Json.decodeFromString<DailyNoteInjectionSettings>(Json.encodeToString(DailyNoteInjectionSettings.serializer(), on))).isEqualTo(on)
        assertThat(Json.decodeFromString<DailyNoteInjectionSettings>("{}").dailyNotesOnly).isFalse()
    }
}

/** Individual entries on for metrics the full-day fixture has. */
internal val ENTRIES = IndividualTrackingSettings(globalEnabled = true, enabledMetrics = setOf("workouts", "sleep_total"))

/** An empty export folder that records the path of every file written to it. */
internal fun recordingFolder(written: MutableList<String>): FileExportManager {
    val manager = mockk<FileExportManager>(relaxed = true)
    every { manager.readFileAtRelativePath(any(), any()) } returns null
    every { manager.fileExistsAtRelativePath(any(), any()) } returns false
    every { manager.inspectDurableFile(any(), any()) } returns FileExportManager.DurableFileInspection.Missing
    every { manager.bindDurableFile(any(), any(), any(), any(), any()) } returns FileExportManager.DurableBoundFile("note")
    every { manager.overwriteDurableBoundFile(any(), any(), any(), any()) } answers { written += secondArg<String>(); true }
    every { manager.writeFileAtRelativePath(any(), any(), any(), any()) } answers { written += secondArg<String>(); true }
    every { manager.writeFile(any(), any(), any(), any(), any(), any()) } answers { written += "aggregate"; true }
    every { manager.writeStreamedFile(any(), any(), any(), any(), any(), any()) } answers { written += "aggregate"; true }
    return manager
}
