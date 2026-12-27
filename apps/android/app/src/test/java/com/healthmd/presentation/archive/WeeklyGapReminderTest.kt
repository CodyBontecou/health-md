package com.healthmd.presentation.archive

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/** The weekly gap reminder mirrors Apple `WeeklyGapNotification`. */
class WeeklyGapReminderTest {
    private val today = LocalDate.of(2026, 12, 24)
    private val zone = ZoneId.of("Europe/Berlin")

    private class Recorder : WeeklyGapReminderScheduler {
        val calls = mutableListOf<String>()
        override fun schedule(delayMillis: Long, gapCount: Int) { calls += "schedule $delayMillis $gapCount" }
        override fun cancel() { calls += "cancel" }
    }

    @Test
    fun countsOnlyTheSevenDaysBeforeToday() {
        val gaps = WeeklyGapReminder.gapDays(today) { true }
        assertEquals(7, gaps.size)
        assertEquals(today.minusDays(1), gaps.first())
        assertEquals(today.minusDays(7), gaps.last())
    }

    @Test
    fun rangeRunsFromOldestToNewestGap() {
        val missing = setOf(today.minusDays(6), today.minusDays(3), today.minusDays(2))
        assertEquals(
            today.minusDays(6) to today.minusDays(2),
            WeeklyGapReminder.backfillRange(today) { it in missing },
        )
    }

    @Test
    fun singleGapIsAOneDayRange() {
        val day = today.minusDays(4)
        assertEquals(day to day, WeeklyGapReminder.backfillRange(today) { it == day })
    }

    @Test
    fun gapsOlderThanAWeekOrTodayDoNotCount() {
        val outside = setOf(today, today.minusDays(8))
        assertNull(WeeklyGapReminder.backfillRange(today) { it in outside })
    }

    @Test
    fun firesNextSundayAtNineLocal() {
        val thursday = ZonedDateTime.of(2026, 12, 24, 15, 30, 0, 0, zone)
        assertEquals(ZonedDateTime.of(2026, 12, 27, 9, 0, 0, 0, zone), WeeklyGapReminder.nextFire(thursday))
    }

    @Test
    fun sundayBeforeNineFiresToday_afterNineFiresNextWeek() {
        val early = ZonedDateTime.of(2026, 12, 27, 8, 0, 0, 0, zone)
        val late = ZonedDateTime.of(2026, 12, 27, 9, 0, 0, 0, zone)
        assertEquals(ZonedDateTime.of(2026, 12, 27, 9, 0, 0, 0, zone), WeeklyGapReminder.nextFire(early))
        assertEquals(ZonedDateTime.of(2027, 1, 3, 9, 0, 0, 0, zone), WeeklyGapReminder.nextFire(late))
    }

    @Test
    fun gapsReplaceThePendingReminder() {
        val recorder = Recorder()
        val now = ZonedDateTime.of(2026, 12, 26, 9, 0, 0, 0, zone)
        WeeklyGapReminder.refresh(2, now, recorder)
        assertEquals(listOf("cancel", "schedule ${24 * 3_600_000L} 2"), recorder.calls)
    }

    @Test
    fun noGapsCancelsAndSchedulesNothing() {
        val recorder = Recorder()
        WeeklyGapReminder.refresh(0, ZonedDateTime.of(2026, 12, 24, 9, 0, 0, 0, zone), recorder)
        assertEquals(listOf("cancel"), recorder.calls)
    }
}
