package com.healthmd.data.scheduler

import android.app.Application
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.impl.WorkDatabase
import androidx.work.impl.WorkManagerImpl
import androidx.work.impl.background.systemjob.SystemJobScheduler
import androidx.work.impl.background.systemjob.SystemJobService
import androidx.work.impl.model.Dependency
import androidx.work.impl.model.SystemIdInfo
import androidx.work.impl.model.WorkSpec
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.truth.Truth.assertThat
import io.mockk.every
import io.mockk.mockk
import java.util.concurrent.TimeUnit
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Exercises the pinned WorkManager startup code with explicit synthetic scheduler snapshots. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ScheduledProfileRetainedReconciliationTest {
    private enum class Snapshot { RETAINED_VISIBLE, BOTH_VISIBLE, EMPTY, UNAVAILABLE }

    @Test
    fun `visible retained job with no missing mapping keeps its scheduled marker`() {
        fixture(mappedTrigger = false, visibility = Snapshot.RETAINED_VISIBLE) { database, context, _ ->
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isFalse()
            assertRetained(database, scheduledAt = scheduled)
        }
    }

    @Test
    fun `missing retained job resets its marker without changing id generation or attempt`() {
        fixture(mappedTrigger = false, visibility = Snapshot.EMPTY) { database, context, _ ->
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isTrue()
            assertRetained(database, scheduledAt = -1)
        }
    }

    @Test
    fun `finished trigger absent from scheduler leaves a mapping that resets the retained marker`() {
        fixture(mappedTrigger = true, visibility = Snapshot.RETAINED_VISIBLE) { database, context, _ ->
            SystemJobScheduler(context, database, Configuration.Builder().build()).cancel(triggerId)
            assertThat(database.systemIdInfoDao().getSystemIdInfo(triggerId, 0)?.systemId).isEqualTo(0)
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isTrue()
            assertRetained(database, scheduledAt = -1)
            assertThat(database.workSpecDao().getWorkSpec(triggerId)?.scheduleRequestedAt).isEqualTo(-1L)
        }
    }

    @Test
    fun `cancelling a visible finished trigger clears its mapping and keeps the retained marker`() {
        fixture(mappedTrigger = true, visibility = Snapshot.BOTH_VISIBLE) { database, context, _ ->
            SystemJobScheduler(context, database, Configuration.Builder().build()).cancel(triggerId)
            assertThat(database.systemIdInfoDao().getSystemIdInfo(triggerId, 0)).isNull()
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isFalse()
            assertRetained(database, scheduledAt = scheduled)
        }
    }

    @Test
    fun `stock prune removes completed trigger mapping while retaining retry generation and schedule`() {
        fixture(mappedTrigger = true, visibility = Snapshot.RETAINED_VISIBLE) { database, context, manager ->
            SystemJobScheduler(context, database, Configuration.Builder().build()).cancel(triggerId)
            assertThat(database.systemIdInfoDao().getSystemIdInfo(triggerId, 0)).isNotNull()
            val retry = requireNotNull(database.workSpecDao().getWorkSpec(retainedId))

            manager.pruneWork().result.get(10, TimeUnit.SECONDS)

            assertThat(database.workSpecDao().getWorkSpec(triggerId)).isNull()
            assertThat(database.systemIdInfoDao().getWorkSpecIds()).containsExactly(retainedId)
            assertThat(database.workSpecDao().getWorkSpec(retainedId)).isEqualTo(retry)
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isFalse()
            assertRetained(database, scheduledAt = scheduled)
        }
    }

    @Test
    fun `stock prune keeps a completed trigger with unfinished dependent work`() {
        fixture(mappedTrigger = true, visibility = Snapshot.RETAINED_VISIBLE) { database, context, manager ->
            database.workSpecDao().insertWorkSpec(
                WorkSpec(dependentId, ScheduledProfileExportWorker::class.java.name).apply {
                    state = WorkInfo.State.BLOCKED
                },
            )
            database.dependencyDao().insertDependency(Dependency(dependentId, triggerId))

            manager.pruneWork().result.get(10, TimeUnit.SECONDS)

            assertThat(database.workSpecDao().getWorkSpec(triggerId)?.state).isEqualTo(WorkInfo.State.SUCCEEDED)
            assertThat(database.workSpecDao().getWorkSpec(dependentId)?.state).isEqualTo(WorkInfo.State.BLOCKED)
            assertThat(database.systemIdInfoDao().getWorkSpecIds()).containsExactly(retainedId, triggerId)
            assertRetained(database, scheduledAt = scheduled)
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isTrue()
            assertRetained(database, scheduledAt = -1)
        }
    }

    @Test
    fun `unavailable scheduler snapshot resets the retained marker`() {
        fixture(mappedTrigger = false, visibility = Snapshot.UNAVAILABLE) { database, context, _ ->
            assertThat(SystemJobScheduler.reconcileJobs(context, database)).isTrue()
            assertRetained(database, scheduledAt = -1)
        }
    }

    private fun fixture(
        mappedTrigger: Boolean,
        visibility: Snapshot,
        test: (WorkDatabase, Context, WorkManager) -> Unit,
    ) {
        val application = ApplicationProvider.getApplicationContext<Context>()
        WorkManagerTestInitHelper.initializeTestWorkManager(
            application, Configuration.Builder().setExecutor(SynchronousExecutor()).build(),
        )
        try {
            val manager = WorkManager.getInstance(application) as WorkManagerImpl
            val database = manager.workDatabase
            database.workSpecDao().insertWorkSpec(
                WorkSpec(retainedId, ScheduledProfileExportWorker::class.java.name).apply {
                    runAttemptCount = 1
                    lastEnqueueTime = enqueuedAt
                    scheduleRequestedAt = scheduled
                },
            )
            database.systemIdInfoDao().insertSystemIdInfo(SystemIdInfo(retainedId, 0, 2))
            if (mappedTrigger) {
                database.workSpecDao().insertWorkSpec(
                    WorkSpec(triggerId, ScheduledProfileTriggerWorker::class.java.name).apply {
                        state = WorkInfo.State.SUCCEEDED
                        scheduleRequestedAt = scheduled
                    },
                )
                database.systemIdInfoDao().insertSystemIdInfo(SystemIdInfo(triggerId, 0, 0))
            }
            val jobs = mutableListOf<JobInfo>()
            if (visibility == Snapshot.RETAINED_VISIBLE || visibility == Snapshot.BOTH_VISIBLE) {
                jobs.add(job(application, workId = retainedId, jobId = 2))
            }
            if (visibility == Snapshot.BOTH_VISIBLE) {
                jobs.add(job(application, workId = triggerId, jobId = 0))
            }
            val namespaced = mockk<JobScheduler> {
                every { allPendingJobs } answers {
                    check(visibility != Snapshot.UNAVAILABLE) { "synthetic scheduler read failure" }
                    jobs.toList()
                }
                every { cancel(0) } answers { jobs.removeAll { it.id == 0 } }
            }
            val scheduler = mockk<JobScheduler> {
                every { forNamespace("androidx.work.systemjobscheduler") } returns namespaced
            }
            val context = mockk<Context> {
                every { applicationContext } returns application
                every { getSystemService(Context.JOB_SCHEDULER_SERVICE) } returns scheduler
                every { packageName } returns application.packageName
            }
            test(database, context, manager)
        } finally {
            WorkManagerTestInitHelper.closeWorkDatabase()
        }
    }

    private fun job(context: Context, workId: String, jobId: Int): JobInfo {
        val extras = PersistableBundle().apply {
            putString("EXTRA_WORK_SPEC_ID", workId)
            putInt("EXTRA_WORK_SPEC_GENERATION", 0)
            putBoolean("EXTRA_IS_PERIODIC", false)
        }
        return JobInfo.Builder(jobId, ComponentName(context, SystemJobService::class.java))
            .setMinimumLatency(1_800_000)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setExtras(extras)
            .build()
    }

    private fun assertRetained(database: WorkDatabase, scheduledAt: Long) {
        val retained = requireNotNull(database.workSpecDao().getWorkSpec(retainedId))
        assertThat(retained.scheduleRequestedAt).isEqualTo(scheduledAt)
        assertThat(retained.lastEnqueueTime).isEqualTo(enqueuedAt)
        assertThat(retained.runAttemptCount).isEqualTo(1)
        assertThat(retained.generation).isEqualTo(0)
        assertThat(retained.state).isEqualTo(WorkInfo.State.ENQUEUED)
        assertThat(database.systemIdInfoDao().getSystemIdInfo(retainedId, 0)?.systemId).isEqualTo(2)
    }

    private companion object {
        const val retainedId = "ac0a0000-0000-4000-8000-000000000002"
        const val triggerId = "ac0a0000-0000-4000-8000-000000000001"
        const val dependentId = "ac0a0000-0000-4000-8000-000000000003"
        const val enqueuedAt = 10_000L
        const val scheduled = 20_000L
    }
}
