package com.healthmd.data.scheduler

import android.content.Context
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.TestDriver
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.truth.Truth.assertThat
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.SettingsRepository
import dagger.Lazy
import io.mockk.coEvery
import io.mockk.mockk
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Queue and Skip against a real WorkManager database. The export worker is replaced by one that
 * finishes on demand; the scheduler, entry store and policy store are the production ones.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ScheduledProfileRunOverlapWorkManagerTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private val dataStoreScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val exports = CopyOnWriteArrayList<ControlledExport>()
    private lateinit var workManager: WorkManager
    private lateinit var driver: TestDriver
    private lateinit var entryStore: ScheduledProfileEntryStore
    private lateinit var policies: ProfileRunOverlapPolicyStore
    private lateinit var scheduler: ScheduledProfileScheduler

    private class ControlledExport(context: Context, params: WorkerParameters) : ListenableWorker(context, params) {
        val result: SettableFuture<Result> = SettableFuture.create()
        override fun startWork(): ListenableFuture<Result> = result
    }

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val factory = object : WorkerFactory() {
            override fun createWorker(
                appContext: Context,
                workerClassName: String,
                workerParameters: WorkerParameters,
            ): ListenableWorker? = when (workerClassName) {
                ScheduledProfileExportWorker::class.java.name ->
                    ControlledExport(appContext, workerParameters).also { exports += it }
                ScheduledProfileTriggerWorker::class.java.name ->
                    ScheduledProfileTriggerWorker(appContext, workerParameters, Lazy { scheduler })
                ScheduledProfileReconcileWorker::class.java.name ->
                    ScheduledProfileReconcileWorker(appContext, workerParameters, Lazy { scheduler })
                else -> null
            }
        }
        WorkManagerTestInitHelper.initializeTestWorkManager(
            context,
            Configuration.Builder().setExecutor(SynchronousExecutor()).setWorkerFactory(factory).build(),
        )
        workManager = WorkManager.getInstance(context)
        driver = requireNotNull(WorkManagerTestInitHelper.getTestDriver(context))

        val file = temporaryFolder.newFolder().resolve("overlap.preferences_pb")
        val dataStore = PreferenceDataStoreFactory.create(scope = dataStoreScope) { file }
        entryStore = ScheduledProfileEntryStore(dataStore, context)
        policies = ProfileRunOverlapPolicyStore(dataStore)
        val profile = ExportProfile(
            id = PROFILE_ID,
            name = "Alpha",
            settingsSnapshotJson = "{}",
            target = ExportTarget.DEVICE_FOLDER,
            createdAtEpochMillis = 0L,
            updatedAtEpochMillis = 0L,
        )
        scheduler = ScheduledProfileScheduler(
            context = context,
            workManager = workManager,
            entryStore = entryStore,
            profileRepository = mockk<ExportProfileRepository> {
                coEvery { getProfiles() } returns listOf(profile)
                coEvery { getActiveProfile() } returns profile
            },
            legacySettings = mockk<SettingsRepository> {
                coEvery { getExportSettings() } returns ExportSettings(scheduleEnabled = false)
            },
            legacyScheduler = mockk(relaxed = true),
            overlapPolicies = policies,
        )
    }

    @After
    fun tearDown() = dataStoreScope.cancel()

    @Test
    fun `queue runs the second occurrence after the first`() = runBlocking<Unit> {
        occurrenceDue(daysAgo = 2)
        val first = startOnlyEnqueuedExport()

        occurrenceDue(daysAgo = 1)

        assertThat(states()).containsExactly(WorkInfo.State.RUNNING, WorkInfo.State.BLOCKED)
        assertThat(exports).hasSize(1)
        assertThat(scheduler.hasQueuedExport(PROFILE_ID)).isTrue()

        first.result.set(ListenableWorker.Result.success())
        awaitState(first.id, WorkInfo.State.SUCCEEDED)
        val second = startOnlyEnqueuedExport()

        assertThat(second.id).isNotEqualTo(first.id)
        assertThat(second.inputData.getString(ScheduledProfileExportWorker.INPUT_PROFILE_ID)).isEqualTo(PROFILE_ID)
        assertThat(scheduler.hasQueuedExport(PROFILE_ID)).isFalse()
    }

    @Test
    fun `repeated occurrences leave at most one waiting run`() = runBlocking<Unit> {
        occurrenceDue(daysAgo = 3)
        val first = startOnlyEnqueuedExport()

        occurrenceDue(daysAgo = 2)
        occurrenceDue(daysAgo = 1)
        occurrenceDue(daysAgo = 0)

        assertThat(states()).containsExactly(WorkInfo.State.RUNNING, WorkInfo.State.BLOCKED)

        // Once the waiting run starts, a later occurrence can wait behind it in turn.
        first.result.set(ListenableWorker.Result.success())
        awaitState(first.id, WorkInfo.State.SUCCEEDED)
        startOnlyEnqueuedExport()
        occurrenceDue(daysAgo = 0)
        assertThat(states().count { !it.isFinished }).isEqualTo(2)
    }

    @Test
    fun `skip drops the overlapping occurrence and the next one picks up its days`() = runBlocking<Unit> {
        policies.setPolicy(PROFILE_ID, ProfileRunOverlapPolicy.SKIP)
        occurrenceDue(daysAgo = 2)
        val first = startOnlyEnqueuedExport()
        val firstOccurrence = latestOccurrenceMillis()

        occurrenceDue(daysAgo = 1)

        assertThat(states()).containsExactly(WorkInfo.State.RUNNING)
        entryStore.recordSuccess(PROFILE_ID, firstOccurrence)
        first.result.set(ListenableWorker.Result.success())
        awaitState(first.id, WorkInfo.State.SUCCEEDED)
        assertThat(states().filterNot { it.isFinished }).isEmpty()

        // The skipped boundary was never recorded as done, so its day is still due.
        val skipped = LocalDate.now(ZoneOffset.UTC).minusDays(2)
        val due = ScheduledProfileOccurrenceMath.dueOccurrence(entry(), System.currentTimeMillis())
        assertThat(requireNotNull(due).exportDates).contains(skipped)
        scheduler.handleAlarm(PROFILE_ID)
        assertThat(startOnlyEnqueuedExport().id).isNotEqualTo(first.id)
    }

    @Test
    fun `a run queued behind work that already covered it has nothing due`() = runBlocking<Unit> {
        occurrenceDue(daysAgo = 2)
        startOnlyEnqueuedExport()
        occurrenceDue(daysAgo = 1)

        entryStore.recordSuccess(PROFILE_ID, latestOccurrenceMillis())

        assertThat(ScheduledProfileOccurrenceMath.dueOccurrence(entry(), System.currentTimeMillis())).isNull()
    }

    @Test
    fun `retry backoff does not start duplicates`() = runBlocking<Unit> {
        occurrenceDue(daysAgo = 2)
        val first = startOnlyEnqueuedExport()
        // The fallback trigger delivers the occurrence the exact alarm already admitted.
        scheduler.handleAlarm(PROFILE_ID)
        assertThat(states()).containsExactly(WorkInfo.State.RUNNING)

        first.result.set(ListenableWorker.Result.retry())
        awaitState(first.id, WorkInfo.State.ENQUEUED)
        scheduler.handleAlarm(PROFILE_ID)
        assertThat(states()).containsExactly(WorkInfo.State.ENQUEUED)

        occurrenceDue(daysAgo = 1)
        occurrenceDue(daysAgo = 0)
        assertThat(states()).containsExactly(WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED)
        assertThat(exports).hasSize(1)
    }

    @Test
    fun `discard cancels the running and the waiting work`() = runBlocking<Unit> {
        queueSecondOccurrence()

        assertThat(scheduler.discardPendingRecovery(PROFILE_ID)).isTrue()

        assertThat(states()).containsExactly(WorkInfo.State.CANCELLED, WorkInfo.State.CANCELLED)
        assertThat(exports).hasSize(1)
    }

    @Test
    fun `pause cancels the running and the waiting work`() = runBlocking<Unit> {
        queueSecondOccurrence()

        entryStore.update(PROFILE_ID) { it.copy(isEnabled = false) }
        scheduler.reconcile()

        assertThat(states()).containsExactly(WorkInfo.State.CANCELLED, WorkInfo.State.CANCELLED)
    }

    @Test
    fun `delete cancels the running and the waiting work`() = runBlocking<Unit> {
        queueSecondOccurrence()

        scheduler.removeEntry(PROFILE_ID)

        assertThat(states()).containsExactly(WorkInfo.State.CANCELLED, WorkInfo.State.CANCELLED)
    }

    @Test
    fun `the fallback trigger admits its occurrence and arms the next one while the export runs`() =
        runBlocking<Unit> {
            entryStore.upsert(entry(daysAgo = 1))
            scheduler.reconcile()
            val armed = infos(ScheduledProfileScheduler.fallbackName(PROFILE_ID)).single()

            driver.setInitialDelayMet(armed.id)

            awaitUntil("export admitted and next trigger armed") {
                val next = infos(ScheduledProfileScheduler.fallbackName(PROFILE_ID)).filterNot { it.state.isFinished }
                states() == listOf(WorkInfo.State.ENQUEUED) && next.size == 1 && next.single().id != armed.id
            }
            startOnlyEnqueuedExport()
        }

    @Test
    fun `a finished residual is followed by the boundary that came due behind it`() = runBlocking<Unit> {
        for (policy in ProfileRunOverlapPolicy.entries) {
            policies.setPolicy(PROFILE_ID, policy)
            val fireAt = LocalDate.now(ZoneOffset.UTC).minusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            entryStore.delete(PROFILE_ID)
            entryStore.upsert(daily().copy(lastSuccessEpochMillis = fireAt, pendingExports = listOf(residual(fireAt))))
            scheduler.handleAlarm(PROFILE_ID)
            val first = startOnlyEnqueuedExport()

            // Done: the residual is gone, today's boundary is not satisfied yet.
            entryStore.recordSuccess(PROFILE_ID, fireAt, completedPendingID = "residual")
            scheduler.continueExport(PROFILE_ID, 0L, null)
            scheduler.continueExport(PROFILE_ID, 0L, null)
            assertThat(states().count { it == WorkInfo.State.BLOCKED }).isEqualTo(1)
            first.result.set(ListenableWorker.Result.success())
            val second = startOnlyEnqueuedExport()
            assertThat(requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry(), System.currentTimeMillis())).exportDates)
                .containsExactly(LocalDate.now(ZoneOffset.UTC).minusDays(1))

            entryStore.recordSuccess(PROFILE_ID, latestOccurrenceMillis())
            scheduler.continueExport(PROFILE_ID, 0L, null)
            second.result.set(ListenableWorker.Result.success())
            awaitState(second.id, WorkInfo.State.SUCCEEDED)
            assertThat(states().filterNot { it.isFinished }).isEmpty()
        }
    }

    @Test
    fun `a residual that failed for good lets newer days run and does not loop`() = runBlocking<Unit> {
        val fireAt = LocalDate.now(ZoneOffset.UTC).minusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        entryStore.upsert(daily().copy(lastSuccessEpochMillis = fireAt, pendingExports = listOf(residual(fireAt))))
        scheduler.handleAlarm(PROFILE_ID)
        val first = startOnlyEnqueuedExport()

        scheduler.continueExport(PROFILE_ID, 1L, fireAt) // A discarded generation never continues.
        assertThat(states()).containsExactly(WorkInfo.State.RUNNING)
        scheduler.continueExport(PROFILE_ID, 0L, fireAt)
        first.result.set(ListenableWorker.Result.success())
        val second = startOnlyEnqueuedExport()
        assertThat(second.inputData.getLong(ScheduledProfileExportWorker.INPUT_DEFERRED_THROUGH, 0L)).isEqualTo(fireAt)

        entryStore.recordSuccess(PROFILE_ID, latestOccurrenceMillis())
        scheduler.continueExport(PROFILE_ID, 0L, fireAt)
        assertThat(states().count { it == WorkInfo.State.BLOCKED }).isEqualTo(0)
        assertThat(entry().pendingExports.map { it.id }).containsExactly("residual")
    }

    private fun daily() = entry(daysAgo = 5).copy(cadenceValue = 1)

    /** Yesterday's boundary left the day before it unfinished. */
    private fun residual(fireAt: Long) = ScheduledProfilePendingExport(
        id = "residual",
        ownerEpochDays = listOf(LocalDate.now(ZoneOffset.UTC).minusDays(2).toEpochDay()),
        fireAtMillis = fireAt,
        settingsSnapshotJson = "{}",
        target = ExportTarget.DEVICE_FOLDER,
        profileName = "Alpha",
    )

    private suspend fun queueSecondOccurrence() {
        occurrenceDue(daysAgo = 2)
        startOnlyEnqueuedExport()
        occurrenceDue(daysAgo = 1)
        assertThat(states()).containsExactly(WorkInfo.State.RUNNING, WorkInfo.State.BLOCKED)
    }

    /** Weekly cadence anchored [daysAgo] at midnight UTC: moving the anchor stands in for time passing. */
    private fun entry(daysAgo: Long) = ScheduledProfileEntry(
        profileId = PROFILE_ID,
        isEnabled = true,
        anchorEpochDay = LocalDate.now(ZoneOffset.UTC).minusDays(daysAgo).toEpochDay(),
        hour = 0,
        minute = 0,
        cadenceValue = 7,
        zoneId = "UTC",
    )

    private suspend fun occurrenceDue(daysAgo: Long) {
        entryStore.upsert(entry(daysAgo))
        scheduler.handleAlarm(PROFILE_ID)
    }

    private suspend fun entry() = requireNotNull(entryStore.entry(PROFILE_ID))

    private suspend fun latestOccurrenceMillis() = requireNotNull(
        ScheduledProfileOccurrenceMath.latestOccurrence(entry(), System.currentTimeMillis()),
    ).toEpochMilli()

    private fun startOnlyEnqueuedExport(): ControlledExport {
        awaitUntil("one enqueued export") { states().count { it == WorkInfo.State.ENQUEUED } == 1 }
        val id = exportInfos().single { it.state == WorkInfo.State.ENQUEUED }.id
        driver.setAllConstraintsMet(id)
        awaitUntil("export running") { exports.any { it.id == id } }
        awaitState(id, WorkInfo.State.RUNNING)
        return exports.last { it.id == id }
    }

    private fun exportInfos() = infos(ScheduledProfileScheduler.exportWorkName(PROFILE_ID))

    private fun infos(name: String): List<WorkInfo> = workManager.getWorkInfosForUniqueWork(name).get()

    private fun states() = exportInfos().map { it.state }

    private fun awaitState(id: UUID, state: WorkInfo.State) =
        awaitUntil("$state") { workManager.getWorkInfoById(id).get()?.state == state }

    private fun awaitUntil(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (!condition()) {
            check(System.nanoTime() < deadline) { "Timed out waiting for $what; exports=${states()}" }
            Thread.sleep(10)
        }
    }

    private companion object {
        const val PROFILE_ID = "alpha"
    }
}
