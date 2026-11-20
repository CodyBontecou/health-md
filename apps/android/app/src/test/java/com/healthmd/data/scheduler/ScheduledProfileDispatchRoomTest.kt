package com.healthmd.data.scheduler

import android.app.Application
import android.content.Context
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import androidx.work.BackoffPolicy
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.WorkManagerImpl
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ExportTarget
import com.healthmd.di.AppModule
import dagger.Lazy
import io.mockk.mockk
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Real scheduler/WorkManager dispatch state. OS JobScheduler and application startup are out of scope. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ScheduledProfileDispatchRoomTest {
    @get:Rule val scratch = TemporaryFolder()

    @Test
    fun retainedFallbackWorkerAdmitsOneGenerationFencedExportInWorkManagerRoom(): Unit = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertThat(context.javaClass).isEqualTo(Application::class.java)
        val scope = SupervisorJob()
        val preferences = PreferenceDataStoreFactory.create(scope = CoroutineScope(scope + Dispatchers.IO)) {
            scratch.root.resolve("dispatch.preferences_pb")
        }
        val profiles = ExportProfileRepository(preferences, context)
        val entries = ScheduledProfileEntryStore(preferences, context)
        val settings = SettingsRepositoryImpl(preferences, context)
        val archived = requireNotNull(javaClass.getResourceAsStream("/android-v4-frozen-scheduled-dispatch-settings.json"))
            .use { it.readBytes() }
        assertThat(archived.size).isEqualTo(7073)
        assertThat(sha256Hex(archived)).isEqualTo("3aa7ab797a30416d1910886f3e792a5ec581b42ed53fa719f97e68aedef8355b")
        val snapshot = archived.decodeToString(throwOnInvalidSequence = true)
        assertThat(AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshot))).isEqualTo(snapshot)
        val saved = profiles.add("Frozen scheduler dispatch", snapshot, ExportTarget.DEVICE_FOLDER,
            folderUri = "content://invalid.synthetic.dispatch/tree/unused")
        val entry = ScheduledProfileEntry(profileId = saved.id, isEnabled = true,
            anchorEpochDay = LocalDate.parse("2026-03-16").toEpochDay(), zoneId = "UTC",
            cadenceUnit = ScheduledProfileCadenceUnit.MONTH, cadenceValue = 365, recoveryGeneration = 7L)
        assertThat(entries.upsert(entry)).isTrue()
        val triggers = AtomicInteger()
        val exportStarts = AtomicInteger()
        lateinit var scheduler: ScheduledProfileScheduler
        val factory = object : WorkerFactory() {
            override fun createWorker(appContext: Context, workerClassName: String,
                workerParameters: WorkerParameters): ListenableWorker? = when (workerClassName) {
                ScheduledProfileTriggerWorker::class.java.name -> {
                    triggers.incrementAndGet()
                    assertThat(workerParameters.inputData.getString(ScheduledProfileTriggerWorker.INPUT_PROFILE_ID)).isEqualTo(saved.id)
                    assertThat(workerParameters.inputData.getLong(ScheduledProfileTriggerWorker.INPUT_RECOVERY_GENERATION, -1L)).isEqualTo(7L)
                    ScheduledProfileTriggerWorker(appContext, workerParameters,
                        AppModule.provideProfileAlarmDelivery(Lazy { scheduler }))
                }
                ScheduledProfileExportWorker::class.java.name -> {
                    exportStarts.incrementAndGet()
                    error("Export constraints were not released by this dispatch-only harness")
                }
                else -> error("Unexpected worker in the isolated dispatch database: $workerClassName")
            }
        }
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder()
            .setExecutor(SynchronousExecutor()).setWorkerFactory(factory).build())
        try {
            val manager = WorkManager.getInstance(context)
            val database = (manager as WorkManagerImpl).workDatabase
            scheduler = ScheduledProfileScheduler(context, manager, entries, profiles, settings, mockk<ExportScheduler>())
            fun work(uniqueName: String): List<WorkInfo> =
                manager.getWorkInfosForUniqueWork(uniqueName).get(10, TimeUnit.SECONDS)
            val exportName = ScheduledProfileScheduler.exportWorkName(saved.id)
            val fallbackName = ScheduledProfileScheduler.fallbackName(saved.id)

            scheduler.handleAlarm(saved.id, recoveryGeneration = 6L)
            assertThat(work(exportName)).isEmpty()
            scheduler.reconcileEntry(saved.id)
            val fallback = work(fallbackName).single()
            assertThat(fallback.state).isEqualTo(WorkInfo.State.ENQUEUED)
            assertThat(fallback.tags).contains(ScheduledProfileScheduler.fallbackGenerationTag(saved.id, 7L))
            assertThat(work(exportName)).isEmpty()
            assertThat(triggers.get()).isEqualTo(0)

            // Time control only. Do not grant the export row its CONNECTED constraint.
            requireNotNull(WorkManagerTestInitHelper.getTestDriver(context)).setInitialDelayMet(fallback.id)
            withTimeout(15_000) {
                manager.getWorkInfoByIdFlow(fallback.id).first { it?.state?.isFinished == true }
            }
            assertThat(work(fallbackName).single().state).isEqualTo(WorkInfo.State.SUCCEEDED)
            assertThat(triggers.get()).isEqualTo(1)
            val export = work(exportName).single()
            assertThat(export.state).isEqualTo(WorkInfo.State.ENQUEUED)
            val spec = requireNotNull(database.workSpecDao().getWorkSpec(export.id.toString()))
            assertThat(spec.workerClassName).isEqualTo(ScheduledProfileExportWorker::class.java.name)
            assertThat(spec.input.keyValueMap.keys).containsExactly(
                ScheduledProfileExportWorker.INPUT_PROFILE_ID, ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION)
            assertThat(spec.input.getString(ScheduledProfileExportWorker.INPUT_PROFILE_ID)).isEqualTo(saved.id)
            assertThat(spec.input.getLong(ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION, -1L)).isEqualTo(7L)
            assertThat(spec.expedited).isTrue()
            assertThat(spec.outOfQuotaPolicy).isEqualTo(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            assertThat(spec.constraints.requiredNetworkType).isEqualTo(NetworkType.CONNECTED)
            assertThat(spec.backoffPolicy).isEqualTo(BackoffPolicy.EXPONENTIAL)
            assertThat(spec.backoffDelayDuration).isEqualTo(TimeUnit.MINUTES.toMillis(30))
            assertThat(export.runAttemptCount).isEqualTo(0)

            scheduler.handleAlarm(saved.id, recoveryGeneration = 7L)
            scheduler.handleAlarm(saved.id, recoveryGeneration = 6L)
            assertThat(work(exportName).map(WorkInfo::id)).containsExactly(export.id)
            assertThat(work(fallbackName).map(WorkInfo::id)).containsExactly(fallback.id)
            assertThat(entries.entry(saved.id)).isEqualTo(entry)
            assertThat(profiles.profileById(saved.id)?.settingsSnapshotJson).isEqualTo(snapshot)
            assertThat(exportStarts.get()).isEqualTo(0)
        } finally {
            scope.cancelAndJoin()
            WorkManagerTestInitHelper.closeWorkDatabase()
        }
    }
}
