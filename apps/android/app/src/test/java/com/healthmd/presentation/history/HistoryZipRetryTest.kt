package com.healthmd.presentation.history

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.export.FakeExportHistoryRepository
import com.healthmd.export.FakeExportRepository
import com.healthmd.export.FakeHealthRepository
import com.healthmd.export.FakeSettingsRepository
import io.mockk.every
import io.mockk.mockk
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
    fun tearDown() = Dispatchers.resetMain()

    @Test
    fun retryingOneFailedDayWritesTheWholeZipAgainAndNamesIt() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val dates = List(3) { LocalDate.parse("2026-03-15").plusDays(it.toLong()) }
        val folder = FakeExportRepository()
        val history = FakeExportHistoryRepository()
        val viewModel = HistoryViewModel(
            history,
            FakeHealthRepository().apply { dates.forEach { putData(HealthData(it, activity = ActivityData(steps = 10))) } },
            folder,
            FakeSettingsRepository(ExportSettings(archiveExportFiles = true), initialPurchased = true),
            mockk<FileExportManager> { every { getFolderDisplayName(any()) } returns "Vault" },
            googleDriveDestinationRunner = mockk(), googleDriveSelectionStore = mockk(),
            googleDriveExportOrchestrator = mockk(), agentDataGatewayExportRunner = mockk(),
        )
        viewModel.retry(ExportHistoryEntry(
            timestamp = 1, source = ExportSource.MANUAL, dateRangeStart = dates.first(), dateRangeEnd = dates.last(),
            successCount = 2, totalCount = 3, target = ExportTarget.DEVICE_FOLDER,
            failedDateDetails = listOf(FailedDateDetail(dates[1], ExportFailureReason.FILE_WRITE_ERROR)),
        ))
        viewModel.uiState.first { !it.isRetrying && it.retryMessage != null }

        assertThat(folder.publishedArchives).containsExactly(dates)
        val entry = history.entries.single()
        assertThat(entry.fileCount).isEqualTo(1)
        assertThat(entry.targetLabel).isEqualTo("Vault/health/Health.md Export 2026-03-15_to_2026-03-17.zip")
    }
}
