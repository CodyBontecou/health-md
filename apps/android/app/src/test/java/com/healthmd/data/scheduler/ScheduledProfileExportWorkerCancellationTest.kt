package com.healthmd.data.scheduler

import android.app.ForegroundServiceStartNotAllowedException
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.ForegroundUpdater
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import com.google.common.util.concurrent.Futures
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.incremental.IncrementalScheduledExportRuntime
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.FakeBillingRepository
import com.healthmd.rawexport.ExportMode
import dagger.Lazy
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.coVerifyOrder
import io.mockk.every
import io.mockk.mockk
import io.mockk.slot
import io.mockk.CapturingSlot
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ScheduledProfileExportWorkerCancellationTest {
    @Before
    fun setUp() {
        ScheduledExportCancellationCoordinator.resetForTests()
    }

    @After
    fun tearDown() {
        ScheduledExportCancellationCoordinator.resetForTests()
    }

    @Test
    fun `partial cancellation freezes only residual owner dates and is not failure history`() = runTest {
        val harness = harness(checkpointPersists = true)
        val foregroundInfo = harness.worker.getForegroundInfo()
        assertThat(foregroundInfo.notification.actions.single().title.toString())
            .isEqualTo("Cancel Export")

        val workerRun = async { harness.worker.doWork() }
        harness.exportStarted.await()
        assertThat(
            ScheduledExportCancellationCoordinator.requestCancellation(harness.worker.id),
        ).isTrue()
        val result = workerRun.await()

        assertThat(result).isEqualTo(ListenableWorker.Result.success())
        assertThat(harness.replacementGroups.captured).hasSize(1)
        val pending = harness.replacementGroups.captured.single()
        assertThat(pending.ownerDates).containsExactly(harness.exportedDates.captured.last())
        assertThat(pending.durableOperationId).isEqualTo("profile-api-residual")
        assertThat(pending.settingsSnapshotJson).isEqualTo(harness.profile.settingsSnapshotJson)
        assertThat(pending.apiEndpointUrl).isEqualTo(harness.profile.apiEndpointUrl)
        assertThat(harness.history.captured.successCount).isEqualTo(1)
        assertThat(harness.history.captured.failureReason).isNull()
        assertThat(harness.history.captured.failedDateDetails).isEmpty()
        assertThat(harness.history.captured.profileName).isEqualTo("Morning API")
        assertThat(harness.history.captured.targetLabel).isEqualTo("https://example.test/health")
        coVerify(exactly = 0) { harness.entryStore.recordSuccess(any(), any(), any(), any()) }
        coVerify(exactly = 1) { harness.scheduler.reconcile() }
    }

    @Test
    fun `denied foreground start still exports and preserves cancellation residual and rearming`() = runTest {
        val updater = ForegroundUpdater { _, _, _ ->
            Futures.immediateFailedFuture<Void>(
                ForegroundServiceStartNotAllowedException("background start denied"),
            )
        }
        val harness = harness(checkpointPersists = true, foregroundUpdater = updater)
        val workerRun = async { harness.worker.doWork() }
        harness.exportStarted.await()
        assertThat(ScheduledExportCancellationCoordinator.requestCancellation(harness.worker.id)).isTrue()
        assertThat(workerRun.await()).isEqualTo(ListenableWorker.Result.success())
        assertThat(harness.history.captured.successCount).isEqualTo(1)
        assertThat(harness.replacementGroups.captured.single().ownerDates)
            .containsExactly(harness.exportedDates.captured.last())
        coVerify(exactly = 1) { harness.scheduler.reconcile() }
    }

    @Test
    fun `history target labels use folder display names and redact API secrets`() {
        val folderProfile = ExportProfile(
            id = "folder-profile",
            name = "Research",
            settingsSnapshotJson = "snapshot",
            target = ExportTarget.DEVICE_FOLDER,
            folderUri = "content://provider/private/document/123",
            folderDisplayName = "  Research Exports  ",
            createdAtEpochMillis = 1L,
            updatedAtEpochMillis = 1L,
        )
        val apiProfile = ExportProfile(
            id = "api-profile",
            name = "API",
            settingsSnapshotJson = "snapshot",
            target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://example.test/health?token=secret",
            createdAtEpochMillis = 1L,
            updatedAtEpochMillis = 1L,
        )

        assertThat(scheduledProfileHistoryTargetLabel(folderProfile))
            .isEqualTo("Research Exports")
        assertThat(scheduledProfileHistoryTargetLabel(folderProfile))
            .doesNotContain("content://")
        assertThat(scheduledProfileHistoryTargetLabel(apiProfile))
            .isEqualTo("https://example.test/health")
        assertThat(scheduledProfileHistoryTargetLabel(apiProfile))
            .doesNotContain("secret")
        assertThat(
            scheduledProfileHistoryTargetLabel(
                folderProfile.copy(folderDisplayName = " "),
            ),
        ).isEqualTo("Export folder")
    }

    @Test
    fun `fresh pending folder capture does not require a nonexistent journal`() {
        assertThat(
            shouldRequireExistingProfileFolderJournal(
                pendingOperationId = null,
                isPendingResidual = true,
                runAttemptCount = 1,
            ),
        ).isFalse()
        assertThat(
            shouldRequireExistingProfileFolderJournal(
                pendingOperationId = null,
                isPendingResidual = false,
                runAttemptCount = 1,
            ),
        ).isTrue()
        assertThat(
            shouldRequireExistingProfileFolderJournal(
                pendingOperationId = "folder-operation",
                isPendingResidual = true,
                runAttemptCount = 1,
            ),
        ).isTrue()
    }

    @Test
    fun `blocked imported profile disables its entry and fails before settings or health access`() = runTest {
        val profileId = "blocked-profile"
        val profile = ExportProfile(
            id = profileId,
            name = "Imported",
            settingsSnapshotJson = "must-not-decode",
            target = ExportTarget.DEVICE_FOLDER,
            createdAtEpochMillis = 1L,
            updatedAtEpochMillis = 1L,
        )
        val entry = ScheduledProfileEntry(
            profileId = profileId,
            isEnabled = true,
            anchorEpochDay = LocalDate.now(ZoneId.of("UTC")).toEpochDay(),
            hour = 0,
            zoneId = "UTC",
        )
        val profileRepository = mockk<ExportProfileRepository>(relaxed = true)
        coEvery { profileRepository.profileById(profileId) } returns profile
        coEvery { profileRepository.isSharedSetupV2Blocked(profileId) } returns true
        val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true)
        coEvery { entryStore.entry(profileId) } returns entry
        coEvery { entryStore.updateForGeneration(profileId, 0L, any()) } returns true
        val settingsRepository = mockk<SettingsRepository>(relaxed = true)
        val healthRepository = mockk<HealthRepository>(relaxed = true)
        val worker = worker(
            profileId = profileId,
            settingsRepository = settingsRepository,
            healthRepository = healthRepository,
            exportHistoryRepository = mockk(relaxed = true),
            apiEndpointExportRunner = mockk(relaxed = true),
            profileRepository = profileRepository,
            entryStore = entryStore,
            snapshotFactory = mockk(relaxed = true),
            profileScheduler = mockk(relaxed = true),
        )

        val result = worker.doWork()

        assertThat(result.outputData.getString(ScheduledProfileExportWorker.OUTPUT_PROFILE_ERROR))
            .isEqualTo(ScheduledProfileExportWorker.PROFILE_REBIND_REQUIRED)
        coVerify(exactly = 1) {
            entryStore.updateForGeneration(profileId, 0L, any())
        }
        coVerify(exactly = 0) { settingsRepository.getExportSettings() }
        coVerify(exactly = 0) { healthRepository.hasBackgroundReadPermission() }
    }

    @Test
    fun `terminal failure does not fail the occurrence queued behind it`() = runTest {
        for (queued in listOf(false, true)) {
            val entry = ScheduledProfileEntry(
                profileId = "blocked-profile",
                isEnabled = true,
                anchorEpochDay = LocalDate.now(ZoneId.of("UTC")).toEpochDay(),
                hour = 0,
                zoneId = "UTC",
            )
            val profileRepository = mockk<ExportProfileRepository>(relaxed = true)
            coEvery { profileRepository.isSharedSetupV2Blocked(entry.profileId) } returns true
            val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true)
            coEvery { entryStore.entry(entry.profileId) } returns entry
            val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
            coEvery { scheduler.hasQueuedExport(entry.profileId) } returns queued
            val worker = worker(
                profileId = entry.profileId,
                settingsRepository = mockk(relaxed = true),
                healthRepository = mockk(relaxed = true),
                exportHistoryRepository = mockk(relaxed = true),
                apiEndpointExportRunner = mockk(relaxed = true),
                profileRepository = profileRepository,
                entryStore = entryStore,
                snapshotFactory = mockk(relaxed = true),
                profileScheduler = scheduler,
            )

            val result = worker.doWork()

            // WorkManager fails every request chained behind a failed one.
            assertThat(result is ListenableWorker.Result.Success).isEqualTo(queued)
            assertThat(result.outputData.getString(ScheduledProfileExportWorker.OUTPUT_PROFILE_ERROR))
                .isEqualTo(ScheduledProfileExportWorker.PROFILE_REBIND_REQUIRED)
        }
    }

    @Test
    fun `failed attempt freezes profile provenance before WorkManager backoff`() = runTest {
        val profileId = "profile-retry"
        val profile = ExportProfile(
            id = profileId,
            name = "Original API",
            settingsSnapshotJson = "original-snapshot",
            target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://original.example.test/health",
            createdAtEpochMillis = 1L,
            updatedAtEpochMillis = 1L,
        )
        val entry = ScheduledProfileEntry(
            profileId = profileId,
            isEnabled = true,
            anchorEpochDay = LocalDate.now(ZoneId.of("UTC")).toEpochDay(),
            hour = 0,
            minute = 0,
            lookbackDays = 1,
            zoneId = "UTC",
            recoveryGeneration = 1L,
        )
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = requireNotNull(profile.apiEndpointUrl),
        )
        val profileRepository = mockk<ExportProfileRepository>(relaxed = true)
        coEvery { profileRepository.profileById(profileId) } returns profile
        val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true)
        coEvery { entryStore.entry(profileId) } returns entry
        val retryGroups = slot<List<ScheduledProfilePendingExport>>()
        coEvery {
            entryStore.recordRetry(
                profileId = profileId,
                fireAtMillis = any(),
                attemptedPendingID = null,
                replacements = capture(retryGroups),
                expectedRecoveryGeneration = 1L,
            )
        } returns true
        val settingsRepository = mockk<SettingsRepository>(relaxed = true)
        coEvery { settingsRepository.getExportSettings() } returns settings
        every { settingsRepository.isPurchased } returns flowOf(true)
        val healthRepository = mockk<HealthRepository>(relaxed = true)
        coEvery { healthRepository.hasBackgroundReadPermission() } returns true
        val snapshotFactory = mockk<ScheduledProfileSnapshotFactory>(relaxed = true)
        coEvery { snapshotFactory.captureForNewOccurrence(any(), any(), any(), any()) } answers { firstArg() }
        every { snapshotFactory.restoreForRun(profile, settings, 1) } returns settings
        val apiRunner = mockk<APIEndpointExportRunner>(relaxed = true)
        coEvery {
            apiRunner.exportDates(
                dates = any(),
                settings = any(),
                onProgress = any(),
                expectedDestinationFingerprint = null,
                durableOperationId = any(),
                durableSettingsSnapshotJson = profile.settingsSnapshotJson,
                requireExistingDurableOperation = any(),
            )
        } coAnswers {
            val dates = firstArg<List<LocalDate>>()
            ExportResult(
                successCount = 0,
                totalCount = dates.size,
                failedDateDetails = dates.map {
                    com.healthmd.domain.model.FailedDateDetail(
                        it,
                        com.healthmd.domain.model.ExportFailureReason.NETWORK_ERROR,
                    )
                },
                target = ExportTarget.API_ENDPOINT,
            )
        }
        val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
        val worker = worker(
            profileId = profileId,
            settingsRepository = settingsRepository,
            healthRepository = healthRepository,
            exportHistoryRepository = mockk(relaxed = true),
            apiEndpointExportRunner = apiRunner,
            agentDataGatewayExportRunner = mockk<AgentDataGatewayExportRunner>(relaxed = true),
            profileRepository = profileRepository,
            entryStore = entryStore,
            snapshotFactory = snapshotFactory,
            profileScheduler = scheduler,
            recoveryGeneration = 1L,
        )

        assertThat(worker.doWork()).isEqualTo(ListenableWorker.Result.retry())

        val frozen = retryGroups.captured.single()
        assertThat(frozen.profileName).isEqualTo("Original API")
        assertThat(frozen.settingsSnapshotJson).isEqualTo("original-snapshot")
        assertThat(frozen.target).isEqualTo(ExportTarget.API_ENDPOINT)
        assertThat(frozen.apiEndpointUrl).isEqualTo("https://original.example.test/health")
        assertThat(frozen.durableOperationId).startsWith("profile-api-")
        assertThat(frozen.durableOperationId).endsWith("-g1")
        coVerify(exactly = 1) { entryStore.recordRetry(any(), any(), null, any(), 1L) }
        coVerify(exactly = 0) { entryStore.recordSuccess(any(), any(), any(), any()) }
    }

    @Test
    fun `skipped daily notes are recorded as failed and never retried`() = runTest {
        for (otherDayFails in listOf(false, true)) {
            val incremental = wholeWindow()
            val harness = harness(checkpointPersists = true, incremental = incremental) { dates ->
                ExportResult(0, dates.size, dates.mapIndexed { index, date ->
                    FailedDateDetail(date, if (otherDayFails && index == 0) ExportFailureReason.FILE_WRITE_ERROR
                        else ExportFailureReason.DAILY_NOTE_SKIPPED)
                })
            }

            val result = harness.worker.doWork()

            assertThat(result).isEqualTo(
                if (otherDayFails) ListenableWorker.Result.retry() else ListenableWorker.Result.failure())
            assertThat(harness.history.captured.successCount).isEqualTo(0)
            assertThat(harness.history.captured.failedDateDetails.last().reason)
                .isEqualTo(ExportFailureReason.DAILY_NOTE_SKIPPED)
            assertThat(harness.retryGroups.captured.flatMap { it.ownerDates })
                .isEqualTo(harness.exportedDates.captured.take(if (otherDayFails) 1 else 0))
            // A skipped note is finished, as on iPhone; a day still to retry is not.
            coVerify(exactly = if (otherDayFails) 0 else 1) { incremental.commit(any(), any()) }
        }
    }

    @Test
    fun `failed cancellation checkpoint retries without history or success checkpoint`() = runTest {
        val harness = harness(checkpointPersists = false)

        val workerRun = async { harness.worker.doWork() }
        harness.exportStarted.await()
        assertThat(
            ScheduledExportCancellationCoordinator.requestCancellation(harness.worker.id),
        ).isTrue()
        val result = workerRun.await()

        assertThat(result).isEqualTo(ListenableWorker.Result.retry())
        coVerify(exactly = 0) { harness.historyRepository.insertEntry(any()) }
        coVerify(exactly = 0) { harness.entryStore.recordSuccess(any(), any(), any(), any()) }
        coVerify(exactly = 1) { harness.scheduler.reconcile() }
    }

    @Test
    fun `raw profiles use the raw range runner for both targets and keep history mode`() = runTest {
        for (target in listOf(ExportTarget.DEVICE_FOLDER, ExportTarget.API_ENDPOINT)) {
            val harness = rawHarness(target = target) { ExportResult(1, 1, target = target, exportMode = ExportMode.RAW_SNAPSHOT) }

            assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

            assertThat(harness.rawStart.captured).isEqualTo(LocalDate.now(ZoneId.of("UTC")).minusDays(2))
            assertThat(harness.rawEnd.captured).isEqualTo(LocalDate.now(ZoneId.of("UTC")).minusDays(1))
            assertThat(harness.history.captured.exportMode).isEqualTo(ExportMode.RAW_SNAPSHOT)
            assertThat(harness.history.captured.target).isEqualTo(target)
            coVerify(exactly = 1) {
                harness.rawRunner.exportRange(any(), any(), harness.runSettings, target, expectedDestinationFingerprint = null, allowInteractiveRouteConsent = false)
            }
            coVerify(exactly = 0) { harness.apiRunner.exportDates(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 0) { harness.exportRepository.exportHealthData(any(), any()) }
            if (target == ExportTarget.DEVICE_FOLDER) {
                coVerify(exactly = 1) { harness.settingsRepository.saveExportFolderUri("content://synthetic/profile") }
                coVerify(exactly = 1) { harness.settingsRepository.saveExportFolderUri("content://synthetic/live") }
            }
        }
    }

    @Test
    fun `delayed raw cadence and Today Refresh do not capture intervening days`() = runTest {
        val today = LocalDate.now(ZoneId.of("UTC"))
        for (target in listOf(ExportTarget.DEVICE_FOLDER, ExportTarget.API_ENDPOINT)) {
            val harness = rawHarness(
                target = target,
                todayRefresh = true,
                entryTransform = { entry ->
                    entry.copy(anchorEpochDay = today.minusDays(2).toEpochDay(), cadenceValue = 7)
                },
            ) {
                ExportResult(1, 1, target = target, exportMode = ExportMode.RAW_SNAPSHOT)
            }

            assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

            assertThat(harness.rawRanges).containsExactly(
                today.minusDays(4) to today.minusDays(3), today to today,
            ).inOrder()
            assertThat(harness.history.captured.successCount).isEqualTo(2)
        }
    }

    @Test
    fun `raw recovery captures separated owner dates without exporting completed gaps`() = runTest {
        val today = LocalDate.now(ZoneId.of("UTC"))
        val first = today.minusDays(10)
        val second = today.minusDays(7)
        for (target in listOf(ExportTarget.DEVICE_FOLDER, ExportTarget.API_ENDPOINT)) {
            val pending = ScheduledProfilePendingExport(
                id = "separated-raw-retry",
                ownerEpochDays = listOf(first.toEpochDay(), second.toEpochDay()),
                fireAtMillis = 1_000L,
                settingsSnapshotJson = "frozen-raw-snapshot",
                target = target,
                profileName = "Frozen raw profile",
                apiEndpointUrl = "https://example.test/raw",
                folderUri = "content://synthetic/profile",
            )
            val harness = rawHarness(target = target, pending = pending) {
                ExportResult(1, 1, target = target, exportMode = ExportMode.RAW_SNAPSHOT)
            }

            assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

            assertThat(harness.rawRanges).containsExactly(first to first, second to second).inOrder()
            assertThat(harness.history.captured.successCount).isEqualTo(2)
            assertThat(harness.history.captured.totalCount).isEqualTo(2)
            assertThat(harness.history.captured.fileCount).isEqualTo(2)
        }
    }

    @Test
    fun `raw retry ignores a compatibility operation left by the old profile worker`() = runTest {
        val pending = ScheduledProfilePendingExport(
            id = "old-raw-retry",
            ownerEpochDays = listOf(LocalDate.now(ZoneId.of("UTC")).minusDays(10).toEpochDay()),
            fireAtMillis = 1_000L,
            settingsSnapshotJson = "frozen-raw-snapshot",
            target = ExportTarget.API_ENDPOINT,
            profileName = "Frozen raw profile",
            apiEndpointUrl = "https://example.test/raw",
            durableOperationId = "old-compatibility-operation",
        )
        val harness = rawHarness(pending = pending) {
            ExportResult(1, 1, target = ExportTarget.API_ENDPOINT, exportMode = ExportMode.RAW_SNAPSHOT)
        }

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        assertThat(harness.rawStart.captured).isEqualTo(pending.ownerDates.single())
        assertThat(harness.rawEnd.captured).isEqualTo(pending.ownerDates.single())
        assertThat(harness.history.captured.profileName).isEqualTo("Frozen raw profile")
        coVerify(exactly = 1) { harness.entryStore.recordSuccess(any(), 1_000L, pending.id, 0L) }
        coVerify(exactly = 0) { harness.apiRunner.exportDates(any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test
    fun `partial raw providers retain every completed date and do not satisfy Today Refresh`() = runTest {
        // Provider successes outnumber the owner dates. Neither those counts nor a start-date
        // diagnostic prove that another provider captured any day of the range.
        val harness = rawHarness(todayRefresh = true) { dates ->
            ExportResult(
                successCount = 5, totalCount = 6,
                failedDateDetails = listOf(FailedDateDetail(dates.first(), ExportFailureReason.RAW_PARTIAL)),
                target = ExportTarget.API_ENDPOINT, exportMode = ExportMode.RAW_SNAPSHOT,
            )
        }

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.retry())

        val residual = harness.replacements.captured.single()
        assertThat(residual.ownerDates).containsExactly(
            harness.rawStart.captured, harness.rawStart.captured.plusDays(1),
        ).inOrder()
        assertThat(residual.durableOperationId).isNull()
        coVerify(exactly = 0) { harness.entryStore.recordRefreshSuccess(any(), any(), any()) }
        coVerify(exactly = 0) { harness.entryStore.recordSuccess(any(), any(), any(), any()) }
    }

    @Test
    fun `raw cancellation retains the full range instead of interpreting artifact counts as dates`() = runTest {
        val harness = rawHarness { dates ->
            ExportResult(
                successCount = 2, totalCount = 3, wasCancelled = true,
                target = ExportTarget.API_ENDPOINT, exportMode = ExportMode.RAW_SNAPSHOT,
                remainingDates = setOf(dates.first()),
            )
        }

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        assertThat(harness.replacements.captured.single().ownerDates)
            .containsExactly(harness.rawStart.captured, harness.rawEnd.captured).inOrder()
        assertThat(harness.replacements.captured.single().durableOperationId).isNull()
        coVerify(exactly = 1) { harness.entryStore.recordCancellation(any(), any(), null, any(), 0L) }
    }

    @Test
    fun `failed include-today run keeps today for its retry`() = runTest {
        val harness = rawHarness(entryTransform = { it.withIncludeToday(true) }) { dates ->
            ExportResult(0, 1, listOf(FailedDateDetail(dates.first(), ExportFailureReason.UNKNOWN)),
                target = ExportTarget.API_ENDPOINT, exportMode = ExportMode.RAW_SNAPSHOT)
        }
        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.retry())

        val pending = harness.replacements.captured.single()
        val today = LocalDate.now(ZoneId.of("UTC"))
        assertThat(pending.ownerDates).containsExactly(today.minusDays(2), today.minusDays(1), today).inOrder()
        assertThat(pending.includesFireDay).isTrue()
        assertThat(pending.refreshSlotMillis).isNull()
    }

    @Test
    fun `raw refresh-only failure waits for the next slot without a historical checkpoint`() = runTest {
        val harness = rawHarness(todayRefresh = true, refreshOnly = true) { dates ->
            ExportResult(
                successCount = 0, totalCount = 1,
                failedDateDetails = listOf(FailedDateDetail(dates.first(), ExportFailureReason.RAW_PARTIAL)),
                target = ExportTarget.API_ENDPOINT, exportMode = ExportMode.RAW_SNAPSHOT,
            )
        }

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        assertThat(harness.replacements.captured).isEmpty()
        coVerify(exactly = 1) { harness.entryStore.recordRetry(any(), null, null, emptyList(), 0L) }
        coVerify(exactly = 0) { harness.entryStore.recordRefreshSuccess(any(), any(), any()) }
    }

    @Test
    fun `discarded generation skips stale admitted work before health or export access`() = runTest {
        val harness = rawHarness { ExportResult(1, 1, exportMode = ExportMode.RAW_SNAPSHOT) }
        coEvery { harness.entryStore.entry(harness.entry.profileId) } returns
            harness.entry.copy(recoveryGeneration = 1L)

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        coVerify(exactly = 0) { harness.healthRepository.hasBackgroundReadPermission() }
        coVerify(exactly = 0) { harness.rawRunner.exportRange(any(), any(), any(), any(), any(), any()) }
        coVerify(exactly = 0) { harness.apiRunner.exportDates(any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test
    fun `discard during an export prevents late residual and refresh checkpoints`() = runTest {
        val harness = rawHarness(todayRefresh = true) {
            ExportResult(0, 1, exportMode = ExportMode.RAW_SNAPSHOT)
        }
        coEvery { harness.rawRunner.exportRange(any(), any(), any(), any(), any(), any()) } coAnswers {
            coEvery { harness.entryStore.entry(harness.entry.profileId) } returns
                harness.entry.copy(recoveryGeneration = 1L)
            ExportResult(0, 1, exportMode = ExportMode.RAW_SNAPSHOT)
        }

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        coVerify(exactly = 0) { harness.entryStore.recordRetry(any(), any(), any(), any(), any()) }
        coVerify(exactly = 0) { harness.entryStore.recordRefreshSuccess(any(), any(), any()) }
    }

    @Test
    fun `Morning admission precedes source permission and retry keeps its frozen profile`() = runTest {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        org.junit.Assume.assumeTrue(!library.isNullOrBlank())
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library!!)
        for (discardDuringAcceptance in listOf(false, true)) {
            val root = java.nio.file.Files.createTempDirectory("morning-profile-worker-").toFile()
            val dataScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
            try {
                val context = ApplicationProvider.getApplicationContext<Context>()
                val dataStore = androidx.datastore.preferences.core.PreferenceDataStoreFactory.create(scope = dataScope,
                    produceFile = { java.io.File(root, "entries.preferences_pb") })
                val entries = ScheduledProfileEntryStore(dataStore, context)
                val today = LocalDate.now(ZoneId.of("UTC"))
                val entry = ScheduledProfileEntry(profileId = "morning-worker", isEnabled = true,
                    anchorEpochDay = today.toEpochDay(), hour = 0, lookbackDays = 1, zoneId = "UTC")
                entries.upsert(entry)
                val endpoint = "https://original.example.invalid/health"
                val output = ExportSettings(exportFormat = com.healthmd.domain.model.ExportFormat.JSON,
                    exportFormats = setOf(com.healthmd.domain.model.ExportFormat.JSON),
                    exportTarget = ExportTarget.API_ENDPOINT, scheduledExportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint)
                val original = ExportProfile(id = entry.profileId, name = "Original Morning", target = ExportTarget.API_ENDPOINT,
                    apiEndpointUrl = endpoint, settingsSnapshotJson = com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.encodeCanonical(
                        com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot.capture(output, null, ZoneId.of("UTC"))),
                    createdAtEpochMillis = 1L, updatedAtEpochMillis = 1L)
                var storedProfile = original
                var preference = com.healthmd.domain.model.SleepDayAttribution.MORNING_ENDS
                var selected = "health_connect"
                val settingsRepository = mockk<SettingsRepository>(relaxed = true)
                coEvery { settingsRepository.getExportSettings() } returns output.copy(
                    exportFormat = com.healthmd.domain.model.ExportFormat.CSV, exportFormats = setOf(com.healthmd.domain.model.ExportFormat.CSV))
                coEvery { settingsRepository.getSleepDayAttribution() } answers { preference }
                coEvery { settingsRepository.getSelectedHealthProviderId() } coAnswers {
                    val accepted = selected
                    selected = "whoop"
                    if (discardDuringAcceptance) entries.discardPendingRecovery(entry.profileId)
                    accepted
                }
                every { settingsRepository.isPurchased } returns flowOf(true)
                val profiles = mockk<ExportProfileRepository>(relaxed = true)
                coEvery { profiles.profileById(entry.profileId) } answers { storedProfile }
                val sdk = mockk<com.healthmd.data.health.HealthConnectManager>(relaxed = true)
                var permissionChecks = 0
                coEvery { sdk.hasBackgroundReadPermission() } coAnswers {
                    permissionChecks++
                    val admitted = requireNotNull(entries.entry(entry.profileId)).pendingExports.single()
                    assertThat(com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decode(admitted.settingsSnapshotJson).version).isEqualTo(3)
                    true
                }
                val cloud = mockk<com.healthmd.data.health.HealthDataProvider>(relaxed = true)
                every { cloud.providerId } returns "whoop"
                coEvery { cloud.hasBackgroundReadPermission() } returns false
                val source = com.healthmd.data.health.HealthRepositoryImpl(com.healthmd.data.health.HealthProviderRegistry(
                    com.healthmd.data.health.HealthConnectDataProvider(sdk), listOf(cloud)), settingsRepository)
                val factory = ScheduledProfileSnapshotFactory(com.healthmd.domain.exportengine.ExportEnginePinPlanner(), settingsRepository)
                val api = mockk<APIEndpointExportRunner>(relaxed = true)
                var apiCalls = 0
                var acceptedJson: String? = null
                coEvery { api.exportDates(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    apiCalls++
                    assertThat(arg<Boolean>(6)).isEqualTo(apiCalls > 1)
                    val dates = firstArg<List<LocalDate>>()
                    val frozen = secondArg<ExportSettings>()
                    val snapshotJson = arg<String?>(5)
                    assertThat(frozen.exportFormats).containsExactly(com.healthmd.domain.model.ExportFormat.JSON)
                    assertThat(frozen.apiEndpointUrl).isEqualTo(endpoint)
                    assertThat(frozen.executionSleepCaptureContext?.sleepDayAttribution).isEqualTo(com.healthmd.domain.model.SleepDayAttribution.MORNING_ENDS)
                    assertThat(frozen.executionProviderCaptureAuthority?.selectedProviderId).isEqualTo("health_connect")
                    if (apiCalls == 1) {
                        acceptedJson = snapshotJson
                        assertThat(entries.entry(entry.profileId)?.pendingExports?.single()?.settingsSnapshotJson).isEqualTo(snapshotJson)
                        ExportResult(0, dates.size, dates.map { FailedDateDetail(it, ExportFailureReason.UNKNOWN) },
                            retryOperationIds = dates.associateWith { "prepared-morning-profile" })
                    } else {
                        assertThat(snapshotJson).isEqualTo(acceptedJson)
                        ExportResult(dates.size, dates.size)
                    }
                }
                fun newWorker() = worker(profileId = entry.profileId, settingsRepository = settingsRepository,
                    healthRepository = source, exportHistoryRepository = mockk(relaxed = true), apiEndpointExportRunner = api,
                    profileRepository = profiles, entryStore = entries, snapshotFactory = factory, profileScheduler = mockk(relaxed = true))
                assertThat(newWorker().doWork()).isEqualTo(ListenableWorker.Result.retry())
                if (discardDuringAcceptance) {
                    assertThat(permissionChecks).isEqualTo(0)
                    assertThat(apiCalls).isEqualTo(0)
                    assertThat(entries.entry(entry.profileId)?.pendingExports).isEmpty()
                    assertThat(entries.entry(entry.profileId)?.recoveryGeneration).isEqualTo(1L)
                } else {
                    assertThat(permissionChecks).isEqualTo(1)
                    assertThat(apiCalls).isEqualTo(1)
                    val pending = requireNotNull(entries.entry(entry.profileId)).pendingExports.single()
                    assertThat(pending.durableOperationId).isEqualTo("prepared-morning-profile")
                    preference = com.healthmd.domain.model.SleepDayAttribution.NIGHT_BEGINS
                    storedProfile = original.copy(name = "Edited", target = ExportTarget.DEVICE_FOLDER, apiEndpointUrl = null)
                    coEvery { sdk.hasBackgroundReadPermission() } returns false
                    assertThat(newWorker().doWork()).isEqualTo(ListenableWorker.Result.success())
                    assertThat(apiCalls).isEqualTo(2)
                    assertThat(entries.entry(entry.profileId)?.pendingExports).isEmpty()
                    assertThat(original.settingsSnapshotJson).isEqualTo(storedProfile.settingsSnapshotJson)
                    coVerify(exactly = 1) { settingsRepository.getSleepDayAttribution() }
                    coVerify(exactly = 1) { settingsRepository.getSelectedHealthProviderId() }
                }
                coVerify(exactly = 0) { sdk.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            } finally { dataScope.coroutineContext[kotlinx.coroutines.Job]?.cancel(); root.deleteRecursively() }
        }
    }

    private fun rawHarness(
        target: ExportTarget = ExportTarget.API_ENDPOINT,
        pending: ScheduledProfilePendingExport? = null,
        todayRefresh: Boolean = false,
        refreshOnly: Boolean = false,
        entryTransform: (ScheduledProfileEntry) -> ScheduledProfileEntry = { it },
        result: (List<LocalDate>) -> ExportResult,
    ): RawHarness {
        val today = LocalDate.now(ZoneId.of("UTC"))
        val entry = entryTransform(ScheduledProfileEntry(
            profileId = "raw-profile", isEnabled = true, anchorEpochDay = today.toEpochDay(),
            hour = 0, minute = 0, lookbackDays = 2, zoneId = "UTC",
            todayRefreshEnabled = todayRefresh, todayRefreshIntervalHours = 3,
            lastSuccessEpochMillis = if (refreshOnly) today.atStartOfDay(ZoneId.of("UTC")).toInstant().toEpochMilli() else null,
            pendingExports = listOfNotNull(pending),
        ))
        val profile = ExportProfile(
            id = entry.profileId, name = "Raw profile", settingsSnapshotJson = "raw-profile-snapshot",
            target = target, apiEndpointUrl = "https://example.test/raw",
            folderUri = "content://synthetic/profile", createdAtEpochMillis = 1L, updatedAtEpochMillis = 1L,
        )
        val settings = ExportSettings(
            exportTarget = target, scheduledExportTarget = target,
            apiEndpointUrl = requireNotNull(profile.apiEndpointUrl), exportMode = ExportMode.RAW_SNAPSHOT,
        )
        val settingsRepository = mockk<SettingsRepository>(relaxed = true)
        // Frozen profile mode must win over the current interactive mode.
        coEvery { settingsRepository.getExportSettings() } returns settings.copy(exportMode = ExportMode.COMPATIBILITY)
        every { settingsRepository.isPurchased } returns flowOf(true)
        coEvery { settingsRepository.getExportFolderUri() } returns "content://synthetic/live"
        val profileRepository = mockk<ExportProfileRepository>(relaxed = true)
        coEvery { profileRepository.profileById(profile.id) } returns profile
        val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true)
        coEvery { entryStore.entry(entry.profileId) } returns entry
        val replacements = slot<List<ScheduledProfilePendingExport>>()
        coEvery { entryStore.recordRetry(any(), any(), any(), capture(replacements), 0L) } returns true
        coEvery { entryStore.recordCancellation(any(), any(), any(), capture(replacements), 0L) } returns true
        val healthRepository = mockk<HealthRepository>(relaxed = true)
        coEvery { healthRepository.hasBackgroundReadPermission() } returns true
        val snapshotFactory = mockk<ScheduledProfileSnapshotFactory>(relaxed = true)
        coEvery { snapshotFactory.captureForNewOccurrence(any(), any(), any(), any()) } answers { firstArg() }
        every { snapshotFactory.restoreForRun(any(), any(), any()) } returns settings
        val rawRunner = mockk<RawSnapshotService>(relaxed = true)
        val rawStart = slot<LocalDate>()
        val rawEnd = slot<LocalDate>()
        val rawRanges = mutableListOf<Pair<LocalDate, LocalDate>>()
        coEvery { rawRunner.exportRange(capture(rawStart), capture(rawEnd), settings, target, expectedDestinationFingerprint = null, allowInteractiveRouteConsent = false) } coAnswers {
            rawRanges += rawStart.captured to rawEnd.captured
            result(rawStart.captured.datesUntil(rawEnd.captured.plusDays(1)).toList())
        }
        val apiRunner = mockk<APIEndpointExportRunner>(relaxed = true)
        val exportRepository = mockk<ExportRepository>(relaxed = true)
        val historyRepository = mockk<ExportHistoryRepository>(relaxed = true)
        val history = slot<ExportHistoryEntry>()
        coEvery { historyRepository.insertEntry(capture(history)) } returns Unit
        val worker = worker(
            profileId = profile.id, settingsRepository = settingsRepository, healthRepository = healthRepository,
            exportHistoryRepository = historyRepository, apiEndpointExportRunner = apiRunner,
            rawSnapshotExportRunner = rawRunner, profileRepository = profileRepository, entryStore = entryStore,
            snapshotFactory = snapshotFactory, profileScheduler = mockk(relaxed = true),
            exportRepository = exportRepository,
            folderAdoption = ProfileFolderAdoptionScope(settingsRepository, profileRepository),
        )
        return RawHarness(worker, entry, entryStore, settings, settingsRepository, healthRepository,
            rawRunner, apiRunner, exportRepository, rawStart, rawEnd, rawRanges, replacements, history)
    }

    private data class RawHarness(
        val worker: ScheduledProfileExportWorker,
        val entry: ScheduledProfileEntry,
        val entryStore: ScheduledProfileEntryStore,
        val runSettings: ExportSettings,
        val settingsRepository: SettingsRepository,
        val healthRepository: HealthRepository,
        val rawRunner: RawSnapshotService,
        val apiRunner: APIEndpointExportRunner,
        val exportRepository: ExportRepository,
        val rawStart: CapturingSlot<LocalDate>,
        val rawEnd: CapturingSlot<LocalDate>,
        val rawRanges: List<Pair<LocalDate, LocalDate>>,
        val replacements: CapturingSlot<List<ScheduledProfilePendingExport>>,
        val history: CapturingSlot<ExportHistoryEntry>,
    )

    @Test
    fun `a clinic send whose grant could not be renewed retries and keeps the schedule`() = runTest {
        for (lapsed in listOf(true, false)) {
            val personal = FakeBillingRepository(initialUnlocked = true)
            val harness = harness(checkpointPersists = true, entitlements = object :
                com.healthmd.domain.repository.EntitlementRepository by personal {
                override fun isClinicBound(profileId: String?, endpoint: String?) = true
                override suspend fun verifyClinicBoundSend(endpoint: String?, refresh: Boolean) = false
                override fun clinicGrantLapsed() = lapsed
            })
            val result = harness.worker.doWork()
            assertThat(harness.exportStarted.isCompleted).isFalse()
            assertThat(result).isEqualTo(if (lapsed) ListenableWorker.Result.retry() else ListenableWorker.Result.failure())
            coVerify(exactly = if (lapsed) 0 else 1) { harness.entryStore.updateForGeneration(any(), any(), any()) }
        }
    }

    private fun harness(
        checkpointPersists: Boolean,
        foregroundUpdater: ForegroundUpdater? = null,
        entitlements: com.healthmd.domain.repository.EntitlementRepository = FakeBillingRepository(initialUnlocked = true),
        incremental: IncrementalScheduledExportRuntime = wholeWindow(),
        pendingExports: List<ScheduledProfilePendingExport> = emptyList(),
        remainingPendingExports: List<ScheduledProfilePendingExport> = pendingExports,
        runAttemptCount: Int = 0,
        deferredThroughMillis: Long? = null,
        finished: ((List<LocalDate>) -> ExportResult)? = null,
    ): CancellationHarness {
        val profileId = "profile-cancel"
        val entry = ScheduledProfileEntry(
            profileId = profileId,
            isEnabled = true,
            anchorEpochDay = LocalDate.now(ZoneId.of("UTC")).toEpochDay(),
            hour = 0,
            minute = 0,
            lookbackDays = 2,
            zoneId = "UTC",
            pendingExports = pendingExports,
        )
        val profile = ExportProfile(
            id = profileId,
            name = "Morning API",
            settingsSnapshotJson = "frozen-profile-snapshot",
            target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://example.test/health",
            createdAtEpochMillis = 1L,
            updatedAtEpochMillis = 1L,
        )
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = requireNotNull(profile.apiEndpointUrl),
        )
        val profileRepository = mockk<ExportProfileRepository>(relaxed = true)
        coEvery { profileRepository.profileById(profileId) } returns profile
        val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true)
        coEvery { entryStore.entry(profileId) } returns entry
        coEvery { entryStore.recordSuccess(profileId, any(), any(), any()) } answers {
            coEvery { entryStore.entry(profileId) } returns entry.copy(pendingExports = remainingPendingExports)
        }
        val replacementGroups = slot<List<ScheduledProfilePendingExport>>()
        coEvery {
            entryStore.recordCancellation(
                profileId = profileId,
                fireAtMillis = any(),
                attemptedPendingID = null,
                replacements = capture(replacementGroups),
                expectedRecoveryGeneration = 0L,
            )
        } returns checkpointPersists
        val retryGroups = slot<List<ScheduledProfilePendingExport>>()
        coEvery { entryStore.recordRetry(any(), any(), any(), capture(retryGroups), any()) } returns true
        val settingsRepository = mockk<SettingsRepository>(relaxed = true)
        coEvery { settingsRepository.getExportSettings() } returns settings
        every { settingsRepository.isPurchased } returns flowOf(true)
        val healthRepository = mockk<HealthRepository>(relaxed = true)
        coEvery { healthRepository.hasBackgroundReadPermission() } returns true
        val snapshotFactory = mockk<ScheduledProfileSnapshotFactory>(relaxed = true)
        coEvery { snapshotFactory.captureForNewOccurrence(any(), any(), any(), any()) } answers { firstArg() }
        every { snapshotFactory.restoreForRun(any(), settings, 2) } returns settings
        val exportedDates = slot<List<LocalDate>>()
        val exportStarted = CompletableDeferred<Unit>()
        val apiRunner = mockk<APIEndpointExportRunner>(relaxed = true)
        coEvery {
            apiRunner.exportDates(
                dates = capture(exportedDates),
                settings = any(),
                onProgress = any(),
                expectedDestinationFingerprint = null,
                durableOperationId = any(),
                durableSettingsSnapshotJson = profile.settingsSnapshotJson,
                requireExistingDurableOperation = any(),
            )
        } coAnswers {
            val dates = exportedDates.captured
            exportStarted.complete(Unit)
            finished?.let { return@coAnswers it(dates) }
            try {
                awaitCancellation()
            } catch (_: kotlinx.coroutines.CancellationException) {
                ExportResult(
                    successCount = 1,
                    totalCount = dates.size,
                    wasCancelled = true,
                    target = ExportTarget.API_ENDPOINT,
                    retryOperationIds = mapOf(dates.last() to "profile-api-residual"),
                    remainingDates = setOf(dates.last()),
                )
            }
        }
        val historyRepository = mockk<ExportHistoryRepository>(relaxed = true)
        val history = slot<ExportHistoryEntry>()
        coEvery { historyRepository.insertEntry(capture(history)) } returns Unit
        val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
        val worker = worker(
            profileId = profileId,
            settingsRepository = settingsRepository,
            healthRepository = healthRepository,
            exportHistoryRepository = historyRepository,
            apiEndpointExportRunner = apiRunner,
            agentDataGatewayExportRunner = mockk<AgentDataGatewayExportRunner>(relaxed = true),
            profileRepository = profileRepository,
            entryStore = entryStore,
            snapshotFactory = snapshotFactory,
            profileScheduler = scheduler,
            foregroundUpdater = foregroundUpdater,
            entitlements = entitlements,
            incremental = incremental,
            runAttemptCount = runAttemptCount,
            deferredThroughMillis = deferredThroughMillis,
        )
        return CancellationHarness(
            worker = worker,
            profile = profile,
            entryStore = entryStore,
            historyRepository = historyRepository,
            scheduler = scheduler,
            replacementGroups = replacementGroups,
            retryGroups = retryGroups,
            exportedDates = exportedDates,
            exportStarted = exportStarted,
            history = history,
        )
    }

    /** The worker's default: every look-back day is exported. */
    private fun wholeWindow() = plannedDays { it }

    private fun plannedDays(choose: (List<LocalDate>) -> List<LocalDate>) = mockk<IncrementalScheduledExportRuntime> {
        coEvery { plan(any(), any(), any(), any(), any(), any()) } answers {
            choose(firstArg<ScheduledProfileEntry.DueOccurrence>().exportDates)
        }
        coEvery { commit(any(), any()) } returns Unit
    }

    private fun succeeded(dates: List<LocalDate>) =
        ExportResult(successCount = dates.size, totalCount = dates.size, target = ExportTarget.API_ENDPOINT)

    @Test
    fun `only the planned days are exported and their state is saved after success`() = runTest {
        val incremental = plannedDays { it.takeLast(1) }
        val harness = harness(checkpointPersists = true, finished = ::succeeded, incremental = incremental)

        assertThat(harness.worker.doWork()).isEqualTo(ListenableWorker.Result.success())

        val today = LocalDate.now(ZoneId.of("UTC"))
        assertThat(harness.exportedDates.captured).containsExactly(today.minusDays(1))
        val fireAt = today.atStartOfDay(ZoneId.of("UTC")).toInstant().toEpochMilli()
        coVerifyOrder {
            harness.entryStore.recordSuccess("profile-cancel", fireAt, null, 0L)
            incremental.commit("profile-cancel", "profile-cancel-$fireAt")
        }
    }

    @Test
    fun `a failed run saves no incremental state`() = runTest {
        val incremental = plannedDays { it }
        val harness = harness(checkpointPersists = true, incremental = incremental, finished = { dates ->
            ExportResult(
                successCount = 1, totalCount = dates.size, target = ExportTarget.API_ENDPOINT,
                failedDateDetails = listOf(com.healthmd.domain.model.FailedDateDetail(
                    dates.last(), com.healthmd.domain.model.ExportFailureReason.NETWORK_ERROR)),
            )
        })
        harness.worker.doWork()
        assertThat(harness.retryGroups.captured).isNotEmpty()
        coVerify(exactly = 0) { incremental.commit(any(), any()) }
    }

    @Test
    fun `a pending recovery keeps its own days and saves the state once none are left`() = runTest {
        val today = LocalDate.now(ZoneId.of("UTC"))
        fun pending(id: String, daysAgo: Long) = ScheduledProfilePendingExport(
            id = id, ownerEpochDays = listOf(today.minusDays(daysAgo).toEpochDay()), fireAtMillis = 1_000L,
            settingsSnapshotJson = "frozen-profile-snapshot", target = ExportTarget.API_ENDPOINT,
            profileName = "Morning API", apiEndpointUrl = "https://example.test/health",
        )
        val first = pending("first", 9)
        val second = pending("second", 8)
        for (left in listOf(listOf(second), emptyList())) {
            val incremental = plannedDays { error("a recovery is never planned again") }
            val harness = harness(checkpointPersists = true, finished = ::succeeded, incremental = incremental,
                pendingExports = listOf(first) + left, remainingPendingExports = left)
            harness.worker.doWork()
            assertThat(harness.exportedDates.captured).containsExactly(today.minusDays(9))
            coVerify(exactly = if (left.isEmpty()) 1 else 0) {
                incremental.commit("profile-cancel", "profile-cancel-1000")
            }
        }
    }

    @Test
    fun `a residual run continues with newer work once it succeeds or fails for good`() = runTest {
        val today = LocalDate.now(ZoneId.of("UTC"))
        val pending = ScheduledProfilePendingExport(
            id = "residual", ownerEpochDays = listOf(today.minusDays(9).toEpochDay()), fireAtMillis = 1_000L,
            settingsSnapshotJson = "frozen-profile-snapshot", target = ExportTarget.API_ENDPOINT,
            profileName = "Morning API", apiEndpointUrl = "https://example.test/health",
        )
        fun failed(dates: List<LocalDate>) = ExportResult(
            successCount = 0, totalCount = dates.size, target = ExportTarget.API_ENDPOINT,
            failedDateDetails = dates.map { com.healthmd.domain.model.FailedDateDetail(
                it, com.healthmd.domain.model.ExportFailureReason.NETWORK_ERROR) },
        )
        val lastAttempt = ScheduledProfileExportWorker.MAX_WORKER_ATTEMPTS

        val success = harness(checkpointPersists = true, finished = ::succeeded,
            pendingExports = listOf(pending), remainingPendingExports = emptyList())
        success.worker.doWork()
        coVerify(exactly = 1) { success.scheduler.continueExport("profile-cancel", 0L, null) }

        val backoff = harness(checkpointPersists = true, finished = ::failed, pendingExports = listOf(pending))
        assertThat(backoff.worker.doWork()).isEqualTo(ListenableWorker.Result.retry())
        coVerify(exactly = 0) { backoff.scheduler.continueExport(any(), any(), any()) }

        val terminal = harness(checkpointPersists = true, finished = ::failed, pendingExports = listOf(pending),
            runAttemptCount = lastAttempt)
        assertThat(terminal.worker.doWork()).isInstanceOf(ListenableWorker.Result.Failure::class.java)
        coVerify(exactly = 1) { terminal.scheduler.continueExport("profile-cancel", 0L, 1_000L) }

        // The follow-up skips that residual, exports the newer days, and ends the chain.
        val followUp = harness(checkpointPersists = true, finished = ::succeeded, pendingExports = listOf(pending),
            deferredThroughMillis = 1_000L)
        followUp.worker.doWork()
        assertThat(followUp.exportedDates.captured).containsExactly(today.minusDays(2), today.minusDays(1)).inOrder()
        coVerify(exactly = 0) { followUp.scheduler.continueExport(any(), any(), any()) }
    }

    @Test
    fun `stopping a residual run starts nothing else`() = runTest {
        val harness = harness(checkpointPersists = true, pendingExports = listOf(ScheduledProfilePendingExport(
            id = "residual", ownerEpochDays = listOf(LocalDate.now(ZoneId.of("UTC")).minusDays(9).toEpochDay()),
            fireAtMillis = 1_000L, settingsSnapshotJson = "frozen-profile-snapshot", target = ExportTarget.API_ENDPOINT,
            profileName = "Morning API", apiEndpointUrl = "https://example.test/health",
        )))
        coEvery { harness.entryStore.recordCancellation(any(), any(), "residual", any(), any()) } returns true
        harness.worker.getForegroundInfo()
        val run = async { harness.worker.doWork() }
        harness.exportStarted.await()
        assertThat(ScheduledExportCancellationCoordinator.requestCancellation(harness.worker.id)).isTrue()
        assertThat(run.await()).isEqualTo(ListenableWorker.Result.success())
        coVerify(exactly = 0) { harness.scheduler.continueExport(any(), any(), any()) }
    }

    private fun worker(
        profileId: String,
        settingsRepository: SettingsRepository,
        healthRepository: HealthRepository,
        exportHistoryRepository: ExportHistoryRepository,
        apiEndpointExportRunner: APIEndpointExportRunner,
        agentDataGatewayExportRunner: AgentDataGatewayExportRunner = mockk(relaxed = true),
        profileRepository: ExportProfileRepository,
        entryStore: ScheduledProfileEntryStore,
        snapshotFactory: ScheduledProfileSnapshotFactory,
        profileScheduler: ScheduledProfileScheduler,
        rawSnapshotExportRunner: RawSnapshotService = mockk(relaxed = true),
        exportRepository: ExportRepository = mockk(relaxed = true),
        folderAdoption: ProfileFolderAdoptionScope = mockk(relaxed = true),
        recoveryGeneration: Long = 0L,
        foregroundUpdater: ForegroundUpdater? = null,
        entitlements: com.healthmd.domain.repository.EntitlementRepository = FakeBillingRepository(initialUnlocked = true),
        incremental: IncrementalScheduledExportRuntime = wholeWindow(),
        runAttemptCount: Int = 0,
        deferredThroughMillis: Long? = null,
    ): ScheduledProfileExportWorker {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val factory = object : WorkerFactory() {
            override fun createWorker(
                appContext: Context,
                workerClassName: String,
                workerParameters: WorkerParameters,
            ): ListenableWorker = ScheduledProfileExportWorker(
                appContext = appContext,
                workerParams = workerParameters,
                settingsRepository = settingsRepository,
                healthRepository = healthRepository,
                exportRepository = exportRepository,
                exportHistoryRepository = exportHistoryRepository,
                apiEndpointExportRunner = apiEndpointExportRunner,
                agentDataGatewayExportRunner = agentDataGatewayExportRunner,
                rawSnapshotExportRunner = rawSnapshotExportRunner,
                profileRepository = profileRepository,
                entryStore = entryStore,
                snapshotFactory = snapshotFactory,
                folderAdoption = folderAdoption,
                profileScheduler = Lazy { profileScheduler },
                googleDriveExportOrchestrator = mockk(relaxed = true),
                entitlementRepository = entitlements,
                distributionPolicy = DistributionPolicy.play(),
                incrementalExport = incremental,
            )
        }
        return TestListenableWorkerBuilder<ScheduledProfileExportWorker>(context)
            .setWorkerFactory(factory)
            .setInputData(
                androidx.work.workDataOf(
                    ScheduledProfileExportWorker.INPUT_PROFILE_ID to profileId,
                    ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION to recoveryGeneration,
                    ScheduledProfileExportWorker.INPUT_DEFERRED_THROUGH to deferredThroughMillis,
                ),
            )
            .setRunAttemptCount(runAttemptCount)
            .apply { foregroundUpdater?.let { setForegroundUpdater(it) } }
            .build()
    }

    private data class CancellationHarness(
        val worker: ScheduledProfileExportWorker,
        val profile: ExportProfile,
        val entryStore: ScheduledProfileEntryStore,
        val historyRepository: ExportHistoryRepository,
        val scheduler: ScheduledProfileScheduler,
        val replacementGroups: CapturingSlot<List<ScheduledProfilePendingExport>>,
        val retryGroups: CapturingSlot<List<ScheduledProfilePendingExport>>,
        val exportedDates: CapturingSlot<List<LocalDate>>,
        val exportStarted: CompletableDeferred<Unit>,
        val history: CapturingSlot<ExportHistoryEntry>,
    )
}
