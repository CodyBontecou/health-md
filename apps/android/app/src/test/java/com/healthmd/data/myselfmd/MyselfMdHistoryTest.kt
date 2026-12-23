package com.healthmd.data.myselfmd

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.automationrun.AutomationRun
import java.time.LocalDate
import org.junit.Test

class MyselfMdHistoryTest {
    private val today = LocalDate.of(2026, 12, 22)

    @Test
    fun rangesEndYesterdayAndCoverTheirDays() {
        val month = MyselfMdHistory.plan(MyselfMdHistoryRange.MONTH, today, firstRecordDate = null, serverEarliestDate = null)!!
        assertThat(month.next).isEqualTo(LocalDate.of(2026, 12, 21))
        assertThat(month.from).isEqualTo(LocalDate.of(2026, 11, 22))
        assertThat(MyselfMdHistory.remainingDayCount(month.next!!, month.from)).isEqualTo(30)

        val year = MyselfMdHistory.plan(MyselfMdHistoryRange.YEAR, today, null, null)!!
        assertThat(MyselfMdHistory.remainingDayCount(year.next!!, year.from)).isEqualTo(365)
        assertThat(MyselfMdHistory.plan(MyselfMdHistoryRange.NONE, today, null, null)).isNull()
    }

    @Test
    fun everythingStartsAtTheFirstHealthRecordAndNeedsOne() {
        val first = LocalDate.of(2024, 2, 29)
        assertThat(MyselfMdHistory.plan(MyselfMdHistoryRange.EVERYTHING, today, first, null))
            .isEqualTo(MyselfMdHistory.Plan(from = first, next = LocalDate.of(2026, 12, 21)))
        assertThat(MyselfMdHistory.plan(MyselfMdHistoryRange.EVERYTHING, today, null, null)).isNull()
    }

    @Test
    fun planIsClippedToTheFirstRecordAndThePlansEarliestDate() {
        val clippedByRecord = MyselfMdHistory.plan(MyselfMdHistoryRange.YEAR, today, LocalDate.of(2026, 12, 10), null)!!
        assertThat(clippedByRecord.from).isEqualTo(LocalDate.of(2026, 12, 10))

        val clippedByServer = MyselfMdHistory.plan(MyselfMdHistoryRange.EVERYTHING, today, LocalDate.of(2020, 1, 1), "2026-12-01")!!
        assertThat(clippedByServer.from).isEqualTo(LocalDate.of(2026, 12, 1))

        // An invalid server date is ignored.
        val ignored = MyselfMdHistory.plan(MyselfMdHistoryRange.MONTH, today, null, "12/01/2026")!!
        assertThat(ignored.from).isEqualTo(LocalDate.of(2026, 11, 22))

        // First record today: nothing older to send, but the plan is recorded.
        val nothing = MyselfMdHistory.plan(MyselfMdHistoryRange.MONTH, today, today, null)!!
        assertThat(nothing.next).isNull()
    }

    @Test
    fun daysGoNewestFirstWithinTheLimitAcrossMonthAndYearEnds() {
        val days = MyselfMdHistory.days(next = LocalDate.of(2027, 1, 2), from = LocalDate.of(2026, 12, 30), limit = 10)
        assertThat(days.map(LocalDate::toString))
            .containsExactly("2027-01-02", "2027-01-01", "2026-12-31", "2026-12-30").inOrder()
        assertThat(MyselfMdHistory.days(LocalDate.of(2027, 1, 2), LocalDate.of(2026, 1, 1), limit = 2)).hasSize(2)
        assertThat(MyselfMdHistory.next(LocalDate.of(2026, 12, 30), from = LocalDate.of(2026, 12, 30))).isNull()
        assertThat(MyselfMdHistory.next(LocalDate.of(2027, 1, 1), from = LocalDate.of(2026, 12, 30)))
            .isEqualTo(LocalDate.of(2026, 12, 31))
    }

    @Test
    fun backgroundRunsSendLessHistoryThanRunsFromTheApp() {
        assertThat(MyselfMdHistory.daysPerRun(AutomationRun.Trigger.MANUAL)).isEqualTo(366)
        assertThat(MyselfMdHistory.daysPerRun(AutomationRun.Trigger.SCHEDULED)).isEqualTo(31)
        assertThat(MyselfMdHistory.daysPerRun(AutomationRun.Trigger.AUTOMATION_APP)).isEqualTo(31)
    }
}
