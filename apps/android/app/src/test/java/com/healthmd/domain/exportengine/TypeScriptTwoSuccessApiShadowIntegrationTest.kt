package com.healthmd.domain.exportengine

import java.nio.file.Files
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Two successful synthetic owner dates; second model repeats the producer's explicit date copy. */
class TypeScriptTwoSuccessApiShadowIntegrationTest {
    @Test fun tenTwoSuccessNativeCapturesMatchOrderedApiBytesAndOwnSemanticInputs() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fixture in TypeScriptTwoSuccessApiFixture.cases()) {
            lateinit var client: TypeScriptDailyShadowProcessHost
            var reads = 0; var candidates = 0; var actual: ExportArtifactPlan? = null
            val request = fixture.request()
            assertEquals(2, request.records.size); assertTrue(request.failedDateDetails.isEmpty())
            val planner = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider {
                reads++; assertSame(request, it); registry
            }, TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } })
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                candidates++; assertSame(request, it); planner.plan(it).also { actual = it }
            }, TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, fixture.plan())
            TypeScriptMixedApiFixture.assertPlan(fixture.value.getValue("native_api_plan").jsonObject, requireNotNull(actual))
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            assertEquals(1, reads); assertEquals(1, candidates)
            val expected = listOf("semantic_configuration" to fixture.text("semantic_configuration_utf8")) +
                fixture.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                listOf("render_configuration" to fixture.text("render_configuration_utf8")) +
                fixture.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(expected.size, client.uploads.size)
            expected.zip(client.uploads).forEach { (input, upload) ->
                assertEquals(input.first, upload.first)
                assertTrue("exact independently captured two-success DTO bytes", input.second.encodeToByteArray().contentEquals(upload.second))
            }
            val semantic = fixture.text("semantic_result_utf8").encodeToByteArray(); val read = ByteArray(semantic.size)
            client.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(read, offset) }
            assertTrue("own two-date semantic bytes", semantic.contentEquals(read))
            val days = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(read)).jsonObject.getValue("days").jsonArray
            assertEquals(request.records.map { it.date.toString() }, days.map { it.jsonObject.getValue("owner_date").jsonPrimitive.content })
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
        }
    }

    @Test fun rustAndRetainedPinsNeverCreateTwoSuccessCandidateHost() = runTest {
        val fixture = TypeScriptTwoSuccessApiFixture.cases().first()
        val requests = listOf(fixture.request(mode = ExportEngineMode.rust)) +
            listOf(ExportEngineMode.shadow, ExportEngineMode.rust).map { mode ->
                fixture.request(mode = mode, pin = testPin(mode).copy(ianaTimeZone = "UTC"))
            }
        for (request in requests) {
            var candidates = 0; var reads = 0; var creates = 0
            val before = request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical)
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; error("must skip") })
                .observe(request, fixture.plan())
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { reads++; error("must not read") },
                    TypeScriptDailyShadowHostFactory { creates++; error("must not create") }).plan(request)
                fail("retained authority entered two-success candidate")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason)
            }
            assertEquals(0, candidates); assertEquals(0, reads); assertEquals(0, creates)
            assertEquals(before, request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
        }
    }
}

internal class TypeScriptTwoSuccessApiFixture(val value: JsonObject) {
    fun text(key: String): String = value.getValue(key).jsonPrimitive.content
    fun texts(key: String): List<String> = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun request(mode: ExportEngineMode = ExportEngineMode.shadow, pin: ExportEnginePin? = null): FrozenAPIExportRequest {
        val captured = TypeScriptDailyShadowTestSupport.cases().single { it.id == text("source_capture_id") }
        val config = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject
        val api = config.getValue("api").jsonObject
        assertTrue(api.getValue("failed_date_details").jsonArray.isEmpty())
        val first = captured.data()
        val secondDate = LocalDate.parse(api.getValue("date_range_end").jsonPrimitive.content)
        assertEquals(first.date.plusDays(1), secondDate)
        // Same explicit synthetic transformation as actual producer; no SDK or additional source.
        val second = first.copy(date = secondDate)
        return FrozenAPIExportRequest.capture(listOf(first.date, secondDate), listOf(first, second), emptyList(),
            captured.settings().copy(executionEnginePin = pin), mode,
            APIExportIds(config.getValue("request_id").jsonPrimitive.content, config.getValue("session_id").jsonPrimitive.content),
            text("calendar_time_zone"), Instant.parse(text("exported_at")),
            maxDaysPerBatch = value.getValue("max_days_per_batch").jsonPrimitive.int,
            maxEncodedBytes = text("max_encoded_bytes").toULong())
    }
    // Reuse the existing exact API-plan decoder/comparator; no independent expected-body generation.
    fun plan(): ExportArtifactPlan = TypeScriptMixedApiFixture(value).plan()
    companion object {
        fun cases(): List<TypeScriptTwoSuccessApiFixture> {
            val raw = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-two-success-api-native-capture-v1.json"))
            assertEquals(430604, raw.size)
            assertEquals("fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6", sha256Hex(raw))
            return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject.getValue("cases").jsonArray
                .map { TypeScriptTwoSuccessApiFixture(it.jsonObject) }.also { assertEquals(10, it.size) }
        }
    }
}
