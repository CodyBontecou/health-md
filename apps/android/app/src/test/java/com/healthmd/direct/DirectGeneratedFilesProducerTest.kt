package com.healthmd.direct

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.SleepAttributionCaptureFixture
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.export.ENTRIES
import com.healthmd.export.ExportFixtures
import io.mockk.coEvery
import io.mockk.mockk
import java.io.File
import java.nio.file.Files
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test

class DirectGeneratedFilesProducerTest {
    @Test
    fun producesDestinationIndependentFilesWithoutSafConfiguration() = runTest {
        val repository = mockk<HealthRepository>()
        val date = LocalDate.of(2026, 7, 23)
        val healthData = HealthData(date = date, activity = ActivityData(steps = 12_345))
        coEvery { repository.resolveCaptureContext(any(), any()) } returns
            AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(healthData)
        val producer = DirectGeneratedFilesProducer(
            healthRepository = repository,
            markdownExporter = MarkdownExporter(),
            jsonExporter = JsonExporter(),
            csvExporter = CsvExporter(),
            obsidianBasesExporter = ObsidianBasesExporter(),
        )
        val settings = ExportSettings.newInstallDefaults().copy(
            exportFormat = ExportFormat.MARKDOWN,
            exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON),
        )
        val root = Files.createTempDirectory("direct-generated-test").toFile()
        try {
            val files = producer.produce(root, listOf(date), settings, captureContext())
            assertThat(files.map(ProducedGeneratedFile::format))
                .containsExactly(ArtifactFormat.MARKDOWN, ArtifactFormat.JSON)
            assertThat(files.all { it.file.isFile && it.file.length() > 0 }).isTrue()
            assertThat(files.all { it.relativePath.contains("2026") }).isTrue()
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun dailyNotesOnlyProducesOnlyTheDailyNoteAndRestoresFormatsWhenOff() = runTest {
        val repository = mockk<HealthRepository>()
        val data = ExportFixtures.fullDay
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
        val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter())
        val on = ExportSettings.newInstallDefaults().copy(
            exportFormat = ExportFormat.MARKDOWN,
            exportFormats = ExportFormat.entries.toSet(),
            individualTracking = ENTRIES,
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true),
        )
        val root = Files.createTempDirectory("direct-notes-only-test").toFile()
        try {
            for (settings in listOf(on, on.copy(exportFormats = emptySet()))) {
                val files = producer.produce(root, listOf(data.date), settings, captureContext())
                assertThat(files.map(ProducedGeneratedFile::relativePath)).containsExactly("Daily/${data.date}.md")
            }
            val off = producer.produce(root, listOf(data.date),
                on.copy(dailyNoteInjection = on.dailyNoteInjection.copy(dailyNotesOnly = false)), captureContext())
            assertThat(off.map(ProducedGeneratedFile::relativePath)).contains("Daily/${data.date}.md")
            assertThat(off.map(ProducedGeneratedFile::format).toSet())
                .containsAtLeast(ArtifactFormat.MARKDOWN, ArtifactFormat.JSON, ArtifactFormat.CSV)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun rangeSummarySettingsLeaveDirectFilesUnchanged() = runTest {
        val repository = mockk<HealthRepository>()
        val data = ExportFixtures.fullDay
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
        val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter())
        val off = ExportSettings.newInstallDefaults().copy(
            exportFormat = ExportFormat.MARKDOWN,
            exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON),
            individualTracking = ENTRIES,
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true),
        )
        val root = Files.createTempDirectory("direct-range-summary-test").toFile()
        try {
            suspend fun produced(settings: ExportSettings) =
                producer.produce(root, listOf(data.date), settings, captureContext())
                    .associate { it.relativePath to it.file.readText() }

            val expected = produced(off)
            val dailyOnly = produced(off.copy(
                individualTracking = ENTRIES.copy(globalEnabled = false),
                dailyNoteInjection = DailyNoteInjectionSettings(),
            ))
            val note = "Daily/${data.date}.md"
            assertThat(dailyOnly).hasSize(2)
            assertThat(expected.keys).containsAtLeastElementsIn(dailyOnly.keys + note)
            // More than the daily files and the note: individual entries are in there too.
            assertThat(expected.size).isGreaterThan(dailyOnly.size + 1)

            assertThat(produced(off.copy(generateRangeSummary = true))).isEqualTo(expected)
            assertThat(produced(off.copy(generateRangeSummary = true, summaryOnlyExport = true))).isEqualTo(expected)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun rejectsConflictingFrozenCaptureBeforeCreatingGeneratedFiles() = runTest {
        val fixture = fixtureProducer("# synthetic\n".encodeToByteArray())
        try {
            val conflicting = fixture.settings.copy(
                executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("Europe/Berlin"),
                    SleepDayAttribution.NIGHT_BEGINS), executionSleepCaptureAuthorityIsFrozen = true)
            val failure = runCatching {
                fixture.producer.produce(fixture.root, listOf(fixture.date), conflicting, captureContext())
            }.exceptionOrNull()
            assertThat(failure).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(File(fixture.root, "generated").exists()).isFalse()
        } finally {
            fixture.root.deleteRecursively()
        }
    }

    @Test
    fun preservesExactAuthoritativePlanBytesDuringDirectStaging() = runTest {
        val bytes = "# Café 🫀\n".encodeToByteArray()
        val fixture = fixtureProducer(bytes)
        try {
            val files = fixture.producer.produce(fixture.root, listOf(fixture.date), fixture.settings, captureContext())

            assertThat(files).hasSize(1)
            assertThat(files.single().file.readBytes()).isEqualTo(bytes)
        } finally {
            fixture.root.deleteRecursively()
        }
    }

    @Test
    fun rejectsNonUtf8AuthoritativePlanBeforeDirectStaging() = runTest {
        val fixture = fixtureProducer(byteArrayOf(0xff.toByte()))
        try {
            var failure: Throwable? = null
            try {
                fixture.producer.produce(fixture.root, listOf(fixture.date), fixture.settings, captureContext())
            } catch (error: Throwable) {
                failure = error
            }
            assertThat(failure).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(File(fixture.root, "generated").walkTopDown().filter(File::isFile).toList())
                .isEmpty()
        } finally {
            fixture.root.deleteRecursively()
        }
    }

    @Test
    fun shippedSleepFilesKeepNightDayOnceAndRejectUnpinnedMorningWithoutSingleDateFallback() = runTest {
        val fixture = SleepAttributionCaptureFixture()
        fixture.storedAttribution = SleepDayAttribution.NIGHT_BEGINS
        val producer = DirectGeneratedFilesProducer(
            healthRepository = fixture.repository,
            markdownExporter = MarkdownExporter(),
            jsonExporter = JsonExporter(),
            csvExporter = CsvExporter(),
            obsidianBasesExporter = ObsidianBasesExporter(),
        )
        val settings = ExportSettings.newInstallDefaults().copy(
            exportFormat = ExportFormat.JSON,
            exportFormats = setOf(ExportFormat.JSON),
            dataTypes = fixture.selection,
        )
        val root = Files.createTempDirectory("direct-generated-sleep-test").toFile()
        try {
            val unavailable = runCatching {
                producer.produce(root, listOf(fixture.startDay, fixture.wakeDay), settings,
                    AndroidCaptureContext(fixture.zone, SleepDayAttribution.MORNING_ENDS))
            }
            assertThat(unavailable.exceptionOrNull()).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(root.listFiles().orEmpty()).isEmpty()
            assertThat(fixture.observedContexts).isEmpty()
            val files = producer.produce(
                root,
                listOf(fixture.startDay, fixture.wakeDay),
                settings,
                AndroidCaptureContext(fixture.zone, SleepDayAttribution.NIGHT_BEGINS),
            )

            assertThat(files).hasSize(1)
            assertThat(files.single().format).isEqualTo(ArtifactFormat.JSON)
            val record = Json.parseToJsonElement(files.single().file.readText()).jsonObject
            assertThat(record.getValue("date").jsonPrimitive.content).isEqualTo(fixture.startDay.toString())
            val sleep = record.getValue("sleep").jsonObject
            assertThat(sleep.getValue("awakeTime").jsonPrimitive.content.toDouble()).isEqualTo(30 * 60.0)
            assertThat(sleep.getValue("totalDuration").jsonPrimitive.content.toDouble()).isEqualTo(495 * 60.0)
            assertThat(fixture.singleDayReads).isEmpty()
            assertThat(fixture.observedContexts).containsExactly(fixture.zone to SleepDayAttribution.NIGHT_BEGINS)
        } finally {
            root.deleteRecursively()
        }
    }

    private fun captureContext() = AndroidCaptureContext(
        ZoneId.of("UTC"),
        SleepDayAttribution.NIGHT_BEGINS,
    )

    private fun fixtureProducer(bytes: ByteArray): Fixture {
        val repository = mockk<HealthRepository>()
        val date = LocalDate.of(2026, 7, 23)
        val healthData = HealthData(date = date, activity = ActivityData(steps = 12_345))
        coEvery { repository.resolveCaptureContext(any(), any()) } returns
            AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(healthData)
        val relativePath = "Health/2026-07-23.md"
        val mediaType = "text/markdown; charset=utf-8"
        val item = ExportArtifactPlanItem(
            artifactId = artifactIdHex(
                requestId = "request",
                sessionId = "session",
                profile = AndroidExportProfile.android_frozen_v4,
                relativePath = relativePath,
                mediaType = mediaType,
                writeMode = ExportArtifactWriteMode.overwrite,
                contentSha256 = sha256Hex(bytes),
            ),
            relativePath = relativePath,
            mediaType = mediaType,
            writeMode = ExportArtifactWriteMode.overwrite,
            content = bytes,
        )
        val planner = LocalDailyAggregateExportPlanner { _, captured ->
            assertThat(captured.executionSleepCaptureContext).isEqualTo(captureContext())
            assertThat(captured.executionSleepCaptureAuthorityIsFrozen).isTrue()
            LocalDailyAggregatePlanningResult.Planned(
                mode = ExportEngineMode.rust,
                plan = ExportArtifactPlan(
                    schema = ExportArtifactPlan.SCHEMA,
                    artifactPlanVersion = ExportArtifactPlan.VERSION,
                    requestId = "request",
                    sessionId = "session",
                    profile = AndroidExportProfile.android_frozen_v4,
                    items = listOf(item),
                ),
                formats = listOf(ExportFormat.MARKDOWN),
            )
        }
        return Fixture(
            producer = DirectGeneratedFilesProducer(
                healthRepository = repository,
                markdownExporter = MarkdownExporter(),
                jsonExporter = JsonExporter(),
                csvExporter = CsvExporter(),
                obsidianBasesExporter = ObsidianBasesExporter(),
                dailyAggregatePlanner = planner,
            ),
            root = Files.createTempDirectory("direct-generated-plan-test").toFile(),
            date = date,
            settings = ExportSettings.newInstallDefaults().copy(
                exportFormat = ExportFormat.MARKDOWN,
                exportFormats = setOf(ExportFormat.MARKDOWN),
            ),
        )
    }

    private data class Fixture(
        val producer: DirectGeneratedFilesProducer,
        val root: File,
        val date: LocalDate,
        val settings: ExportSettings,
    )
}
