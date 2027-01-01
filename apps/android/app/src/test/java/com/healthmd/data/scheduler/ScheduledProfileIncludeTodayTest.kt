package com.healthmd.data.scheduler

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.ExportTarget
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** Include Today on profile schedules, mirroring iOS `IncludeTodayScheduleTests`. */
class ScheduledProfileIncludeTodayTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val day = LocalDate.of(2026, 11, 10)

    private fun entry(lookbackDays: Int, zone: String = "UTC", hour: Int = 8) = ScheduledProfileEntry(
        profileId = "p", isEnabled = true, anchorEpochDay = LocalDate.of(2026, 1, 1).toEpochDay(),
        hour = hour, lookbackDays = lookbackDays, zoneId = zone,
    )

    private fun at(date: LocalDate, hour: Int, minute: Int = 0, zone: String = "UTC"): Long =
        date.atTime(LocalTime.of(hour, minute)).atZone(ZoneId.of(zone)).toInstant().toEpochMilli()

    private fun due(entry: ScheduledProfileEntry, now: Long) =
        requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, now))

    /** Inclusive range of owner days, [back] days before [last] through [last]. */
    private fun daysBack(last: LocalDate, back: Int): List<LocalDate> = (back downTo 0).map { last.minusDays(it.toLong()) }

    private fun residual(due: ScheduledProfileEntry.DueOccurrence, dates: List<LocalDate> = due.exportDates) =
        ScheduledProfilePendingExport(
            id = "residual", ownerEpochDays = dates.map(LocalDate::toEpochDay), fireAtMillis = due.fireAtMillis,
            settingsSnapshotJson = "frozen", target = ExportTarget.DEVICE_FOLDER, profileName = "Morning",
            includesFireDay = due.includesFireDay,
        )

    @Test
    fun `off by default ends one and seven day windows yesterday`() {
        for (days in listOf(1, 7)) {
            val entry = entry(days)
            assertThat(entry.includeToday).isFalse()
            val due = due(entry, at(day, 9))
            assertThat(due.exportDates).isEqualTo(daysBack(day.minusDays(1), days - 1))
            assertThat(due.includesFireDay).isFalse()
        }
    }

    @Test
    fun `on adds the day of the run to a clinic catch-up`() {
        val entry = entry(1).copy(
            catchUpFromEpochDay = day.minusDays(60).toEpochDay(),
            lastSuccessEpochMillis = at(day.minusDays(4), 9),
        )
        assertThat(due(entry, at(day, 9)).exportDates).isEqualTo(daysBack(day.minusDays(1), 3))
        assertThat(due(entry.withIncludeToday(true), at(day, 9)).exportDates).isEqualTo(daysBack(day, 4))
        val longGap = entry.copy(lastSuccessEpochMillis = null).withIncludeToday(true)
        assertThat(due(longGap, at(day, 9)).exportDates).isEqualTo(daysBack(day, 30))
    }

    @Test
    fun `on ends one and seven day windows on the day of the run and keeps the look-back days`() {
        for (days in listOf(1, 7)) {
            val due = due(entry(days).withIncludeToday(true), at(day, 9))
            assertThat(due.exportDates).isEqualTo(daysBack(day, days))
            assertThat(due.fireAtMillis).isEqualTo(at(day, 8))
            assertThat(due.includesFireDay).isTrue()
        }
    }

    @Test
    fun `the next run exports the partial day again`() {
        val entry = entry(1).withIncludeToday(true)
        val first = due(entry, at(day, 8))
        val succeeded = entry.copy(lastSuccessEpochMillis = first.fireAtMillis)
        assertThat(ScheduledProfileOccurrenceMath.dueOccurrence(succeeded, at(day, 20))).isNull()
        assertThat(first.exportDates).contains(day)
        assertThat(due(succeeded, at(day.plusDays(1), 8)).exportDates).containsExactly(day, day.plusDays(1)).inOrder()
    }

    @Test
    fun `a run that starts after midnight keeps its own window`() {
        val entry = entry(1, hour = 23).withIncludeToday(true)
        assertThat(due(entry, at(day.plusDays(1), 0, 5)).exportDates)
            .containsExactly(day.minusDays(1), day).inOrder()
    }

    @Test
    fun `today is written once when Refresh today is also due`() {
        val due = due(entry(2).withIncludeToday(true).copy(todayRefreshEnabled = true), at(day, 9))
        assertThat(due.exportDates).isEqualTo(daysBack(day, 2))
        assertThat(due.refreshSlotMillis).isEqualTo(at(day, 8))
    }

    @Test
    fun `daylight saving changes neither skip nor repeat a day`() {
        val zone = "America/Los_Angeles"
        // 02:30 does not exist on the spring day and 01:30 happens twice on the autumn day.
        for ((change, hour) in listOf(LocalDate.of(2026, 3, 8) to 2, LocalDate.of(2026, 11, 1) to 1)) {
            for (runDay in listOf(change, change.plusDays(1))) {
                val entry = entry(7, zone, hour).copy(minute = 30).withIncludeToday(true)
                val due = due(entry, at(runDay, 12, zone = zone))
                assertThat(due.exportDates).isEqualTo(daysBack(runDay, 7))
            }
        }
    }

    @Test
    fun `the window follows the schedule's time zone`() {
        val now = Instant.parse("2026-11-10T16:30:00Z").toEpochMilli()
        val tokyo = due(entry(1, "Asia/Tokyo", hour = 1).withIncludeToday(true), now)
        assertThat(tokyo.exportDates).containsExactly(day, day.plusDays(1)).inOrder()
        val losAngeles = due(entry(1, "America/Los_Angeles", hour = 1).withIncludeToday(true), now)
        assertThat(losAngeles.exportDates).containsExactly(day.minusDays(1), day).inOrder()
    }

    @Test
    fun `a retry keeps today on the same day, after midnight and after a zone change`() {
        val entry = entry(1).withIncludeToday(true)
        val first = due(entry, at(day, 8))
        val failed = entry.copy(lastSuccessEpochMillis = first.fireAtMillis, pendingExports = listOf(residual(first)))
        for (retryAt in listOf(at(day, 8, 5), at(day.plusDays(1), 0, 5))) {
            val retry = due(failed, retryAt)
            assertThat(retry.exportDates).containsExactly(day.minusDays(1), day).inOrder()
            assertThat(retry.pendingExport?.id).isEqualTo("residual")
            assertThat(retry.includesFireDay).isTrue()
        }
        // Turning the option off or travelling west must not drop a frozen day.
        val moved = failed.withIncludeToday(false).copy(zoneId = "America/Los_Angeles")
        assertThat(due(moved, at(day, 8, 5)).exportDates).containsExactly(day.minusDays(1), day).inOrder()

        val onlyToday = failed.copy(pendingExports = listOf(residual(first, listOf(day))))
        assertThat(due(onlyToday, at(day, 8, 5)).exportDates).containsExactly(day)
    }

    @Test
    fun `a residual without the marker still waits for its day to end`() {
        val first = due(entry(1).withIncludeToday(true), at(day, 8))
        val legacy = residual(first).copy(includesFireDay = false)
        val entry = entry(1).copy(lastSuccessEpochMillis = first.fireAtMillis, pendingExports = listOf(legacy))
        assertThat(due(entry, at(day, 9)).exportDates).containsExactly(day.minusDays(1))
    }

    @Test
    fun `entries round trip and older entries decode as off`() {
        val entry = entry(7).withIncludeToday(true)
        val raw = json.encodeToString(ScheduledProfileEntry.serializer(), entry)
        assertThat(json.decodeFromString(ScheduledProfileEntry.serializer(), raw)).isEqualTo(entry)
        assertThat(json.decodeFromString(ScheduledProfileEntry.serializer(),
            json.encodeToString(ScheduledProfileEntry.serializer(), entry.withIncludeToday(false))).includeToday).isFalse()

        val fields = json.parseToJsonElement(raw).jsonObject
        val older = JsonObject(fields - "includeToday" + ("dateWindow" to JsonPrimitive("PAST_COMPLETE_DAYS")))
        assertThat(json.decodeFromString(ScheduledProfileEntry.serializer(), older.toString()))
            .isEqualTo(entry.withIncludeToday(false))
    }

    @Test
    fun `older apps never meet a date window they cannot read`() {
        val raw = json.encodeToString(ScheduledProfileEntry.serializer(), entry(7).withIncludeToday(true))
        assertThat(raw).doesNotContain("THROUGH_TODAY")
        val plain = json.encodeToString(ScheduledProfileEntry.serializer(), entry(7))
        assertThat(plain).doesNotContain("includeToday")
    }

    @Test
    fun `a receiver plan never covers or skips the run's own day`() {
        val due = due(entry(2).withIncludeToday(true), at(day, 8))
        // The receiver already holds the older day; the plan has no say over today.
        val residual = listOf(day.minusDays(1))
        assertThat(receiverSelectedDates(due, residual, day, day)).containsExactly(day.minusDays(1), day).inOrder()
        assertThat(receiverSelectedDates(due, emptyList(), day.plusDays(1), day)).containsExactly(day)
        // A retry that already sent today does not send it again.
        assertThat(receiverSelectedDates(due.copy(exportDates = residual), residual, day, day)).isEqualTo(residual)
        assertThat(receiverSelectedDates(due.copy(includesFireDay = false), residual, day, day)).isEqualTo(residual)
        // Refresh today stays the plan's own choice.
        val refresh = due(entry(2).copy(todayRefreshEnabled = true), at(day, 8))
        assertThat(receiverSelectedDates(refresh, residual + day, day, day)).isEqualTo(residual + day)
    }

    @Test
    fun `only changed days is on for new entries and off for entries saved before it`() {
        val serializer = ScheduledProfileEntry.serializer()
        assertThat(entry(7).onlyUpdateChangedDays).isTrue()
        for (on in listOf(true, false)) {
            val entry = entry(7).copy(onlyUpdateChangedDays = on)
            assertThat(json.decodeFromString(serializer, json.encodeToString(serializer, entry))).isEqualTo(entry)
        }
        val fields = json.parseToJsonElement(json.encodeToString(serializer, entry(7))).jsonObject
        val older = JsonObject(fields - "onlyUpdateChangedDays")
        assertThat(json.decodeFromString(serializer, older.toString()).onlyUpdateChangedDays).isFalse()
    }
}
