package com.healthmd.data.scheduler

import android.app.Notification
import android.content.Context
import java.util.UUID

/** Native presentation for a scheduled profile. The Worker retains foreground admission. */
interface ScheduledProfileWorkerNotifications {
    fun foreground(context: Context, workId: UUID, notificationId: Int): Notification
    fun progress(context: Context, workId: UUID): (Int, Int, String) -> Unit
    fun failure(context: Context, workId: UUID, profileName: String)
}
