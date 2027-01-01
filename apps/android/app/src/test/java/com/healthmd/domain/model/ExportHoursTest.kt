package com.healthmd.domain.model

import com.healthmd.data.scheduler.ScheduledProfileEntry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class ExportHoursTest {
    private val fixture: JsonObject by lazy {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            val candidate = File(directory, "packages/contracts/export-hours/v1/fixtures/windows.json")
            if (candidate.isFile) return@lazy Json.parseToJsonElement(candidate.readText()).jsonObject
            directory = directory.parentFile
        }
        error("Could not locate packages/contracts/export-hours/v1/fixtures/windows.json")
    }

    private fun hours(obj: JsonObject) = ExportHours(
        startMinute = obj.getValue("start_minute").jsonPrimitive.content.toInt(),
        endMinute = obj.getValue("end_minute").jsonPrimitive.content.toInt(),
        datedBy = if (obj.getValue("dated_by").jsonPrimitive.content == "start") ExportHours.DatedBy.START else ExportHours.DatedBy.END,
    )

    private fun windows() = fixture.getValue("windows").jsonArray.map { it.jsonObject }
    private fun str(o: JsonObject, k: String) = o.getValue(k).jsonPrimitive.content

    private fun windowOf(o: JsonObject) =
        hours(o.getValue("hours").jsonObject).window(LocalDate.parse(str(o, "file_date")), ZoneId.of(str(o, "time_zone")))

    @Test
    fun sharedFixtureWindows() {
        assertTrue(windows().size >= 25)
        for (item in windows()) {
            val window = windowOf(item)
            assertEquals("${str(item, "id")} start", Instant.parse(str(item, "start")), window.start)
            assertEquals("${str(item, "id")} end", Instant.parse(str(item, "end")), window.end)
            assertEquals(str(item, "id"), str(item, "duration_seconds").toLong(), window.durationSeconds)
        }
    }

    @Test
    fun sharedFixtureCompleteness() {
        for (item in fixture.getValue("completeness").jsonArray.map { it.jsonObject }) {
            val source = windows().first { str(it, "id") == str(item, "window") }
            assertEquals(
                str(item, "window"),
                str(item, "complete").toBoolean(),
                windowOf(source).isFinished(Instant.parse(str(item, "now"))),
            )
        }
    }

    @Test
    fun consecutiveWindowsNeitherOverlapNorLeaveAGap() {
        for (item in fixture.getValue("consecutive").jsonArray.map { it.jsonObject }) {
            val model = hours(item.getValue("hours").jsonObject)
            val zone = ZoneId.of(str(item, "time_zone"))
            var day = LocalDate.parse(str(item, "first_file_date"))
            var previousEnd: Instant? = null
            repeat(str(item, "days").toInt()) {
                val window = model.window(day, zone)
                previousEnd?.let { assertEquals("${str(item, "id")} $day", it, window.start) }
                previousEnd = window.end
                day = day.plusDays(1)
            }
        }
    }

    @Test
    fun rulesAndValidation() {
        assertThrows(IllegalArgumentException::class.java) { ExportHours(-1, 0) }
        assertThrows(IllegalArgumentException::class.java) { ExportHours(0, 1440) }
        assertTrue(ExportHours(480, 480).crossesMidnight)
        assertTrue(ExportHours(1320, 360).crossesMidnight)
        assertFalse(ExportHours(360, 1080).crossesMidnight)
    }

    @Test
    fun automationWithoutHoursLoadsAndEncodesUnchanged() {
        val json = Json { ignoreUnknownKeys = true }
        val entry = ScheduledProfileEntry(profileId = "p", anchorEpochDay = 20_000)
        assertNull(entry.hours)
        val encoded = json.encodeToString(ScheduledProfileEntry.serializer(), entry)
        assertFalse(encoded, encoded.contains("hours"))
        // Saved by the current release: no `hours` key.
        assertEquals(entry, json.decodeFromString(ScheduledProfileEntry.serializer(), encoded))

        val withHours = entry.copy(hours = ExportHours(1320, 360, ExportHours.DatedBy.END))
        val text = json.encodeToString(ScheduledProfileEntry.serializer(), withHours)
        assertTrue(text, text.contains("\"datedBy\":\"end\""))
        assertEquals(withHours, json.decodeFromString(ScheduledProfileEntry.serializer(), text))
    }
}
