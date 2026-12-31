package com.healthmd.data.clinicsync

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.healthmd.R
import com.healthmd.automation.AutomationReceiver
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportTarget
import com.healthmd.presentation.MainActivity
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.suspendCancellableCoroutine
import java.time.LocalDate
import javax.inject.Inject
import kotlin.coroutines.resume

/**
 * Runs the clinic profile through the app's explicit automation entrypoint, which resolves
 * the profile, restores its frozen settings, re-authorizes clinic access and records history.
 */
class AutomationClinicSyncExportLauncher @Inject constructor(
    @ApplicationContext private val context: Context,
    private val profiles: ExportProfileRepository,
) : ClinicSyncExportLauncher {
    override suspend fun exportClinicProfile(endpoint: String, profileId: String?): ClinicSyncExportResult {
        val profile = clinicSyncProfile(profiles.getProfiles(), endpoint, profileId)
            ?: return ClinicSyncExportResult.PROFILE_MISSING
        val today = LocalDate.now()
        val intent = Intent(context, AutomationReceiver::class.java)
            .setAction(AutomationReceiver.ACTION_EXPORT_RANGE)
            .putExtra(AutomationReceiver.EXTRA_START_DATE, today.minusDays(1).toString())
            .putExtra(AutomationReceiver.EXTRA_END_DATE, today.toString())
            .putExtra(AutomationReceiver.EXTRA_PROFILE, profile.id)
        return suspendCancellableCoroutine { continuation ->
            context.sendOrderedBroadcast(intent, null, object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (continuation.isActive) continuation.resume(clinicSyncResult(resultCode, getResultExtras(false)))
                }
            }, null, Activity.RESULT_CANCELED, null, null)
        }
    }
}

private fun clinicSyncResult(code: Int, extras: Bundle?) = clinicSyncResult(code,
    extras?.getString(AutomationReceiver.EXTRA_FAILURE_REASON),
    extras?.getBoolean(AutomationReceiver.EXTRA_LAB_RESULTS_NOT_SENT) == true)

/** What a refresh did. Missing lab results are never reported as a full send. */
internal fun clinicSyncResult(code: Int, failureReason: String?, labResultsNotSent: Boolean): ClinicSyncExportResult = when {
    failureReason == ExportFailureReason.LAB_RESULTS_NONE.name -> ClinicSyncExportResult.NO_LAB_RESULTS
    code != AutomationReceiver.RESULT_SUCCESS -> ClinicSyncExportResult.FAILED
    labResultsNotSent -> ClinicSyncExportResult.SENT_WITHOUT_LABS
    else -> ClinicSyncExportResult.SENT
}

/**
 * The profile a clinic refresh sends (fix spec S3): with a policy, only the managed profile, and
 * only while it still targets the clinic endpoint; a v1 clinic (no [managedProfileId]) uses the
 * patient's profile for that endpoint.
 */
internal fun clinicSyncProfile(
    profiles: List<com.healthmd.domain.model.ExportProfile>,
    endpoint: String,
    managedProfileId: String?,
): com.healthmd.domain.model.ExportProfile? = if (managedProfileId != null) {
    profiles.firstOrNull { it.id == managedProfileId && it.target == ExportTarget.API_ENDPOINT && it.apiEndpointUrl == endpoint }
} else {
    profiles.firstOrNull { it.target == ExportTarget.API_ENDPOINT && it.apiEndpointUrl == endpoint }
}

class AndroidClinicSyncNotifier @Inject constructor(
    @ApplicationContext private val context: Context,
) : ClinicSyncNotifier {
    override fun canPostNotifications(): Boolean {
        val permitted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        return permitted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    override fun postRequest(wakeId: String, clinicName: String?) {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(MainActivity.EXTRA_CLINIC_SYNC_WAKE_ID, wakeId)
        val tap = PendingIntent.getActivity(context, REQUEST_NOTIFICATION_ID, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        if (clinicName == null) {
            post(REQUEST_NOTIFICATION_ID, null, context.getString(R.string.clinic_sync_request_body), tap)
        } else {
            post(REQUEST_NOTIFICATION_ID, context.getString(R.string.clinic_connection_notify_request_title, clinicName),
                context.getString(R.string.clinic_connection_notify_request_body), tap)
        }
    }

    override fun postResult(result: ClinicSyncExportResult, clinicName: String?) {
        NotificationManagerCompat.from(context).cancel(REQUEST_NOTIFICATION_ID)
        if (clinicName == null) {
            val body = when (result) {
                ClinicSyncExportResult.SENT -> R.string.clinic_sync_result_sent
                ClinicSyncExportResult.SENT_WITHOUT_LABS -> R.string.clinic_connection_labs_not_sent
                ClinicSyncExportResult.NO_LAB_RESULTS -> R.string.clinic_connection_labs_none
                ClinicSyncExportResult.FAILED -> R.string.clinic_sync_result_failed
                ClinicSyncExportResult.PROFILE_MISSING -> R.string.clinic_sync_result_profile_missing
            }
            post(RESULT_NOTIFICATION_ID, null, context.getString(body), null)
            return
        }
        val (title, body) = when (result) {
            ClinicSyncExportResult.SENT -> R.string.clinic_connection_notify_sent_title to R.string.clinic_connection_notify_sent_body
            ClinicSyncExportResult.SENT_WITHOUT_LABS ->
                R.string.clinic_connection_notify_sent_title to R.string.clinic_connection_notify_labs_not_sent_body
            ClinicSyncExportResult.NO_LAB_RESULTS ->
                R.string.clinic_connection_notify_labs_none_title to R.string.clinic_connection_labs_none
            else -> R.string.clinic_connection_notify_failed_title to R.string.clinic_connection_notify_failed_body
        }
        post(RESULT_NOTIFICATION_ID, context.getString(title, clinicName), context.getString(body), openApp())
    }

    override fun postEnded(clinicName: String) {
        post(ENDED_NOTIFICATION_ID, context.getString(R.string.clinic_connection_notify_ended_title, clinicName),
            context.getString(R.string.clinic_connection_notify_ended_body), openApp())
    }

    /** Lock-screen safe (S11): neither the clinic nor any data type is named. */
    override fun postNewRequest() {
        post(NEW_REQUEST_NOTIFICATION_ID, null, context.getString(R.string.clinic_connection_notify_new_request), openApp())
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(context, RESULT_NOTIFICATION_ID,
        Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(MainActivity.EXTRA_OPEN_CLINIC_ACCESS, true),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun post(id: Int, title: String?, body: String, tap: PendingIntent?) {
        if (!canPostNotifications()) return
        ensureChannel(context)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle(title ?: context.getString(R.string.app_name))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .apply { tap?.let { setContentIntent(it) } }
            // A notification naming the clinic shows only plain "Health.md" text on the lock
            // screen (fix spec S11); the full text appears once the phone is unlocked.
            .apply {
                if (title != null) {
                    setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                    setPublicVersion(NotificationCompat.Builder(context, CHANNEL_ID)
                        .setSmallIcon(android.R.drawable.ic_popup_sync)
                        .setContentTitle(context.getString(R.string.app_name))
                        .setContentText(context.getString(R.string.clinic_connection_notify_public_body))
                        .build())
                }
            }
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (_: SecurityException) {
            // Permission revoked between the check and the post; nothing else to do.
        }
    }

    companion object {
        const val CHANNEL_ID = "clinic_sync_requests"
        private const val REQUEST_NOTIFICATION_ID = 41_001
        private const val RESULT_NOTIFICATION_ID = 41_002
        private const val ENDED_NOTIFICATION_ID = 41_003
        private const val NEW_REQUEST_NOTIFICATION_ID = 41_005
        internal const val BACKGROUND_NOTIFICATION_ID = 41_004

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, context.getString(R.string.clinic_sync_channel_name),
                    NotificationManager.IMPORTANCE_HIGH),
            )
        }
    }
}

/** Android-only background refresh: a ring runs one expedited WorkManager job, nothing else. */
class WorkManagerClinicBackgroundSyncScheduler @Inject constructor(
    @ApplicationContext private val context: Context,
) : ClinicBackgroundSyncScheduler {
    override fun schedule(wakeId: String) {
        val request = androidx.work.OneTimeWorkRequestBuilder<ClinicBackgroundSyncWorker>()
            .setInputData(androidx.work.workDataOf(ClinicBackgroundSyncWorker.KEY_WAKE_ID to wakeId))
            .setExpedited(androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        // Dedupe like the wake service: a second ring while one send runs is dropped.
        androidx.work.WorkManager.getInstance(context)
            .enqueueUniqueWork(ClinicBackgroundSyncWorker.WORK_NAME, androidx.work.ExistingWorkPolicy.KEEP, request)
    }
}

@androidx.hilt.work.HiltWorker
class ClinicBackgroundSyncWorker @dagger.assisted.AssistedInject constructor(
    @dagger.assisted.Assisted context: Context,
    @dagger.assisted.Assisted parameters: androidx.work.WorkerParameters,
    private val doorbell: ClinicSyncDoorbellManager,
) : androidx.work.CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val wakeId = inputData.getString(KEY_WAKE_ID) ?: return Result.failure()
        doorbell.runBackgroundSync(wakeId)
        return Result.success()
    }

    override suspend fun getForegroundInfo(): androidx.work.ForegroundInfo {
        AndroidClinicSyncNotifier.ensureChannel(applicationContext)
        val notification = NotificationCompat.Builder(applicationContext, AndroidClinicSyncNotifier.CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle(applicationContext.getString(R.string.clinic_connection_sync_sending_title))
            .setOngoing(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            androidx.work.ForegroundInfo(AndroidClinicSyncNotifier.BACKGROUND_NOTIFICATION_ID, notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            androidx.work.ForegroundInfo(AndroidClinicSyncNotifier.BACKGROUND_NOTIFICATION_ID, notification)
        }
    }

    companion object {
        const val KEY_WAKE_ID = "wakeId"
        const val WORK_NAME = "clinic-background-sync"
    }
}
