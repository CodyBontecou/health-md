package com.healthmd.labs

import com.healthmd.domain.labs.LabRecord
import com.healthmd.domain.labs.LabResults
import com.healthmd.testing.TestModeHealthFixtures
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `LabResults` against the contract's own fixtures, plus what they do not reach. */
class LabResultsTest {
    private val contract = Json.parseToJsonElement(
        generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { File(it, "packages/contracts/clinic-sponsorship/v1/lab-results-fixtures.json") }.first { it.isFile }
            .readText()).jsonObject
    private val zone = ZoneId.of(contract.getValue("context").jsonObject.getValue("timeZone").jsonPrimitive.content)
    private val today = LocalDate.parse(contract.getValue("context").jsonObject.getValue("today").jsonPrimitive.content)

    @Test fun everyContractCaseGivesTheContractsResults() {
        assertEquals(contract.getValue("message_type").jsonPrimitive.content, LabResults.MESSAGE_TYPE)
        assertEquals(contract.getValue("window_days").jsonPrimitive.int, LabResults.WINDOW_DAYS)
        assertEquals(contract.getValue("max_results").jsonPrimitive.int, LabResults.MAX_RESULTS)
        val cases = contract.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val name = case.getValue("name").jsonPrimitive.content
            val records = case.getValue("records").jsonArray.map { it.jsonObject }
                .map { LabRecord(it.getValue("source").jsonPrimitive.content, it["resource"]) }
            val window = LabResults.normalize(records, today, zone)
            val expected = case.getValue("expected").jsonObject
            val message = LabResults.message(window, Instant.parse("2026-12-30T12:00:00.123Z"))
            if (window.results.isEmpty()) {
                assertNull(name, message)
                assertEquals(name, JsonArray(emptyList()), expected.getValue("results"))
                continue
            }
            val sent = Json.parseToJsonElement(requireNotNull(message)).jsonObject
            for (key in listOf("window", "results", "truncated")) assertSame("$name $key", expected.getValue(key), sent.getValue(key))
            assertEquals("healthmd.clinic_lab_results", sent.getValue("type").jsonPrimitive.content)
            assertEquals("2026-12-30T12:00:00Z", sent.getValue("exported_at").jsonPrimitive.content)
            assertEquals("android", sent.getValue("source").jsonPrimitive.content)
            assertEquals(setOf("type", "version", "exported_at", "source", "window", "truncated", "results"), sent.keys)
        }
    }

    @Test fun numbersAreWrittenAsTheLabWroteThem() {
        fun sent(value: String) = Json.parseToJsonElement(message(observation("a", """"valueQuantity":{"value":$value}""")))
            .jsonObject.getValue("results").jsonArray.single().jsonObject.getValue("value").jsonPrimitive.content
        assertEquals("131", sent("131"))
        assertEquals("131", sent("131.0"))
        assertEquals("0.00001", java.math.BigDecimal(sent("0.00001")).toPlainString())
        assertEquals("-4.25", sent("-4.25"))
    }

    @Test fun datesBehaveAsInTheReference() {
        fun day(collected: String) = LabResults.between(listOf(observation("a", """"valueInteger":1""", collected)),
            LocalDate.of(2026, 1, 1), LocalDate.of(2026, 12, 31), ZoneId.of("UTC")).singleOrNull()?.collectedAt?.toString()
        assertEquals("2026-03-03T10:00:00Z", day("2026-02-31T10:00:00Z"))
        assertEquals("2026-05-02T00:00:00Z", day("2026-05-01T24:00:00Z"))
        assertEquals("2026-05-01T12:00:00.123Z", day("2026-05-01T10:00:00.123456789-02:00"))
        for (invalid in listOf("2026-13-01", "2026-05-32", "2026-05-01T10:00:60Z", "2026-05-01T24:00:01Z", "2026-05-01T10:00:00+24:00",
            "2026-05-01T10:00:00", "2026-05", "2026-05-01\n")) assertNull(invalid, day(invalid))
    }

    @Test fun theMessageHoldsNothingThatNamesAnyone() {
        val text = message(observation("secret-resource-id", """"valueString":"seen by Dr Example","subject":{"display":"Pat Example"},
            "performer":[{"display":"Dr Example"}],"note":[{"text":"private"}]"""))
        for (word in listOf("Example", "secret-resource-id", "private", "seen by")) assertFalse(word, word in text)
        assertTrue("\"value_omitted\":true" in text)
        assertEquals("LabRecord", observation("secret-resource-id", """"valueInteger":1""").toString())
    }

    @Test fun moreThanTheLimitIsCutToTheNewestAndSaysSo() {
        val records = (0..LabResults.MAX_RESULTS).map { observation("r$it", """"valueInteger":$it""", "2026-12-${if (it == 0) "01" else "20"}") }
        val window = LabResults.normalize(records, today, zone)
        assertTrue(window.truncated)
        assertEquals(LabResults.MAX_RESULTS, window.results.size)
        assertTrue(window.results.none { it.collected == "2026-12-01" })
    }

    @Test fun testModeRecordsAreReadable() {
        val results = LabResults.normalize(TestModeHealthFixtures.labRecords(today), today, zone).results
        assertEquals(4, results.size)
        assertEquals(1, results.count { it.valueOmitted })
    }

    private fun message(vararg records: LabRecord) =
        requireNotNull(LabResults.message(LabResults.normalize(records.toList(), today, zone), Instant.EPOCH))

    private fun observation(id: String, value: String, collected: String = "2026-12-20") = LabRecord("source",
        Json.parseToJsonElement("""{"resourceType":"Observation","id":"$id","status":"final",
            "effectiveDateTime":${JsonPrimitive(collected)},"code":{"text":"Fictional test"},$value}"""))

    /** Numbers by value, everything else exactly, and no missing or extra keys. */
    private fun assertSame(where: String, expected: JsonElement, actual: JsonElement) {
        when (expected) {
            is JsonObject -> {
                assertEquals(where, expected.keys, actual.jsonObject.keys)
                expected.forEach { (key, value) -> assertSame("$where.$key", value, actual.jsonObject.getValue(key)) }
            }
            is JsonArray -> {
                assertEquals(where, expected.size, actual.jsonArray.size)
                expected.forEachIndexed { index, value -> assertSame("$where[$index]", value, actual.jsonArray[index]) }
            }
            is JsonPrimitive -> {
                val number = expected.takeIf { !it.isString }?.content?.toBigDecimalOrNull()
                if (number == null) assertEquals(where, expected, actual)
                else assertEquals(where, 0, number.compareTo(actual.jsonPrimitive.content.toBigDecimal()))
            }
        }
    }
}
