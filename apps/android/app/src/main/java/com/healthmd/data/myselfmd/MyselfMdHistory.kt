package com.healthmd.data.myselfmd

import com.healthmd.domain.automationrun.AutomationRun
import java.time.LocalDate
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit

/**
 * "Also send history" (myself.md app API, History backfill): which past days a connection still
 * has to send, and in what order. Mirrors iOS `MyselfMdHistory`.
 *
 * The plan is a contiguous range of owner dates kept on the connection record: `from` (the oldest
 * day the chosen history covers) and `next` (the newest day still to send). Runs send newest
 * first, one day at a time, and move `next` back after each day, so recent data lands first, a run
 * that stops (storage full, signed out, out of background time) resumes where it stopped, and
 * nothing is sent twice on purpose.
 */
object MyselfMdHistory {
    /** History days one run sends at most: scheduled and automation-app runs work in the background. */
    const val BACKGROUND_DAYS_PER_RUN = 31
    const val FOREGROUND_DAYS_PER_RUN = 366

    fun daysPerRun(trigger: AutomationRun.Trigger): Int =
        if (trigger == AutomationRun.Trigger.MANUAL) FOREGROUND_DAYS_PER_RUN else BACKGROUND_DAYS_PER_RUN

    data class Plan(
        /** Oldest owner date the chosen history covers. */
        val from: LocalDate,
        /** Newest owner date still to send; null when nothing is left. */
        val next: LocalDate?,
    )

    /**
     * The history the first run adds: `range` days ending yesterday ("Everything": back to the
     * first Health record). Never older than the first record (older days are empty) or the plan's
     * `backfill.earliest_date`. Null when the range is None, or Everything without a known first record.
     */
    fun plan(
        range: MyselfMdHistoryRange,
        today: LocalDate,
        firstRecordDate: LocalDate?,
        serverEarliestDate: String?,
    ): Plan? {
        val yesterday = today.minusDays(1)
        val lookback = range.lookbackDays
        var from = when {
            lookback == 0 -> return null
            lookback != null -> yesterday.minusDays((lookback - 1).toLong())
            else -> firstRecordDate ?: return null
        }
        if (firstRecordDate != null && firstRecordDate > from) from = firstRecordDate
        parseOwnerDate(serverEarliestDate)?.let { if (it > from) from = it }
        return Plan(from = from, next = yesterday.takeIf { it >= from })
    }

    /** Up to `limit` days to send, newest first, from `next` back to `from`. */
    fun days(next: LocalDate, from: LocalDate, limit: Int): List<LocalDate> =
        generateSequence(next) { it.minusDays(1) }.takeWhile { it >= from }.take(limit.coerceAtLeast(0)).toList()

    /** The cursor after `day` was sent: the day before it, or null when done. */
    fun next(after: LocalDate, from: LocalDate): LocalDate? = after.minusDays(1).takeIf { it >= from }

    /** Days left to send, inclusive. */
    fun remainingDayCount(next: LocalDate, from: LocalDate): Int =
        if (next < from) 0 else ChronoUnit.DAYS.between(from, next).toInt() + 1

    /** A `YYYY-MM-DD` owner date, or null. */
    fun parseOwnerDate(value: String?): LocalDate? {
        if (value == null || !OWNER_DATE.matches(value)) return null
        return try {
            LocalDate.parse(value)
        } catch (_: DateTimeParseException) {
            null
        }
    }

    private val OWNER_DATE = Regex("""^\d{4}-\d{2}-\d{2}$""")
}
