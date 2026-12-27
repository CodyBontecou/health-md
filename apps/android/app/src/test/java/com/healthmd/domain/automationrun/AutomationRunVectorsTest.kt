package com.healthmd.domain.automationrun

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** Reproduces every synthetic vector of automation-runs-v1 (packages/contracts/proposals). */
class AutomationRunVectorsTest {
    private val vectors: JsonObject = Json.parseToJsonElement(vectorFile().readText()).jsonObject

    @Test
    fun `classify matches every vector`() {
        vectors.getValue("classify").jsonArray.forEach { element ->
            val case = element.jsonObject
            val name = case.getValue("name").jsonPrimitive.content
            val artifacts = case.getValue("artifacts").jsonArray.map {
                val artifact = it.jsonObject
                AutomationRun.Artifact(
                    ownerDate = artifact.getValue("owner_date").jsonPrimitive.content,
                    result = AutomationRun.ArtifactResult.entries.single { r -> r.wire == artifact.getValue("result").jsonPrimitive.content },
                )
            }
            val expected = case.getValue("expected").jsonObject
            val actual = AutomationRun.classify(artifacts)
            assertEquals(name, expected.getValue("outcome").jsonPrimitive.content, actual.outcome.wire)
            assertEquals(name, expected.getValue("fix").jsonPrimitive.content, actual.outcome.fix.wire)
            assertEquals(name, expected.getValue("sent_day_count").jsonPrimitive.int, actual.sentDayCount)
            assertEquals(name, expected.nullableString("first_sent_date"), actual.firstSentDate)
            assertEquals(name, expected.nullableString("last_sent_date"), actual.lastSentDate)
            assertEquals(name, expected.getValue("unsent_dates").jsonArray.map { it.jsonPrimitive.content }, actual.unsentDates)
            assertEquals(name, expected.getValue("unsent_day_count").jsonPrimitive.int, actual.unsentDayCount)
        }
    }

    @Test
    fun `records are accepted or dropped as the vectors say, and round-trip`() {
        vectors.getValue("records").jsonArray.forEach { element ->
            val case = element.jsonObject
            val name = case.getValue("name").jsonPrimitive.content
            val parsed = AutomationRun.fromJson(case.getValue("record").jsonObject)
            if (case.getValue("valid").jsonPrimitive.content == "true") {
                assertNotNull(name, parsed)
                assertEquals(name, parsed, AutomationRun.fromJson(parsed!!.toJson()))
            } else {
                assertNull(name, parsed)
            }
        }
    }

    @Test
    fun `store keeps the newest twenty, replaces by run id and deletes per automation`() {
        vectors.getValue("store").jsonArray.forEach { element ->
            val case = element.jsonObject
            val name = case.getValue("name").jsonPrimitive.content
            var store = mapOf<String, List<AutomationRun>>()
            case.getValue("steps").jsonArray.forEach { stepElement ->
                val step = stepElement.jsonObject
                when (step.getValue("op").jsonPrimitive.content) {
                    "put" -> {
                        val record = requireNotNull(AutomationRun.fromJson(step.getValue("record").jsonObject)) { name }
                        store = store + (record.automationId to AutomationRunStoreRules.put(store[record.automationId].orEmpty(), record))
                    }
                    else -> store = store - step.getValue("automation_id").jsonPrimitive.content
                }
            }
            val expected = case.getValue("expected").jsonObject.mapValues { (_, ids) -> ids.jsonArray.map { it.jsonPrimitive.content } }
            assertEquals(name, expected, store.mapValues { (_, runs) -> runs.map { it.runId } })
        }
    }

    @Test
    fun `reference titles match`() {
        vectors.getValue("titles").jsonArray.forEach { element ->
            val case = element.jsonObject
            val record = requireNotNull(AutomationRun.fromJson(case.getValue("record").jsonObject))
            assertEquals(case.getValue("name").jsonPrimitive.content, case.getValue("title").jsonPrimitive.content, record.referenceTitle())
        }
    }

    private fun JsonObject.nullableString(key: String): String? =
        getValue(key).let { if (it is JsonNull) null else it.jsonPrimitive.content }

    private fun vectorFile(): File {
        val path = "packages/contracts/proposals/automation-runs-v1/vectors/automation-runs-v1.json"
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            val candidate = File(directory, path)
            if (candidate.isFile) return candidate
            directory = directory.parentFile
        }
        error("Could not locate $path")
    }
}
