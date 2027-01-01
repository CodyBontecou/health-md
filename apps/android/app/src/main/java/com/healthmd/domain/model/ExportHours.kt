package com.healthmd.domain.model

import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The hours of the day an automation's export covers. A null `ExportHours?` means All day
 * (midnight to midnight), exactly as before.
 *
 * Contract: `packages/contracts/export-hours/v1/contract.md`. The same start and end is a full
 * 24 hours; an end earlier than the start falls on the next day.
 */
@Serializable
data class ExportHours(
    /** Minutes after local midnight, `0..1439`. */
    val startMinute: Int,
    val endMinute: Int,
    val datedBy: DatedBy = DatedBy.START,
) {
    /** Which day's date names the exported file. */
    @Serializable
    enum class DatedBy {
        @kotlinx.serialization.SerialName("start") START,
        @kotlinx.serialization.SerialName("end") END,
    }

    init {
        require(startMinute in 0 until MINUTES_PER_DAY && endMinute in 0 until MINUTES_PER_DAY) {
            "Export hours must be within 0..1439 minutes."
        }
    }

    /** True when the window runs past midnight into the next day (including a full 24 hours). */
    val crossesMidnight: Boolean get() = endMinute <= startMinute

    /** The exact window for the file dated [fileDate] in [zone]. */
    fun window(fileDate: LocalDate, zone: ZoneId): ExportHoursWindow {
        val firstDay = when (datedBy) {
            DatedBy.START -> fileDate
            DatedBy.END -> if (crossesMidnight) fileDate.minusDays(1) else fileDate
        }
        val lastDay = if (crossesMidnight) firstDay.plusDays(1) else firstDay
        return ExportHoursWindow(
            start = instant(firstDay, startMinute, zone),
            end = instant(lastDay, endMinute, zone),
        )
    }

    companion object {
        const val MINUTES_PER_DAY = 1440

        /**
         * Local wall time to instant. A time inside a spring-forward gap moves forward by the
         * gap's length; a repeated time takes its first occurrence (`ZonedDateTime.ofLocal`).
         */
        fun instant(day: LocalDate, minute: Int, zone: ZoneId): Instant =
            day.atTime(minute / 60, minute % 60).atZone(zone).toInstant()
    }
}

/** A resolved half-open window `[start, end)`. */
data class ExportHoursWindow(val start: Instant, val end: Instant) {
    val durationSeconds: Long get() = end.epochSecond - start.epochSecond

    /** Finished once the capture time is at or after the end. */
    fun isFinished(now: Instant): Boolean = !now.isBefore(end)
}
