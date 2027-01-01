package com.healthmd.export

import android.content.ContentResolver
import android.content.Context
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.repository.ExportArchive
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import java.util.zip.ZipInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** "Zip export files": the loose export's files in one zip, written to the folder only when complete. */
@RunWith(RobolectricTestRunner::class)
class ZipExportTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val folder by lazy { FakeFolder(temporary.newFolder()) }
    private val first = ExportFixtures.fullDay.date
    private val oneDayZip = "health/Health.md Export $first.zip"
    private val twoDayZip = "health/Health.md Export ${first}_to_${first.plusDays(1)}.zip"
    private val loose = ExportSettings.newInstallDefaults().copy(
        exportFormats = ExportFormat.entries.toSet(),
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
        executionSleepCaptureAuthorityIsFrozen = true,
    )
    private val zipped = loose.copy(archiveExportFiles = true)

    private fun days(count: Int): List<LocalDate> = List(count) { first.plusDays(it.toLong()) }

    private fun orchestrator(
        dates: List<LocalDate>,
        folder: FakeFolder = this.folder,
        planner: LocalDailyAggregateExportPlanner? = null,
        nativeDetail: RawSnapshotService? = null,
        cancelReads: Boolean = false,
    ): ExportOrchestrator {
        val settings = mockk<SettingsRepository>()
        coEvery { settings.getExportFolderUri() } returns TREE_URI.toString()
        val manager = FileExportManager(folder.context)
        val repository = if (planner == null) {
            ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settings)
        } else {
            ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settings,
                dailyAggregatePlanner = planner)
        }
        val day = ExportFixtures.fullDay
        val health = FakeHealthRepository().apply {
            dates.forEachIndexed { index, date ->
                putData(day.copy(date = date, workouts = day.workouts.map { it.copy(startTime = it.startTime.plusDays(index.toLong())) }))
            }
            if (cancelReads) fetchBehavior = { throw CancellationException("stop") }
        }
        return ExportOrchestrator(health, repository, nativeDetail)
    }

    private fun entries(zip: ByteArray): Map<String, ByteArray> = buildMap {
        ZipInputStream(zip.inputStream()).use { input ->
            while (true) {
                val entry = input.nextEntry ?: break
                check(put(entry.name, input.readBytes()) == null) { "duplicate ${entry.name}" }
            }
        }
    }

    private fun assertSameFiles(actual: Map<String, ByteArray>, expected: Map<String, ByteArray>) {
        assertThat(actual.keys).containsExactlyElementsIn(expected.keys)
        expected.forEach { (path, bytes) -> assertThat(actual.getValue(path).decodeToString()).isEqualTo(bytes.decodeToString()) }
    }

    @Test
    fun theZipHoldsTheLooseExportsFilesAndDailyNotesStayInTheFolder() = runTest {
        val note = "Daily/$first.md"
        val rich = loose.copy(
            organizeFormatsIntoFolders = true,
            folderStructure = "{year}/{month}",
            // A zip's files are always new, whatever the write mode does to loose ones.
            writeMode = WriteMode.APPEND,
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, folderPath = "Daily", createIfMissing = true),
            individualTracking = IndividualTrackingSettings(
                globalEnabled = true, enabledMetrics = setOf("workouts", "avg_hr", "weight", "sleep_total"),
            ),
        )
        val looseFolder = FakeFolder(temporary.newFolder())
        assertThat(orchestrator(days(2), looseFolder).exportDates(days(2), rich).isFullSuccess).isTrue()
        val (notes, files) = looseFolder.files.entries.partition { it.key.startsWith("Daily/") }
        assertThat(files.map { it.key }).contains("health/_healthmd_data_dictionary.json")
        assertThat(files.any { "entries/" in it.key }).isTrue()

        val result = orchestrator(days(2)).exportDates(days(2), rich.copy(archiveExportFiles = true))

        assertThat(result.isFullSuccess).isTrue()
        assertThat(result.archiveRelativePath).isEqualTo(twoDayZip)
        assertThat(result.folderFileCount(zipped)).isEqualTo(1)
        assertThat(folder.files.keys).containsExactlyElementsIn(notes.map { it.key } + twoDayZip)
        assertThat(folder.files.getValue(note)).isEqualTo(looseFolder.files.getValue(note))
        assertSameFiles(entries(folder.files.getValue(twoDayZip)), files.associate { it.key.removePrefix("health/") to it.value })
        assertThat(folder.workFiles()).isEmpty()
    }

    @Test
    fun enginePlannedFilesKeepTheirExactBytes() = runTest {
        val planner = LocalDailyAggregateExportPlanner { data, _ -> planned(data.date) }
        assertThat(orchestrator(days(2), planner = planner).exportDates(days(2), zipped.copy(includeDataDictionary = false))
            .isFullSuccess).isTrue()
        assertSameFiles(entries(folder.files.getValue(twoDayZip)), days(2).associate { "$it.json" to plannedBytes(it) })
    }

    @Test
    fun theNameIsOneDayOrTheRequestedRangeInTheHealthSubfolder() = runTest {
        assertThat(orchestrator(days(1)).exportDates(days(1), zipped).archiveRelativePath).isEqualTo(oneDayZip)
        // The last day has no data: the name still says what was asked for.
        val partial = orchestrator(days(1)).exportDates(days(2), zipped)
        assertThat(partial.successCount).isEqualTo(1)
        assertThat(partial.failedDateDetails.single().reason).isEqualTo(ExportFailureReason.NO_HEALTH_DATA)
        assertThat(folder.files.keys).containsExactly(oneDayZip, twoDayZip)
        assertThat(zipped.copy(subfolder = "/").exportArchiveRelativePath(days(1))).isEqualTo("Health.md Export $first.zip")
        // The zip is retried whole, or the retry would leave less in it.
        assertThat(partial.retryDetails(days(2)).map { it.date }).containsExactlyElementsIn(days(2))
        assertThat(partial.freshCaptureRetryDates).containsExactlyElementsIn(days(2))
    }

    @Test
    fun exportingTheSameRangeAgainReplacesTheZip() = runTest {
        for (canRename in listOf(true, false)) {
            folder.canRename = canRename
            orchestrator(days(2)).exportDates(days(2), zipped)
            assertThat(orchestrator(days(2)).exportDates(days(2), zipped.copy(exportFormats = setOf(ExportFormat.CSV)))
                .isFullSuccess).isTrue()
            assertThat(folder.files.keys).containsExactly(twoDayZip)
            assertThat(entries(folder.files.getValue(twoDayZip)).keys)
                .containsExactly("$first.csv", "${first.plusDays(1)}.csv", "_healthmd_data_dictionary.json")
        }
    }

    @Test
    fun aCancelledRunLeavesTheFolderAsItWas() = runTest {
        orchestrator(days(3)).exportDates(days(3), zipped)
        val before = folder.files.toMap()
        val run = launch {
            val job = coroutineContext[Job]!!
            orchestrator(days(3)).exportDates(days(3), zipped, onProgress = { current, _, _ -> if (current == 3) job.cancel() })
        }
        run.join()
        assertThat(run.isCancelled).isTrue()
        assertThat(folder.files).isEqualTo(before)
        assertThat(folder.workFiles()).isEmpty()

        val cancelled = orchestrator(days(3), cancelReads = true).exportDates(days(3), zipped)
        assertThat(cancelled.wasCancelled).isTrue()
        assertThat(cancelled.successCount).isEqualTo(0)
        assertThat(cancelled.artifactCount).isEqualTo(0)
        assertThat(cancelled.remainingDates).containsExactlyElementsIn(days(3))
        assertThat(folder.files).isEqualTo(before)
        assertThat(folder.workFiles()).isEmpty()
    }

    @Test
    fun cancellingOrFailingTheCopyKeepsTheEarlierZip() = runTest {
        val manager = FileExportManager(folder.context)
        val source = temporary.newFile("source.zip").apply { writeBytes(ByteArray(300_000) { 7 }) }
        fun publish(check: () -> Unit) = manager.publishFile(TREE_URI.toString(), oneDayZip, "application/zip", source, check)
        assertThat(publish {}).isTrue()
        val before = folder.files.toMap()
        source.writeBytes(ByteArray(300_000) { 8 })

        var checks = 0
        val cancelled = runCatching { publish { if (++checks == 3) throw CancellationException("stop") } }
        assertThat(cancelled.exceptionOrNull()).isInstanceOf(CancellationException::class.java)
        assertThat(folder.files.keys).isEqualTo(before.keys)

        folder.failWrites = true
        assertThat(publish {}).isFalse()
        assertThat(folder.files.keys).isEqualTo(before.keys)
        assertThat(folder.files.getValue(oneDayZip)).isEqualTo(before.getValue(oneDayZip))
    }

    @Test
    fun aZipThatCannotBeWrittenFailsEveryDay() = runTest {
        folder.failWrites = true
        val result = orchestrator(days(2)).exportDates(days(2), zipped)
        assertThat(result.isFailure).isTrue()
        assertThat(result.artifactCount).isEqualTo(0)
        assertThat(result.archiveRelativePath).isNull()
        assertThat(result.failedDateDetails.map { it.reason }.toSet()).containsExactly(ExportFailureReason.FILE_WRITE_ERROR)
        assertThat(folder.files).isEmpty()
        assertThat(folder.workFiles()).isEmpty()
    }

    @Test
    fun aRunWithoutDataWritesNoZip() = runTest {
        val result = orchestrator(emptyList()).exportDates(days(2), zipped)
        assertThat(result.successCount).isEqualTo(0)
        assertThat(result.failedDateDetails.map { it.reason }.toSet()).containsExactly(ExportFailureReason.NO_HEALTH_DATA)
        assertThat(folder.files).isEmpty()
    }

    @Test
    fun takenAndUnsafePathsAreRejected() = runTest {
        // Both days want the same file: the first keeps it.
        val clashing = orchestrator(days(2)).exportDates(days(2), zipped.copy(filenameFormat = "{year}"))
        assertThat(clashing.failedDateDetails.map { it.date to it.reason })
            .containsExactly(first.plusDays(1) to ExportFailureReason.FILE_WRITE_ERROR)
        assertThat(entries(folder.files.getValue(twoDayZip)).keys).contains("${first.year}.json")

        folder.files.clear()
        val unsafe = orchestrator(days(1)).exportDates(days(1), zipped.copy(folderStructure = "../{year}"))
        assertThat(unsafe.isFailure).isTrue()
        assertThat(folder.files).isEmpty()
    }

    @Test
    fun aLongRangeIsOneZip() = runTest {
        val year = days(366)
        val result = orchestrator(year).exportDates(year, zipped.copy(exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON)))
        assertThat(result.isFullSuccess).isTrue()
        assertThat(folder.files.keys).containsExactly("health/Health.md Export ${first}_to_${year.last()}.zip")
        assertThat(entries(folder.files.values.single())).hasSize(366 * 2 + 1)
    }

    @Test
    fun nativeDetailFilesGoIntoTheZip() = runTest {
        val service = object : RawSnapshotService by mockk() {
            override suspend fun exportRangeToArchive(
                startDate: LocalDate, endDate: LocalDate, settings: ExportSettings, archive: ExportArchive,
            ): ExportResult {
                val source = temporary.newFile().apply { writeText("raw $startDate") }
                assertThat(archive.addFile("health/raw/$startDate.json", source)).isTrue()
                return ExportResult(1, 1, exportMode = ExportMode.RAW_SNAPSHOT)
            }
        }
        val detailed = zipped.copy(metricSelection = zipped.metricSelection.copy(nativeDetailMetricIds = setOf("steps")))
        assertThat(detailed.outputPlan.nativeDetailMetricIds).isNotEmpty()
        val result = orchestrator(days(2), nativeDetail = service).exportDates(days(2), detailed)
        assertThat(result.isFullSuccess).isTrue()
        assertThat(result.artifactCount).isEqualTo(1)
        assertThat(folder.files.keys).containsExactly(twoDayZip)
        assertThat(entries(folder.files.getValue(twoDayZip)).getValue("raw/$first.json").decodeToString()).isEqualTo("raw $first")
    }

    @Test
    fun theOptionOnlyAppliesToFolderFiles() {
        assertThat(ExportSettings().archiveExportFiles).isFalse()
        assertThat(ExportSettings.newInstallDefaults().archiveExportFiles).isFalse()
        assertThat(zipped.outputPlan.archive).isTrue()
        assertThat(zipped.copy(exportFormats = emptySet()).outputPlan.archive).isFalse()
        assertThat(zipped.copy(exportMode = ExportMode.RAW_SNAPSHOT).outputPlan.archive).isFalse()
        assertThat(zipped.copy(dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true))
            .outputPlan.archive).isFalse()
    }

    @Test
    fun thePreviewShowsTheZipAndWhatGoesInIt() = runTest {
        // A loose file from an earlier export must not be merged into the preview.
        orchestrator(days(1)).exportDates(days(1), loose)
        val settings = zipped.copy(exportFormats = setOf(ExportFormat.MARKDOWN), writeMode = WriteMode.APPEND)
        val preview = orchestrator(days(2)).previewDates(days(2), settings)
        assertThat(preview.archiveRelativePath).isEqualTo(twoDayZip)
        assertThat(preview.days.flatMap { it.files }.map { it.relativePath })
            .containsExactly("$twoDayZip/${first.plusDays(1)}.md", "$twoDayZip/$first.md")
        val zip = orchestrator(days(2)).exportDates(days(2), settings).archiveRelativePath!!
        assertThat(preview.days.last().files.single().content)
            .isEqualTo(entries(folder.files.getValue(zip)).getValue("$first.md").decodeToString())

        val drive = orchestrator(days(1)).previewDates(days(1), settings.copy(exportTarget = ExportTarget.GOOGLE_DRIVE))
        assertThat(drive.archiveRelativePath).isNull()
        assertThat(drive.days.single().files.single().relativePath).isEqualTo("health/$first.md")
    }

    private fun plannedBytes(date: LocalDate) = "{\"date\":\"$date\",\"text\":\"é\"}".encodeToByteArray()

    private fun planned(date: LocalDate): LocalDailyAggregatePlanningResult.Planned {
        val content = plannedBytes(date)
        val path = "health/$date.json"
        val profile = AndroidExportProfile.android_frozen_v4
        val mode = ExportArtifactWriteMode.overwrite
        return LocalDailyAggregatePlanningResult.Planned(
            mode = ExportEngineMode.rust,
            plan = ExportArtifactPlan(
                schema = ExportArtifactPlan.SCHEMA,
                artifactPlanVersion = ExportArtifactPlan.VERSION,
                requestId = "request-1",
                sessionId = "session-1",
                profile = profile,
                items = listOf(ExportArtifactPlanItem(
                    artifactId = artifactIdHex("request-1", "session-1", profile, path, "application/json", mode, sha256Hex(content)),
                    relativePath = path, mediaType = "application/json", writeMode = mode, content = content,
                )),
            ),
            formats = listOf(ExportFormat.JSON),
        )
    }

    /** A document tree in memory. Like the system's, it never gives two files one name. */
    internal class FakeFolder(private val cache: File) {
        val files = linkedMapOf<String, ByteArray>()
        private val folders = mutableSetOf<String>()
        var canRename = true
        var failWrites = false
        private val resolver = mockk<ContentResolver>()
        val context = mockk<Context>().also {
            every { it.contentResolver } returns resolver
            every { it.cacheDir } returns cache
        }

        fun workFiles(): List<File> = cache.walk().filter { it.isFile }.toList()

        private fun path(uri: Uri) = DocumentsContract.getDocumentId(uri).removePrefix(ROOT).removePrefix("/")
        private fun uri(path: String) = DocumentsContract.buildDocumentUriUsingTree(TREE_URI, "$ROOT/$path")
        private fun result(uri: Uri) = Bundle().apply { putParcelable("uri", uri) }

        init {
            every { resolver.query(any(), any(), any<String>(), any(), any<String>()) } answers {
                val parent = path(firstArg())
                val columns = secondArg<Array<String>>()
                MatrixCursor(columns).apply {
                    for (path in folders + files.keys) {
                        if (path.substringBeforeLast('/', "") != parent) continue
                        addRow(columns.map {
                            when (it) {
                                Document.COLUMN_DOCUMENT_ID -> "$ROOT/$path"
                                Document.COLUMN_DISPLAY_NAME -> path.substringAfterLast('/')
                                Document.COLUMN_MIME_TYPE -> if (path in folders) Document.MIME_TYPE_DIR else "application/octet-stream"
                                else -> null
                            }
                        })
                    }
                }
            }
            every { resolver.call(any<String>(), any(), any(), any()) } answers {
                val extras = arg<Bundle>(3)
                @Suppress("DEPRECATION") val target = extras.getParcelable<Uri>("uri")!!
                val name = extras.getString(Document.COLUMN_DISPLAY_NAME)
                when (secondArg<String>()) {
                    "android:createDocument" -> {
                        val path = listOf(path(target), name).filter { !it.isNullOrEmpty() }.joinToString("/")
                        if (extras.getString(Document.COLUMN_MIME_TYPE) == Document.MIME_TYPE_DIR) folders += path
                        else check(files.put(path, ByteArray(0)) == null) { "exists: $path" }
                        result(uri(path))
                    }
                    "android:renameDocument" -> {
                        if (!canRename) throw UnsupportedOperationException()
                        val old = path(target)
                        val new = old.substringBeforeLast('/', "").let { if (it.isEmpty()) name!! else "$it/$name" }
                        check(new !in files) { "exists: $new" }
                        files[new] = files.remove(old)!!
                        result(uri(new))
                    }
                    "android:deleteDocument" -> Bundle().also { checkNotNull(files.remove(path(target))) }
                    else -> error(secondArg<String>())
                }
            }
            every { resolver.openInputStream(any()) } answers { files.getValue(path(firstArg())).inputStream() }
            every { resolver.openOutputStream(any<Uri>(), "wt") } answers {
                val path = path(firstArg())
                files[path] = ByteArray(0)
                object : ByteArrayOutputStream() {
                    override fun write(bytes: ByteArray, offset: Int, length: Int) {
                        if (failWrites) throw IOException("no space")
                        super.write(bytes, offset, length)
                    }
                    override fun close() { files[path] = toByteArray() }
                }
            }
        }
    }

    internal companion object {
        const val ROOT = "root"
        val TREE_URI: Uri = DocumentsContract.buildTreeDocumentUri("com.healthmd.test", ROOT)
    }
}
