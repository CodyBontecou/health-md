package com.healthmd.presentation.archive

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.healthmd.HealthMdApplication
import com.healthmd.R
import com.healthmd.presentation.MainActivity
import timber.log.Timber
import java.time.DayOfWeek
import java.time.Duration
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.temporal.TemporalAdjusters
import java.util.concurrent.TimeUnit

/** Where the reminder is armed; a seam so tests never touch WorkManager. */
interface WeeklyGapReminderScheduler {
    fun schedule(delayMillis: Long, gapCount: Int)
    fun cancel()
}

/**
 * The weekly Archive reminder, a port of Apple `WeeklyGapNotification`. It counts only the seven
 * days before today, carries no health values, never asks for notification permission, and each
 * refresh replaces the pending copy so reminders cannot stack.
 */
object WeeklyGapReminder {
    const val WORK_NAME = "weekly-gap-reminder"
    internal const val KEY_GAP_COUNT = "gap_count"
    private const val NOTIFICATION_ID = 0x6a9
    private const val HOUR = 9
    private const val DAYS = 7

    /** The seven days the reminder counts: the week before [today], newest first. */
    fun weekBefore(today: LocalDate): List<LocalDate> = (1L..DAYS.toLong()).map { today.minusDays(it) }

    /** The missing days among [weekBefore] (Apple `weeklyGapCount`). */
    fun gapDays(today: LocalDate, isGap: (LocalDate) -> Boolean): List<LocalDate> =
        weekBefore(today).filter(isGap)

    /**
     * The range Export now opens on: oldest to newest gap among the week before [today], or null
     * when none is left (Apple `backfillRange`).
     */
    fun backfillRange(today: LocalDate, isGap: (LocalDate) -> Boolean): Pair<LocalDate, LocalDate>? {
        val gaps = gapDays(today, isGap)
        val oldest = gaps.minOrNull() ?: return null
        return oldest to gaps.max()
    }

    /** The next Sunday 09:00 local time strictly after [now]. */
    fun nextFire(now: ZonedDateTime): ZonedDateTime {
        val thisSunday = now.toLocalDate().with(TemporalAdjusters.nextOrSame(DayOfWeek.SUNDAY))
            .atTime(HOUR, 0).atZone(now.zone)
        return if (thisSunday.isAfter(now)) thisSunday else thisSunday.plusWeeks(1)
    }

    /** Cancels any pending reminder, then arms one for Sunday when [gapCount] is above zero. */
    fun refresh(gapCount: Int, now: ZonedDateTime, scheduler: WeeklyGapReminderScheduler) {
        scheduler.cancel()
        if (gapCount <= 0) return
        scheduler.schedule(Duration.between(now, nextFire(now)).toMillis(), gapCount)
    }

    fun body(context: Context, gapCount: Int): String =
        context.resources.getQuantityString(R.plurals.weekly_gap_reminder_body, gapCount, gapCount)

    /** Posts only when notifications are already allowed; it never asks. */
    internal fun post(context: Context, gapCount: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val open = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            Intent(context, MainActivity::class.java)
                .putExtra(MainActivity.EXTRA_WEEKLY_GAP_BACKFILL, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val text = body(context, gapCount)
        val notification = NotificationCompat.Builder(context, HealthMdApplication.EXPORT_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification) }
    }
}

class WorkManagerWeeklyGapReminders(private val context: Context) : WeeklyGapReminderScheduler {
    // A reminder must never break the Archive.
    override fun schedule(delayMillis: Long, gapCount: Int) {
        runCatching {
            val request = OneTimeWorkRequestBuilder<WeeklyGapReminderWorker>()
                .setInitialDelay(delayMillis, TimeUnit.MILLISECONDS)
                .setInputData(workDataOf(WeeklyGapReminder.KEY_GAP_COUNT to gapCount))
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(WeeklyGapReminder.WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }.onFailure { Timber.w(it, "Weekly gap reminder not scheduled") }
    }

    override fun cancel() {
        runCatching { WorkManager.getInstance(context).cancelUniqueWork(WeeklyGapReminder.WORK_NAME) }
            .onFailure { Timber.w(it, "Weekly gap reminder not cancelled") }
    }
}

class WeeklyGapReminderWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result {
        val count = inputData.getInt(WeeklyGapReminder.KEY_GAP_COUNT, 0)
        if (count > 0) WeeklyGapReminder.post(applicationContext, count)
        return Result.success()
    }
}
