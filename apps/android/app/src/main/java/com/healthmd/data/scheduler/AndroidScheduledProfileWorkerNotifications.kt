package com.healthmd.data.scheduler

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.healthmd.HealthMdApplication
import com.healthmd.R
import com.healthmd.diagnostics.DiagnosticEventID
import com.healthmd.diagnostics.DiagnosticField
import com.healthmd.diagnostics.DiagnosticValue
import com.healthmd.diagnostics.Diagnostics
import com.healthmd.presentation.MainActivity
import com.healthmd.presentation.navigation.NavDestination
import java.util.UUID

internal object AndroidScheduledProfileWorkerNotifications : ScheduledProfileWorkerNotifications {
    override fun foreground(context: Context, workId: UUID, notificationId: Int): Notification =
        ScheduledExportProgressNotification.build(context, workId, notificationId)

    override fun progress(context: Context, workId: UUID): (Int, Int, String) -> Unit =
        ScheduledExportProgressNotification.updater(context, workId)

    override fun failure(context: Context, workId: UUID, profileName: String) {
        runCatching {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        HealthMdApplication.EXPORT_CHANNEL_ID,
                        context.getString(R.string.export_progress_title),
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ),
                )
            }
            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(MainActivity.EXTRA_START_ROUTE, NavDestination.SCHEDULE.route)
            }
            val contentIntent = PendingIntent.getActivity(
                context,
                NOTIFICATION_REQUEST_CODE,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(
                context,
                HealthMdApplication.EXPORT_CHANNEL_ID,
            )
                .setSmallIcon(android.R.drawable.ic_menu_save)
                .setContentTitle(
                    context.getString(R.string.export_notification_title_failed),
                )
                .setContentText(profileName)
                .setAutoCancel(true)
                .setContentIntent(contentIntent)
                .build()
            manager.notify(NOTIFICATION_REQUEST_CODE, notification)
            Diagnostics.record(DiagnosticEventID.NOTIFICATION_REQUESTED, mapOf(DiagnosticField.OPERATION_ID to DiagnosticValue.Text(workId.toString())))
        }.onFailure { error ->
            Diagnostics.record(
                DiagnosticEventID.NOTIFICATION_FAILED,
                Diagnostics.errorFields(error) + (DiagnosticField.OPERATION_ID to DiagnosticValue.Text(workId.toString())),
            )
        }
    }

    private const val NOTIFICATION_REQUEST_CODE = 6_100
}
