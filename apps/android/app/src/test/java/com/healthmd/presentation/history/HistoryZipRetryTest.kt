package com.healthmd.presentation.history

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.RangeSummaryFile
import com.healthmd.domain.exportengine.RangeSummaryRequest
import com.healthmd.domain.exportengine.RustRangeSummaryPlanner
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.WriteMode
import com.healthmd.export.FakeExportHistoryRepository
import com.healthmd.export.FakeExportRepository
import com.healthmd.export.FakeHealthRepository
import com.healthmd.export.FakeSettingsRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkConstructor
import io.mockk.unmockkConstructor
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class HistoryZipRetryTest {
    @After
    fun tearDown() {
        unmockkConstructor(RustRangeSummaryPlanner::class)
        Dispatchers.resetMain()
    }

    private val dates = List(3) { LocalDate.parse("2026-03-15").plusDays(it.toLong()) }
    private val folder = FakeExportRepository()
    private val history = FakeExportHistoryRepository()

    private suspend fun retry(settings: ExportSettings, vararg failed: FailedDateDetail) {
        val viewModel = HistoryViewModel(
            history,
            FakeHealthRepository().apply { dates.forEach { putData(HealthData(it, activity = ActivityData(steps = 10))) } },
            folder,
            FakeSettingsRepository(settings, initialPurchased = true),
            mockk<FileExportManager> { every { getFolderDisplayName(any()) } returns "Vault" },
            googleDriveDestinationRunner = mockk(), googleDriveSelectionStore = mockk(),
            googleDriveExportOrchestrator = mockk(), agentDataGatewayExportRunner = mockk(),
        )
        viewModel.retry(ExportHistoryEntry(
            timestamp = 1, source = ExportSource.MANUAL, dateRangeStart = dates.first(), dateRangeEnd = dates.last(),
            successCount = 2, totalCount = 3, target = ExportTarget.DEVICE_FOLDER,
            failedDateDetails = failed.toList(),
        ))
        viewModel.uiState.first { !it.isRetrying && it.retryMessage != null }
    }

    /** Appending days a second time would repeat their content, so only the missing output is written. */
    @Test
    fun retryingAnAppendRunWithARangeSummaryNeverWritesADayTwice() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        // The real one needs the native library.
        mockkConstructor(RustRangeSummaryPlanner::class)
        coEvery { anyConstructed<RustRangeSummaryPlanner>().plan(any()) } answers {
            val days = firstArg<RangeSummaryRequest>().days
            listOf(RangeSummaryFile(ExportFormat.MARKDOWN, "summary.md", days.joinToString { it.date.toString() }.toByteArray()))
        }
        val append = ExportSettings(generateRangeSummary = true, writeMode = WriteMode.APPEND)
        val summaryMissing = FailedDateDetail(dates[2], ExportFailureReason.FILE_WRITE_ERROR, dayWritten = true)

        retry(append, FailedDateDetail(dates[1], ExportFailureReason.NO_HEALTH_DATA), summaryMissing)
        assertThat(folder.exportedDates).containsExactly(dates[1])

        retry(append, summaryMissing)
        assertThat(folder.exportedDates).containsExactly(dates[1])
        assertThat(folder.rangeSummaries.last().content.decodeToString()).isEqualTo(dates.joinToString())

        // Overwriting is safe, and the summary needs every day.
        folder.exportedDates.clear()
        retry(append.copy(writeMode = WriteMode.OVERWRITE), FailedDateDetail(dates[1], ExportFailureReason.NO_HEALTH_DATA))
        assertThat(folder.exportedDates).containsExactlyElementsIn(dates)
    }

    @Test
    fun retryingOneFailedDayWritesTheWholeZipAgainAndNamesIt() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        retry(ExportSettings(archiveExportFiles = true), FailedDateDetail(dates[1], ExportFailureReason.FILE_WRITE_ERROR))

        assertThat(folder.publishedArchives).containsExactly(dates)
        val entry = history.entries.single()
        assertThat(entry.fileCount).isEqualTo(1)
        assertThat(entry.targetLabel).isEqualTo("Vault/health/Health.md Export 2026-03-15_to_2026-03-17.zip")
    }
}
