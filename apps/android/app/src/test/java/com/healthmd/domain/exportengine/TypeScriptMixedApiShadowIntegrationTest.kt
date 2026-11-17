package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.FailedDateDetail
import java.nio.file.Files
import java.time.Instant
import java.time.LocalDate
import java.util.Base64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Actual one-day SDK capture followed by an empty outcome; never synthesizes a second semantic day. */
class TypeScriptMixedApiShadowIntegrationTest {
    @Test fun twentyMixedNativeCapturesMatchAllOrderedApiBytesAndOwnedSemanticInputs() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fixture in TypeScriptMixedApiFixture.cases()) {
            lateinit var client: TypeScriptDailyShadowProcessHost
            var reads = 0; var candidates = 0; var actual: ExportArtifactPlan? = null
            val request = fixture.request()
            val planner = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { reads++; assertSame(request, it); registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } })
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; planner.plan(it).also { actual = it } },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, fixture.plan())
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
                assertTrue("exact native mixed DTO bytes", input.second.encodeToByteArray().contentEquals(upload.second))
            }
            val semantic = fixture.text("semantic_result_utf8").encodeToByteArray(); val read = ByteArray(semantic.size)
            client.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(read, offset) }
            assertTrue("own single captured semantic day", semantic.contentEquals(read))
            val days = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(read)).jsonObject.getValue("days").jsonArray
            assertEquals(1, days.size); assertEquals(request.records.single().date.toString(), days.single().jsonObject.getValue("owner_date").jsonPrimitive.content)
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
        }
    }

    @Test fun mixedHeaderOrderSecondApiDigestAndFullTotalFailClosed() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val fixture = TypeScriptMixedApiFixture.cases().first { it.request().maxDaysPerBatch == 1 }
        for (fault in listOf("low_count", "high_count", "forced_count", "order", "second_digest", "total")) {
            val delegate = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    val envelope = Json.parseToJsonElement(delegate.execute(controlJSON, chunkBase64)).jsonObject.toMutableMap()
                    val op = command.getValue("op").jsonPrimitive.content
                    if (op == "finishPlan") {
                        val item = envelope.getValue("result").jsonObject.toMutableMap()
                        when (fault) {
                            "low_count" -> item["artifactCount"] = JsonPrimitive(1)
                            "high_count" -> item["artifactCount"] = JsonPrimitive(4)
                            "forced_count" -> item["artifactCount"] = JsonPrimitive(2)
                            "total" -> item["totalByteCountDecimal"] = JsonPrimitive("0")
                        }
                        envelope["result"] = JsonObject(item)
                    }
                    if (op == "artifactDescriptor") {
                        val index = command.getValue("index").jsonPrimitive.int
                        val item = envelope.getValue("result").jsonObject.toMutableMap()
                        if (fault == "order" && index == 1) item["relativePath"] = JsonPrimitive(apiArtifactPath(fixture.request().ids.requestId, 1))
                        if (fault == "second_digest" && index == 2) item["sha256"] = JsonPrimitive("0".repeat(64))
                        envelope["result"] = JsonObject(item)
                    }
                    return JsonObject(envelope).toString()
                }
                override fun cancel() = delegate.cancel()
                override fun close() = delegate.close()
            }
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }).plan(fixture.request())
                fail("malformed mixed readout accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(if (fault in listOf("order", "total")) TypeScriptDailyShadowFailureReason.INVALID_PLAN
                    else TypeScriptDailyShadowFailureReason.INVALID_RESPONSE, error.reason)
            }
            assertEquals(1, delegate.cancelCalls); assertEquals(1, delegate.closeCalls); assertFalse(delegate.isProcessAlive)
        }
    }

    @Test fun rustAndOldPinsNeverCreateMixedCandidateHost() = runTest {
        val fixture = TypeScriptMixedApiFixture.cases().first(); val original = fixture.request()
        var candidates = 0
        val observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; error("must skip") })
        val rust = fixture.request(mode = ExportEngineMode.rust)
        observer.observe(rust, fixture.plan())
        try {
            NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { error("authority must not be read") },
                TypeScriptDailyShadowHostFactory { error("host must not be created") }).plan(rust)
            fail("Rust route entered mixed candidate")
        } catch (error: TypeScriptDailyShadowException) { assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason) }
        for (mode in listOf(ExportEngineMode.shadow, ExportEngineMode.rust)) {
            val pin = testPin(mode).copy(ianaTimeZone = original.calendarTimeZone)
            val request = fixture.request(mode, pin)
            val before = request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical)
            observer.observe(request, fixture.plan())
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { error("authority must not be read") },
                    TypeScriptDailyShadowHostFactory { error("host must not be created") }).plan(request)
                fail("persisted pin entered candidate")
            } catch (error: TypeScriptDailyShadowException) { assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason) }
            assertEquals(before, request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical)); assertEquals(pin, request.suppliedPin)
        }
        assertEquals(0, candidates)
    }
}

internal class TypeScriptMixedApiFixture(val value: JsonObject) {
    fun text(key: String): String = value.getValue(key).jsonPrimitive.content
    fun texts(key: String): List<String> = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun request(mode: ExportEngineMode = ExportEngineMode.shadow, pin: ExportEnginePin? = null): FrozenAPIExportRequest {
        val captured = TypeScriptDailyShadowTestSupport.cases().single { it.id == text("source_capture_id") }
        val configuration = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject
        val api = configuration.getValue("api").jsonObject
        val failed = api.getValue("failed_date_details").jsonArray.single().jsonObject
        val details = failed.getValue("error_details").let { if (it === JsonNull) null else it.jsonPrimitive.content }
        val data = captured.data(); val failureDate = LocalDate.parse(failed.getValue("owner_date").jsonPrimitive.content)
        return FrozenAPIExportRequest.capture(listOf(data.date, failureDate), listOf(data),
            listOf(FailedDateDetail(failureDate, ExportFailureReason.NO_HEALTH_DATA, details)),
            captured.settings().copy(executionEnginePin = pin), mode,
            APIExportIds(configuration.getValue("request_id").jsonPrimitive.content, configuration.getValue("session_id").jsonPrimitive.content),
            text("calendar_time_zone"), Instant.parse(text("exported_at")),
            maxDaysPerBatch = value.getValue("max_days_per_batch").jsonPrimitive.int,
            maxEncodedBytes = text("max_encoded_bytes").toULong())
    }
    fun plan(): ExportArtifactPlan = planFrom(value.getValue("native_api_plan").jsonObject)
    companion object {
        fun cases(): List<TypeScriptMixedApiFixture> {
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-api-native-capture-v1.json"))
            assertEquals(657297, bytes.size)
            assertEquals("683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b", sha256Hex(bytes))
            return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray
                .map { TypeScriptMixedApiFixture(it.jsonObject) }.also { assertEquals(20, it.size) }
        }
        private fun planFrom(value: JsonObject): ExportArtifactPlan = ExportArtifactPlan(
            value.getValue("schema").jsonPrimitive.content, value.getValue("artifact_plan_version").jsonPrimitive.content.toUInt(),
            value.getValue("request_id").jsonPrimitive.content, value.getValue("session_id").jsonPrimitive.content, AndroidExportProfile.android_frozen_v4,
            value.getValue("items").jsonArray.map { it.jsonObject.let { item -> ExportArtifactPlanItem(
                item.getValue("artifact_id").jsonPrimitive.content, item.getValue("relative_path").jsonPrimitive.content,
                item.getValue("media_type").jsonPrimitive.content, ExportArtifactWriteMode.api_post,
                Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content),
                item.getValue("byte_count").jsonPrimitive.content.toULong(), item.getValue("sha256").jsonPrimitive.content) } },
            value.getValue("total_byte_count").jsonPrimitive.content.toULong())
        fun assertPlan(expected: JsonObject, actual: ExportArtifactPlan) {
            val expectedPlan = planFrom(expected)
            assertEquals(expectedPlan.schema, actual.schema)
            assertEquals(expectedPlan.artifactPlanVersion, actual.artifactPlanVersion)
            assertEquals(expectedPlan.requestId, actual.requestId)
            assertEquals(expectedPlan.sessionId, actual.sessionId)
            assertEquals(expectedPlan.profile, actual.profile)
            val comparison = ExportArtifactPlanComparator().compare(expectedPlan, actual)
            assertTrue("exact mixed ordered API plan", comparison.matches)
            assertTrue(actual.items.size in 1..2)
        }
    }
}
