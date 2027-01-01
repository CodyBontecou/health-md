package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.scheduler.ScheduledExportPendingRequests
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.RangeSummaryFile
import com.healthmd.domain.exportengine.RangeSummaryPlanner
import com.healthmd.domain.exportengine.RangeSummaryRequest
import com.healthmd.domain.model.ActivityData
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
import com.healthmd.domain.model.unsupportedOutputResult
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** One summary per run for the requested range, beside the daily files or instead of them. */
@RunWith(RobolectricTestRunner::class)
class RangeSummaryExportTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val first = LocalDate.of(2026, 7, 6)
    private val dates = List(4) { first.plusDays(it.toLong()) }
    private val both = ExportSettings.newInstallDefaults().copy(
        exportFormats = setOf(ExportFormat.JSON),
        subfolder = "health",
        generateRangeSummary = true,
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
        executionSleepCaptureAuthorityIsFrozen = true,
    )
    private val only = both.copy(
        summaryOnlyExport = true,
        includeDataDictionary = true,
        dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, folderPath = "Daily", createIfMissing = true),
        individualTracking = IndividualTrackingSettings(globalEnabled = true, enabledMetrics = setOf("steps")),
    )
    private val summaryPath = "health/Rollups/Range/2026-07-06_to_2026-07-09.json"

    private val requests = mutableListOf<RangeSummaryRequest>()
    private val planner = RangeSummaryPlanner { request ->
        requests += request
        request.settings.outputPlan.aggregateFormats.map {
            RangeSummaryFile(it, request.settings.rangeSummaryRelativePath(request.startDate, request.endDate, it), "{}".toByteArray())
        }
    }
    private val files = FakeExportRepository()

    /** Steps for every day but the second, which Health Connect reads as empty. */
    private val health = FakeHealthRepository().apply {
        dates.filter { it != dates[1] }.forEach { putData(HealthData(it, activity = ActivityData(steps = 100))) }
    }

    private fun orchestrator(planner: RangeSummaryPlanner = this.planner) =
        ExportOrchestrator(health, files, rangeSummaryPlanner = planner)

    @Test
    fun offByDefaultAndOnlyEffectiveWhereFilesAreWritten() = runTest {
        for (settings in listOf(ExportSettings(), ExportSettings.newInstallDefaults())) {
            assertThat(settings.generateRangeSummary).isFalse()
            assertThat(settings.summaryOnlyExport).isFalse()
        }
        // "Range summary only" needs the summary itself, as on Apple.
        assertThat(only.copy(generateRangeSummary = false).outputPlan.summaryOnly).isFalse()
        assertThat(only.copy(exportFormats = emptySet()).outputPlan.rangeSummary).isFalse()
        assertThat(only.copy(dailyNoteInjection = only.dailyNoteInjection.copy(dailyNotesOnly = true)).outputPlan.rangeSummary).isFalse()

        orchestrator().exportDates(dates, both.copy(generateRangeSummary = false))
        assertThat(requests).isEmpty()
        assertThat(files.rangeSummaries).isEmpty()
    }

    @Test
    fun theSummaryCoversTheRequestedRangeAndCountsEveryDayThatWasRead() = runTest {
        val result = orchestrator().exportDates(dates, both)

        val request = requests.single()
        assertThat(request.startDate to request.endDate).isEqualTo(dates.first() to dates.last())
        // The empty day was read, so it counts towards coverage; it just has no values.
        assertThat(request.days.map { it.date }).containsExactlyElementsIn(dates).inOrder()
        assertThat(files.exportedDates).containsExactly(dates[0], dates[2], dates[3])
        assertThat(files.rangeSummaries.map { it.relativePath }).containsExactly(summaryPath)
        assertThat(result.successCount).isEqualTo(3)
        assertThat(result.folderFileCount(both)).isEqualTo(4)
    }

    @Test
    fun aDayThatCouldNotBeReadIsNotCountedAndARetryCoversTheWholeRange() = runTest {
        // Days are read 30 at a time, so only the last one is lost here.
        val month = List(31) { first.plusDays(it.toLong()) }
        health.fetchBehavior = { date ->
            if (date == month.last()) throw IOException("offline") else HealthData(date, activity = ActivityData(steps = 100))
        }

        val result = orchestrator().exportDates(month, both)

        assertThat(requests.single().endDate).isEqualTo(month.last())
        assertThat(requests.single().days).hasSize(30)
        assertThat(result.successCount).isEqualTo(30)
        assertThat(result.freshCaptureRetryDates).containsExactlyElementsIn(month)
        assertThat(result.retryDetails(month).map { it.date }).containsExactlyElementsIn(month).inOrder()
    }

    @Test
    fun oneDayIsARangeToo() = runTest {
        val result = orchestrator().exportDates(listOf(first), only)

        assertThat(files.rangeSummaries.map { it.relativePath })
            .containsExactly("health/Rollups/Range/2026-07-06_to_2026-07-06.json")
        assertThat(result.isFullSuccess).isTrue()
        assertThat(result.folderFileCount(only)).isEqualTo(1)
    }

    @Test
    fun summaryOnlyLeavesEveryOtherFileAlone() = runTest {
        val folder = ZipExportTest.FakeFolder(temporary.newFolder())
        val before = mapOf("health/$first.json" to "mine", "Daily/$first.md" to "# Note")
        before.forEach { (path, text) -> folder.files[path] = text.toByteArray() }
        val settings = mockk<SettingsRepository>()
        coEvery { settings.getExportFolderUri() } returns ZipExportTest.TREE_URI.toString()
        val repository = ExportRepositoryImpl(
            FileExportManager(folder.context), MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settings,
        )

        val result = ExportOrchestrator(health, repository, rangeSummaryPlanner = planner).exportDates(dates, only)

        assertThat(folder.files.mapValues { it.value.decodeToString() }).isEqualTo(before + (summaryPath to "{}"))
        assertThat(result.folderFileCount(only)).isEqualTo(1)
        assertThat(result.artifactCount).isEqualTo(1)
    }

    @Test
    fun aZipHoldsTheSummary() = runTest {
        val result = orchestrator().exportDates(dates, only.copy(archiveExportFiles = true))

        assertThat(files.rangeSummaries.map { it.relativePath }).containsExactly(summaryPath)
        assertThat(files.publishedArchives).containsExactly(dates)
        assertThat(result.folderFileCount(only)).isEqualTo(1)
    }

    @Test
    fun aSummaryThatCannotBeWrittenIsReported() = runTest {
        files.rangeSummaryResult = false
        val beside = orchestrator().exportDates(dates, both)
        assertThat(beside.successCount).isEqualTo(2)
        assertThat(beside.failedDateDetails.last().reason).isEqualTo(ExportFailureReason.FILE_WRITE_ERROR)

        val alone = orchestrator(RangeSummaryPlanner { error("core") }).exportDates(dates, only)
        assertThat(alone.isFailure).isTrue()
        assertThat(alone.folderFileCount(only)).isEqualTo(0)

        // Nothing selected belongs in a summary: the run must not claim it wrote one.
        val nothing = orchestrator(RangeSummaryPlanner { emptyList() }).exportDates(dates, only)
        assertThat(nothing.primaryFailureReason).isEqualTo(ExportFailureReason.NO_HEALTH_DATA)
        assertThat(nothing.successCount).isEqualTo(0)
    }

    @Test
    fun fileCountsCoverEveryFormatOfTheDaysAndTheSummary() = runTest {
        val twoFormats = both.copy(exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON))
        suspend fun counts(planner: RangeSummaryPlanner = this@RangeSummaryExportTest.planner) =
            orchestrator(planner).exportDatesDurably(dates, twoFormats, "operation", "{}")
                .let { it.artifactCount to it.folderFileCount(twoFormats) }

        // Three days with data in two formats, and two summaries.
        assertThat(counts()).isEqualTo(8 to 8)

        // A failed summary marks a day as failed for the retry, but that day's files are there.
        files.rangeSummaryResult = false
        assertThat(counts()).isEqualTo(6 to 6)
        assertThat(counts(RangeSummaryPlanner { error("core") })).isEqualTo(6 to 6)

        // Cancelled while the summary is made, after the days.
        assertThat(counts(RangeSummaryPlanner { throw CancellationException("stop") })).isEqualTo(6 to 6)
    }

    @Test
    fun aCancelledRunWritesNoSummaryAndKeepsTheWholeRangePending() = runTest {
        health.fetchBehavior = { throw CancellationException("stop") }

        val result = orchestrator().exportDates(dates, only)

        assertThat(result.wasCancelled).isTrue()
        assertThat(files.rangeSummaries).isEmpty()
        assertThat(result.remainingDates).containsExactlyElementsIn(dates)
    }

    /** The days a schedule keeps pending after [result], as both schedulers store them. */
    private fun pendingAfter(result: ExportResult, attempted: List<LocalDate>): List<LocalDate> {
        val stored = if (result.wasCancelled) {
            ScheduledExportPendingRequests.applyCancellationResult(append, attempted, result.remainingDates + result.freshCaptureRetryDates)
        } else {
            ScheduledExportPendingRequests.applyAttemptResult(append, attempted, result.retryDetails(attempted))
        }
        return ScheduledExportPendingRequests.pendingDates(stored)
    }

    private val append = both.copy(exportFormats = setOf(ExportFormat.CSV), writeMode = WriteMode.APPEND,
        includeDataDictionary = false)

    private fun realFolder(): Pair<ZipExportTest.FakeFolder, ExportRepositoryImpl> {
        val folder = ZipExportTest.FakeFolder(temporary.newFolder())
        val settings = mockk<SettingsRepository>()
        coEvery { settings.getExportFolderUri() } returns ZipExportTest.TREE_URI.toString()
        return folder to ExportRepositoryImpl(
            FileExportManager(folder.context), MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settings,
        )
    }

    private fun ZipExportTest.FakeFolder.daily() = files.filterKeys { "Rollups" !in it }.mapValues { it.value.decodeToString() }

    @Test
    fun anAppendRetryWritesOnlyTheMissingDayAndKeepsTheSummary() = runTest {
        val (folder, repository) = realFolder()
        // Each summary says which days it covers.
        val planner = RangeSummaryPlanner { request ->
            listOf(RangeSummaryFile(ExportFormat.CSV, request.settings.rangeSummaryRelativePath(request.startDate, request.endDate, ExportFormat.CSV),
                request.days.joinToString { it.date.toString() }.toByteArray()))
        }
        val orchestrator = ExportOrchestrator(health, repository, rangeSummaryPlanner = planner)

        val result = orchestrator.exportDates(dates, append)
        val daily = folder.daily()
        val summary = folder.files.getValue("health/Rollups/Range/2026-07-06_to_2026-07-09.csv").decodeToString()
        assertThat(daily).hasSize(3)

        // Scheduled retries while the day is still empty, and once it has data.
        assertThat(pendingAfter(result, dates)).containsExactly(dates[1])
        val stillEmpty = orchestrator.exportDates(listOf(dates[1]), append)
        assertThat(pendingAfter(stillEmpty, listOf(dates[1]))).containsExactly(dates[1])
        health.putData(HealthData(dates[1], activity = ActivityData(steps = 100)))
        val done = orchestrator.exportDates(listOf(dates[1]), append)

        assertThat(done.isFullSuccess).isTrue()
        assertThat(folder.daily()).hasSize(4)
        assertThat(folder.daily()).containsAtLeastEntriesIn(daily)
        assertThat(folder.files.getValue("health/Rollups/Range/2026-07-06_to_2026-07-09.csv").decodeToString()).isEqualTo(summary)
    }

    @Test
    fun anAppendRetryOfTheFirstAndLastDayDoesNotReplaceTheSummary() = runTest {
        orchestrator().exportDates(listOf(dates.first(), dates.last()), append)

        assertThat(requests.single().startDate to requests.single().endDate).isEqualTo(dates.last() to dates.last())
        assertThat(requests.single().days.map { it.date }).containsExactly(dates.last())
        // Other write modes still cover everything they were asked for.
        orchestrator().exportDates(listOf(dates.first(), dates.last()), both)
        assertThat(requests.last().startDate).isEqualTo(dates.first())
    }

    @Test
    fun aFailedSummaryNeverAppendsADayAgain() = runTest {
        files.rangeSummaryResult = false
        val result = orchestrator().exportDates(dates, append)

        assertThat(result.isFullSuccess).isFalse()
        assertThat(result.failedDateDetails.last().dayWritten).isTrue()
        assertThat(result.freshCaptureRetryDates).containsExactly(dates[1])
        assertThat(pendingAfter(result, dates)).containsExactly(dates[1])

        val oneDay = orchestrator().exportDates(listOf(first), append)
        assertThat(oneDay.isFullSuccess).isFalse()
        assertThat(pendingAfter(oneDay, listOf(first))).isEmpty()
    }

    @Test
    fun aCancelledAppendRunLeavesOnlyUnwrittenDaysPending() = runTest {
        // Cancelled while the first day is being written: that day is finished and counted.
        var result: ExportResult? = null
        files.exportBehavior = { _, _ ->
            exporting!!.cancel()
            yield()
            true
        }
        exporting = launch { result = orchestrator().exportDates(dates, append) }
        exporting!!.join()
        assertThat(files.exportedDates).containsExactly(first)
        assertThat(result!!.successCount).isEqualTo(1)
        assertThat(pendingAfter(result!!, dates)).containsExactlyElementsIn(dates.drop(1))
        assertThat(result!!.forCancelledHistory(result!!.remainingDates).failedDateDetails.map { it.date })
            .containsExactlyElementsIn(dates.drop(1))

        // Cancelled after the days, while the summary is made.
        files.exportBehavior = { _, _ -> true }
        val late = orchestrator(RangeSummaryPlanner { throw CancellationException("stop") }).exportDates(dates, append)
        assertThat(late.wasCancelled).isTrue()
        assertThat(pendingAfter(late, dates)).containsExactly(dates[1])
    }

    private var exporting: Job? = null

    @Test
    fun aScheduledRunWritesTheSummaryWithoutAJournal() = runTest {
        val result = orchestrator().exportDatesDurably(listOf(first), only, "operation", "{}")

        assertThat(result.isFullSuccess).isTrue()
        assertThat(files.rangeSummaries).hasSize(1)
    }

    @Test
    fun thePreviewShowsOneSummary() = runTest {
        val preview = orchestrator().previewDates(dates, only)

        assertThat(preview.isRangeArtifact).isTrue()
        assertThat(preview.totalFileCount).isEqualTo(1)
        assertThat(preview.days.single().requestedDates).containsExactlyElementsIn(dates).inOrder()
        assertThat(preview.days.single().files.single().relativePath).isEqualTo(summaryPath)
        assertThat(files.exportedDates).isEmpty()

        val beside = orchestrator().previewDates(dates, both)
        assertThat(beside.isRangeArtifact).isFalse()
        assertThat(beside.days.last().isRangeSummary).isTrue()
    }

    @Test
    fun onlyAnExportFolderTakesASummaryOnlyRun() {
        for (target in ExportTarget.entries) {
            val refused = only.unsupportedOutputResult(target, dates)
            if (target == ExportTarget.DEVICE_FOLDER) assertThat(refused).isNull()
            else assertThat(refused!!.failedDateDetails.first().errorDetails).contains("Range summary only")
            // Beside daily files, other destinations simply get the daily files.
            assertThat(both.unsupportedOutputResult(target, dates)).isNull()
        }
    }

    @Test
    fun pathsFollowApple() {
        val last = dates.last()
        val bases = ExportFormat.OBSIDIAN_BASES
        assertThat(both.rangeSummaryRelativePath(first, last, bases))
            .isEqualTo("health/Rollups/Range/2026-07-06_to_2026-07-09-bases.md")
        assertThat(both.copy(organizeFormatsIntoFolders = true, subfolder = "").rangeSummaryRelativePath(first, last, bases))
            .isEqualTo("Rollups/Bases/Range/2026-07-06_to_2026-07-09.md")
    }
}
