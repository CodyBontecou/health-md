package com.healthmd.data.scheduler

import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.await
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import timber.log.Timber

internal const val SCHEDULED_PROFILE_EXPORT_WORK_TAG = "scheduled_profile_export"

internal fun scheduledProfileExportWorkName(profileId: String) = "profile-export-$profileId"

/** Deliver the saved profile generation using the scheduler's existing mutation mutex. */
internal suspend fun dispatchScheduledProfileAlarm(
    mutex: Mutex,
    entryStore: ScheduledProfileEntryStore,
    workManager: WorkManager,
    profileId: String,
    recoveryGeneration: Long,
) {
    mutex.withLock {
        Timber.i("Profile schedule alarm delivered profileId=%s", profileId)
        val entry = entryStore.entry(profileId)
        if (entry == null) {
            Timber.w("Profile schedule alarm unknown entry profileId=%s", profileId)
            return@withLock
        }
        if (!entry.isEnabled) {
            Timber.i("Profile schedule alarm entry disabled profileId=%s", profileId)
            return@withLock
        }
        // A delivered alarm/fallback may already be waiting on this mutex when discarded.
        if (entry.recoveryGeneration != recoveryGeneration) return@withLock
        enqueueExportWork(workManager, entry)
    }
}

private suspend fun enqueueExportWork(workManager: WorkManager, entry: ScheduledProfileEntry) {
    val constraints = Constraints.Builder().apply {
        // Conservative: run when any network exists; folder exports tolerate none but API needs it.
        setRequiredNetworkType(NetworkType.CONNECTED)
    }.build()
    val request = OneTimeWorkRequestBuilder<ScheduledProfileExportWorker>()
        .setInputData(
            workDataOf(
                ScheduledProfileExportWorker.INPUT_PROFILE_ID to entry.profileId,
                ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION to entry.recoveryGeneration,
            ),
        )
        .setConstraints(constraints)
        .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.MINUTES)
        .addTag(SCHEDULED_PROFILE_EXPORT_WORK_TAG)
        .setExpedited(
            androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST,
        )
    workManager.enqueueUniqueWork(
        scheduledProfileExportWorkName(entry.profileId),
        ExistingWorkPolicy.KEEP,
        request.build(),
    ).await()
}
