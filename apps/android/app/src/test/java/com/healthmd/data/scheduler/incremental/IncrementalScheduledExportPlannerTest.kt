package com.healthmd.data.scheduler.incremental

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Test

/** The iOS `IncrementalScheduledExportTests` planner rules, plus Health Connect's own cases. */
class IncrementalScheduledExportPlannerTest {
    private val utc = ZoneId.of("UTC")

    /** Nov 1 ... Nov 30 2026: a 30-day look-back on Dec 1. */
    private val november = (1..30).map(::day)
    private val dec1 = LocalDate.of(2026, 12, 1)

    private fun day(day: Int) = LocalDate.of(2026, 11, day)
    private fun at(day: Int, hour: Int = 0, minute: Int = 0): Instant =
        day(day).atTime(hour, minute).atZone(utc).toInstant()

    private fun record(id: String, start: Instant, end: Instant = start) = IncrementalRecordChange(id, start, end)

    private fun changes(
        vararg upserted: IncrementalRecordChange,
        type: String = "steps",
        fresh: Boolean = false,
        deleted: Set<String> = emptySet(),
        token: String = "token-2",
    ) = IncrementalTypeChanges(type, fresh, upserted.toList(), deleted, token)

    private fun plan(
        changes: List<IncrementalTypeChanges>?,
        previous: IncrementalExportCommittedState? = firstRun(),
        window: List<LocalDate> = november,
        today: LocalDate = dec1,
        fingerprint: String = "settings",
        missing: Set<LocalDate> = emptySet(),
        pending: Set<LocalDate> = emptySet(),
        zone: ZoneId = utc,
    ) = IncrementalExportPlanner.plan(
        IncrementalExportPlanner.Input(window, zone, today, previous, fingerprint, changes, missing, pending),
    )

    /** What a first full run over November saves. */
    private fun firstRun(vararg records: IncrementalRecordChange, window: List<LocalDate> = november) =
        plan(listOf(changes(*records, fresh = true, token = "token-1")), previous = null, window = window).nextState!!

    @Test
    fun `a record touches every day it overlaps and its end is exclusive`() {
        fun days(start: Instant, end: Instant) = IncrementalExportDayMapper.days(start, end, utc)
        assertThat(days(at(10, 8), at(10, 9))).containsExactly(day(10))
        assertThat(days(at(10, 23), at(12, 1))).containsExactly(day(10), day(11), day(12)).inOrder()
        assertThat(days(at(10, 23), at(11))).containsExactly(day(10))
        assertThat(days(at(11), at(11))).containsExactly(day(11))
        assertThat(days(at(11, 5), at(10, 5))).containsExactly(day(11))
    }

    @Test
    fun `days follow the automation's time zone and its clock changes`() {
        val newYork = ZoneId.of("America/New_York")
        assertThat(IncrementalExportDayMapper.days(at(11, 3), at(11, 4), newYork)).containsExactly(day(10))
        // Nov 1 2026 has 25 hours there: 04:30Z is its midnight and a half, 05:30Z next day still is Nov 1's.
        assertThat(
            IncrementalExportDayMapper.days(at(1, 4, 30), at(2, 4, 59), newYork),
        ).containsExactly(day(1))
    }

    @Test
    fun `the first run exports the whole window and indexes it`() {
        val plan = plan(listOf(changes(record("a", at(5)), fresh = true)), previous = null)

        assertThat(plan.datesToExport).isEqualTo(november)
        assertThat(plan.summary.mode).isEqualTo(IncrementalExportMode.FULL)
        assertThat(plan.summary.fullReason).isEqualTo(IncrementalExportFullReason.NO_SAVED_STATE)
        assertThat(plan.nextState!!.tokens).containsExactly("steps", "token-2")
        assertThat(plan.nextState!!.recordDays["steps"]).containsExactly("a", listOf(day(5).toEpochDay()))
    }

    @Test
    fun `without changes only today and yesterday are rewritten`() {
        val plan = plan(listOf(changes()))
        assertThat(plan.datesToExport).containsExactly(day(30))
        assertThat(plan.summary.mode).isEqualTo(IncrementalExportMode.INCREMENTAL)
        assertThat(plan.summary.changedDayCount).isEqualTo(0)
        assertThat(plan.summary.unchangedDayCount).isEqualTo(29)

        val withToday = plan(listOf(changes()), window = november.drop(1) + dec1)
        assertThat(withToday.datesToExport).containsExactly(day(30), dec1).inOrder()
    }

    @Test
    fun `an added record rewrites every day it covers`() {
        val plan = plan(listOf(changes(record("night", at(17, 23), at(18, 7)))))
        assertThat(plan.datesToExport).containsExactly(day(17), day(18), day(30)).inOrder()
        assertThat(plan.summary.changedDayCount).isEqualTo(2)
        assertThat(plan.summary.unchangedDayCount).isEqualTo(27)
    }

    @Test
    fun `an edited record rewrites the day it moved from and the day it moved to`() {
        val saved = firstRun(record("walk", at(4, 9), at(4, 10)))
        val plan = plan(listOf(changes(record("walk", at(6, 9), at(6, 10)))), saved)
        assertThat(plan.datesToExport).containsExactly(day(4), day(6), day(30)).inOrder()
        assertThat(plan.nextState!!.recordDays["steps"]).containsExactly("walk", listOf(day(6).toEpochDay()))
    }

    @Test
    fun `a deletion is found by id and rewrites the days the record covered`() {
        val saved = firstRun(record("night", at(17, 23), at(18, 7)), record("walk", at(4)))
        val plan = plan(listOf(changes(deleted = setOf("night", "unknown"))), saved)
        assertThat(plan.datesToExport).containsExactly(day(17), day(18), day(30)).inOrder()
        assertThat(plan.nextState!!.recordDays["steps"]!!.keys).containsExactly("walk")
    }

    @Test
    fun `changes before the window are ignored and the index is pruned to it`() {
        val window = (10..30).map(::day)
        val saved = firstRun(record("old", at(4)), record("edge", at(9, 23), at(10, 1)), window = window)
        assertThat(saved.recordDays["steps"]).containsExactly("edge", listOf(day(10).toEpochDay()))
        assertThat(plan(listOf(changes(record("older", at(2)))), saved, window).datesToExport)
            .containsExactly(day(30))
    }

    @Test
    fun `a day that was after the last window is exported even if its records predate the token`() {
        // A weekly run on Nov 8 covers Nov 1-7, but its tokens already cover the morning of Nov 8.
        val saved = firstRun(record("weight", at(8, 7)), window = (1..7).map(::day))
        val plan = plan(listOf(changes()), saved, window = (8..14).map(::day), today = day(15))
        assertThat(plan.datesToExport).containsExactly(day(8), day(14)).inOrder()
        assertThat(plan.summary.changedDayCount).isEqualTo(1)
    }

    @Test
    fun `days between a late run's completed days and its today are exported by the next run`() {
        // Every Monday, with Today Refresh. The run of Monday Nov 16 only happens on Wednesday.
        val entry = ScheduledProfileEntry(
            profileId = "p", isEnabled = true, anchorEpochDay = day(2).toEpochDay(), weekdayIso = 1, hour = 8,
            cadenceUnit = ScheduledProfileCadenceUnit.WEEK, lookbackDays = 7, todayRefreshEnabled = true,
        )
        fun window(entry: ScheduledProfileEntry, now: Instant) =
            ScheduledProfileOccurrenceMath.dueOccurrence(entry, now.toEpochMilli())!!.exportDates
        val late = window(entry, at(18, 9))
        assertThat(late).isEqualTo((9..15).map(::day) + day(18))

        // Its tokens already cover Monday and Tuesday, which it did not export.
        val saved = firstRun(record("mon", at(16, 7)), record("tue", at(17, 7)), record("wed", at(18, 7)), window = late)
        val next = window(entry.copy(lastSuccessEpochMillis = at(16, 8).toEpochMilli()), at(23, 8))
        assertThat(next).isEqualTo((16..23).map(::day))
        val plan = plan(listOf(changes()), saved, window = next, today = day(23))

        assertThat(plan.datesToExport).containsExactly(day(16), day(17), day(22), day(23)).inOrder()
        assertThat(plan.summary.changedDayCount).isEqualTo(2)
        // Exported now, so the run after that leaves them alone.
        assertThat(plan(listOf(changes()), plan.nextState, window = next, today = day(23)).datesToExport)
            .containsExactly(day(22), day(23)).inOrder()
    }

    @Test
    fun `changed settings, a lost token and a new type each export every day once`() {
        val settings = plan(listOf(changes()), fingerprint = "other")
        assertThat(settings.summary.fullReason).isEqualTo(IncrementalExportFullReason.SETTINGS_CHANGED)

        val expired = plan(listOf(changes(record("a", at(3)), fresh = true)))
        assertThat(expired.summary.fullReason).isEqualTo(IncrementalExportFullReason.TOKEN_UNAVAILABLE)

        val newType = plan(listOf(changes(), changes(type = "weight", fresh = true)))
        assertThat(newType.summary.fullReason).isEqualTo(IncrementalExportFullReason.TOKEN_UNAVAILABLE)

        for (full in listOf(settings, expired, newType)) {
            assertThat(full.datesToExport).isEqualTo(november)
            assertThat(plan(listOf(changes()), full.nextState, fingerprint = full.nextState!!.fingerprint).datesToExport)
                .containsExactly(day(30))
        }
    }

    @Test
    fun `failed changes export every day and save nothing`() {
        val plan = plan(changes = null)
        assertThat(plan.datesToExport).isEqualTo(november)
        assertThat(plan.summary.fullReason).isEqualTo(IncrementalExportFullReason.CHANGES_FAILED)
        assertThat(plan.nextState).isNull()
    }

    @Test
    fun `missing files and days owned by a pending recovery are never skipped`() {
        val plan = plan(listOf(changes()), missing = setOf(day(3), dec1), pending = setOf(day(8)))
        assertThat(plan.datesToExport).containsExactly(day(3), day(8), day(30)).inOrder()
        assertThat(plan.summary.changedDayCount).isEqualTo(1)
    }

    @Test
    fun `a window that ended days ago still writes one day`() {
        assertThat(plan(listOf(changes()), today = LocalDate.of(2026, 12, 9)).datesToExport)
            .containsExactly(day(30))
    }

    @Test
    fun `types no longer exported lose their token and index`() {
        val both = plan(
            listOf(changes(fresh = true), changes(record("w", at(3)), type = "weight", fresh = true)),
            previous = null,
        ).nextState
        val next = plan(listOf(changes()), both).nextState!!
        assertThat(next.tokens.keys).containsExactly("steps")
        assertThat(next.recordDays.keys).containsExactly("steps")
    }
}
