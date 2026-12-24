package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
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

    private fun repository(): ExportRepositoryImpl {
        val manager = mockk<FileExportManager>(relaxed = true)
        every { manager.readFileAtRelativePath(any(), any()) } returns null
        every { manager.writeFileAtRelativePath(any(), any(), any(), any()) } answers {
            written += secondArg<String>(); true
        }
        every { manager.writeFile(any(), any(), any(), any(), any(), any()) } answers {
            written += "aggregate"; true
        }
        every { manager.writeStreamedFile(any(), any(), any(), any(), any(), any()) } answers {
            written += "aggregate"; true
        }
        val settingsRepository = mockk<SettingsRepository>()
        coEvery { settingsRepository.getExportFolderUri() } returns folderUri
        return ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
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
        assertThat(written).contains("Daily/2026-03-15.md")
        assertThat(written.size).isGreaterThan(1)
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
        assertThat(DailyNoteInjectionSettings(enabled = false, dailyNotesOnly = true).dailyNotesOnlyModeEnabled).isFalse()
        val on = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true)
        assertThat(Json.decodeFromString<DailyNoteInjectionSettings>(Json.encodeToString(DailyNoteInjectionSettings.serializer(), on))).isEqualTo(on)
        assertThat(Json.decodeFromString<DailyNoteInjectionSettings>("{}").dailyNotesOnly).isFalse()
    }
}
