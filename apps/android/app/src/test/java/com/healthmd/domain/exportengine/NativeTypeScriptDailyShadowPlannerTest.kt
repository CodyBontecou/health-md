package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.typescripthost.DailyShadowResponseValidator
import java.io.ByteArrayOutputStream
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Boundary replay only; the separate integration test owns actual controller execution. */
class NativeTypeScriptDailyShadowPlannerTest {
    private fun registry(): CoreMetricRegistrySnapshot = TypeScriptDailyShadowProcessHost().use {
        TypeScriptDailyShadowTestSupport.registry(it)
    }
    private fun sample() = TypeScriptDailyShadowTestSupport.cases().first()
    private fun planner(registry: CoreMetricRegistrySnapshot, client: TypeScriptDailyShadowHostClient) =
        NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { registry },
            TypeScriptDailyShadowHostFactory { client }, Dispatchers.Default)

    private suspend fun rejected(reason: TypeScriptDailyShadowFailureReason, action: suspend () -> Unit) {
        try { action(); fail("candidate accepted malformed synthetic response") }
        catch (error: TypeScriptDailyShadowException) {
            assertEquals(reason, error.reason)
            assertEquals("typescript daily shadow failed", error.message)
            assertNull(error.cause)
        }
    }
    @Test fun immutableCapturesReplayExactInputsAndAllOrderedArtifactBytes() = runBlocking {
        val registry = registry()
        TypeScriptDailyShadowTestSupport.cases().forEach { sample ->
            val client = ReplayClient(sample)
            val actual = planner(registry, client).plan(sample.request())
            TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), actual)
            assertEquals(1, client.closes); assertEquals(0, client.cancels)
            assertEquals(4, client.acceptedInputs)
        }
    }
    @Test fun descriptorIdentityTypesCountsAndPlanAuthorityFailClosed() = runBlocking {
        val registry = registry(); val sample = sample()
        val mutations = listOf<Pair<String, (JsonObject) -> JsonObject>>(
            "artifactDescriptor" to { it.changed("relativePath", JsonPrimitive("wrong/path.md")) },
            "artifactDescriptor" to { it.changed("mediaType", JsonPrimitive("text/plain")) },
            "artifactDescriptor" to { it.changed("writeMode", JsonPrimitive("append")) },
            "artifactDescriptor" to { it.changed("artifactId", JsonPrimitive("0".repeat(64))) },
            "artifactDescriptor" to { it.changed("byteCountDecimal", JsonPrimitive("01")) },
            "artifactDescriptor" to { it.changed("byteCountDecimal", JsonPrimitive("8388609")) },
            "artifactDescriptor" to { it.changed("byteCountDecimal", JsonPrimitive("18446744073709551616")) },
            "artifactDescriptor" to { it.changed("byteCountDecimal", JsonPrimitive(1)) },
            "artifactDescriptor" to { it.changed("sha256", JsonPrimitive("0".repeat(64))) },
            "finishPlan" to { it.changed("profile", JsonPrimitive("android_analytical_v5")) },
            "finishPlan" to { it.changed("artifactCount", JsonPrimitive(3)) },
            "finishPlan" to { it.changed("totalByteCountDecimal", JsonPrimitive("0")) },
        )
        mutations.forEach { (operation, mutation) ->
            val client = ReplayClient(sample, mutate = { op, envelope ->
                if (op == operation) envelope.changed("result", mutation(envelope.getValue("result").jsonObject)).toString() else envelope.toString()
            })
            try { planner(registry, client).plan(sample.request()); fail("malicious metadata accepted") }
            catch (error: TypeScriptDailyShadowException) {
                assertTrue(error.reason in setOf(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE, TypeScriptDailyShadowFailureReason.INVALID_PLAN))
            }
            assertEquals(1, client.closes); assertEquals(1, client.cancels)
        }
    }
    @Test fun malformedResponseAndChunkMetadataAreRejectedWithoutErrorPayloads() = runBlocking {
        val registry = registry(); val sample = sample()
        val mutations = listOf<Pair<String, (JsonObject) -> String>>(
            "open" to { "{\"ok\":true,\"o\\u006b\":false,\"result\":null}" },
            "open" to { "{\"ok\":true,\"result\":{\"interfaceVersion\":1,\"interfaceVersion\":1}}" },
            "open" to { "\ud800" },
            "open" to { "x".repeat(98305) },
            "beginInput" to { it.changed("result", it.getValue("result").jsonObject.changed("upload", JsonPrimitive("wrong"))).toString() },
            "readSemanticResult" to { it.changed("result", it.getValue("result").jsonObject.changed("chunkBase64", JsonPrimitive("YR=="))).toString() },
            "readSemanticResult" to { it.changed("result", it.getValue("result").jsonObject.changed("offsetDecimal", JsonPrimitive("01"))).toString() },
            "readSemanticResult" to { it.changed("result", it.getValue("result").jsonObject.changed("chunkBase64", JsonPrimitive(""))).toString() },
        )
        for ((operation, mutation) in mutations) {
            val client = ReplayClient(sample, mutate = { op, envelope -> if (op == operation) mutation(envelope) else envelope.toString() })
            rejected(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(registry, client).plan(sample.request()) }
            assertEquals(1, client.closes); assertEquals(1, client.cancels)
        }
    }
    @Test fun ownSemanticIdentityClockDayFrontierAndUtf8AreValidatedBeforeRendering() = runBlocking {
        val registry = registry(); val sample = sample()
        val original = Json.parseToJsonElement(sample.text("semantic_result_utf8")).jsonObject
        val malicious = listOf(
            original.changed("session_id", JsonPrimitive("other-session")).toString().encodeToByteArray(),
            original.changed("state", JsonPrimitive("processing")).toString().encodeToByteArray(),
            original.changed("next_batch_index", JsonPrimitive(2)).toString().encodeToByteArray(),
            original.changed("days", JsonArray(emptyList())).toString().encodeToByteArray(),
            original.changed("days", JsonArray(listOf(original.getValue("days").jsonArray.single().jsonObject.changed("owner_date", JsonPrimitive("2026-03-16"))))).toString().encodeToByteArray(),
            sample.text("semantic_result_utf8").replaceFirst("{", "{\"state\":\"completed\",").encodeToByteArray(),
            byteArrayOf(0xc3.toByte(), 0x28),
        )
        malicious.forEach { bytes ->
            val client = ReplayClient(sample, semanticOverride = bytes)
            rejected(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(registry, client).plan(sample.request()) }
            assertEquals(2, client.acceptedInputs); assertEquals(1, client.cancels); assertEquals(1, client.closes)
        }
    }
    @Test fun unsupportedCaptureOrRegistryNeverCreatesHostAndWireScopeRemainsSkip() = runBlocking {
        val sample = sample(); var creates = 0
        val registry = registry()
        val requests = listOf(
            FrozenDailyAggregateExportRequest.capture(sample.data(), sample.settings().copy(executionSleepCaptureContext = null,
                executionSleepCaptureAuthorityIsFrozen = false), AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids()),
            FrozenDailyAggregateExportRequest.capture(sample.data(), sample.settings().copy(includeGranularData = true),
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids()),
        )
        val unused = NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { registry },
            TypeScriptDailyShadowHostFactory { creates++; error("must not create") })
        requests.forEach { request -> rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { unused.plan(request) } }
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) {
            NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { registry.copy(registrySha256 = "0".repeat(64)) },
                TypeScriptDailyShadowHostFactory { creates++; error("must not create") }).plan(sample.request())
        }
        assertEquals(0, creates)
        val client = ReplayClient(sample, mutate = { op, envelope -> if (op == "open")
            "{\"ok\":false,\"error\":{\"stage\":\"host\",\"code\":\"host_scope_unsupported\",\"message\":\"fixed\"}}" else envelope.toString() })
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { planner(registry, client).plan(sample.request()) }
        assertEquals(1, client.closes)
    }
    @Test fun parentCancellationInterruptsBlockingClientAndClosesOnlyOwnedSession() = cancellationProbe(false)
    @Test fun parentCancellationSurvivesNativeCancelledHostExceptionWithInterruptFlag() = cancellationProbe(true)
    private fun cancellationProbe(nativeEquivalent: Boolean) = runBlocking {
        val registry = registry(); val sample = sample(); val entered = CountDownLatch(1)
        val client = object : TypeScriptDailyShadowHostClient {
            @Volatile var closes = 0; @Volatile var cancels = 0
            override fun execute(controlJSON: String, chunkBase64: String): String {
                entered.countDown()
                try { CountDownLatch(1).await() }
                catch (error: InterruptedException) {
                    if (!nativeEquivalent) throw error
                    // Actual Android host execute closes, re-interrupts, then throws this fixed type.
                    // Reflection constructs only the private exception; no Context/RN/SDK is opened.
                    Thread.currentThread().interrupt()
                    val constructor = com.healthmd.typescripthost.HealthMdDailyShadowHost.HostException::class.java
                        .getDeclaredConstructor(String::class.java).apply { isAccessible = true }
                    throw constructor.newInstance("host_cancelled")
                }
                error("unreachable")
            }
            override fun cancel() { cancels++ }
            override fun close() { closes++ }
        }
        val job = launch(Dispatchers.Default) { planner(registry, client).plan(sample.request()) }
        try { assertTrue(entered.await(5, TimeUnit.SECONDS)); job.cancelAndJoin() }
        finally { job.cancelAndJoin() }
        assertTrue(job.isCancelled); assertEquals(1, client.closes); assertEquals(1, client.cancels)
    }
    @Test fun cleanupFailureCannotReplaceFixedPrimaryFailureAndGenericValidatorSharesOwner() = runBlocking {
        val registry = registry(); val sample = sample()
        val client = ReplayClient(sample, mutate = { _, _ -> "{}" }, failClose = true)
        rejected(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(registry, client).plan(sample.request()) }
        assertEquals(1, client.closes); assertEquals(1, client.cancels)
        DailyShadowResponseValidator.validateJson("{\"text\":\"" + "x".repeat(100000) + "\"}", 200000)
        try { DailyShadowResponseValidator.validateJson("{\"x\":1,\"\\u0078\":2}", 1024); fail("duplicate body accepted") }
        catch (error: DailyShadowResponseValidator.Failure) { assertEquals("host_output_invalid", error.message) }
    }

    private class ReplayClient(
        private val sample: TypeScriptDailyShadowCapturedCase,
        private val semanticOverride: ByteArray? = null,
        private val mutate: (String, JsonObject) -> String = { _, value -> value.toString() },
        private val failClose: Boolean = false,
    ) : TypeScriptDailyShadowHostClient {
        var closes = 0; var cancels = 0; var acceptedInputs = 0
        private val semantic get() = semanticOverride ?: sample.text("semantic_result_utf8").encodeToByteArray()
        private val plan = sample.plan()
        private var kind = ""; private var ordinal = 0; private var expectedCount = 0; private var expectedHash = ""
        private val input = ByteArrayOutputStream()
        private val upload = "a".repeat(64)
        private fun descriptor(bytes: ByteArray) = buildJsonObject { put("byteCountDecimal", bytes.size.toString()); put("sha256", sha256Hex(bytes)) }
        override fun execute(controlJSON: String, chunkBase64: String): String {
            val control = Json.parseToJsonElement(controlJSON).jsonObject
            val op = control.getValue("op").jsonPrimitive.content
            val result: JsonElement = when (op) {
                "open" -> buildJsonObject { put("interfaceVersion", 1) }
                "beginInput" -> {
                    kind = control.getValue("kind").jsonPrimitive.content
                    ordinal = control.getValue("ordinalDecimal").jsonPrimitive.content.toInt()
                    expectedCount = control.getValue("byteCountDecimal").jsonPrimitive.content.toInt()
                    expectedHash = control.getValue("sha256").jsonPrimitive.content; input.reset()
                    buildJsonObject { put("upload", upload); put("acceptedOffsetDecimal", "0") }
                }
                "appendInput" -> {
                    assertEquals(upload, control.getValue("upload").jsonPrimitive.content)
                    assertEquals(input.size().toString(), control.getValue("offsetDecimal").jsonPrimitive.content)
                    val bytes = Base64.getDecoder().decode(chunkBase64); assertTrue(bytes.size <= 65536); input.write(bytes)
                    buildJsonObject { put("acceptedOffsetDecimal", input.size().toString()) }
                }
                "commitInput" -> {
                    val expected = when (kind) {
                        "semantic_configuration" -> sample.text("semantic_configuration_utf8")
                        "semantic_batch" -> sample.texts("semantic_batches_utf8")[ordinal]
                        "render_configuration" -> sample.text("render_configuration_utf8")
                        else -> sample.texts("render_batches_utf8")[ordinal]
                    }.encodeToByteArray()
                    assertEquals(expectedCount, input.size()); assertEquals(expectedHash, sha256Hex(input.toByteArray()))
                    assertTrue("actual adapter bytes match immutable capture", expected.contentEquals(input.toByteArray()))
                    acceptedInputs++
                    when (kind) {
                        "semantic_batch" -> buildJsonObject { put("state", "completed"); put("nextBatchIndex", ordinal + 1); put("result", descriptor(semantic)) }
                        "render_batch" -> buildJsonObject { put("nextBatchIndex", ordinal + 1); put("finalBatchAccepted", true) }
                        else -> JsonNull
                    }
                }
                "semanticDescriptor" -> descriptor(semantic)
                "readSemanticResult", "readArtifact" -> {
                    val bytes = if (op == "readSemanticResult") semantic else Base64.getDecoder().decode(
                        plan.getValue("items").jsonArray[control.getValue("index").jsonPrimitive.int].jsonObject.getValue("content_base64").jsonPrimitive.content)
                    val offset = control.getValue("offsetDecimal").jsonPrimitive.content.toInt()
                    val count = control.getValue("maximumBytes").jsonPrimitive.int
                    buildJsonObject { put("offsetDecimal", offset.toString()); put("chunkBase64", Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, minOf(bytes.size, offset + count)))) }
                }
                "finishPlan" -> buildJsonObject {
                    put("schema", plan.getValue("schema")); put("artifactPlanVersion", plan.getValue("artifact_plan_version"))
                    put("requestId", plan.getValue("request_id")); put("sessionId", plan.getValue("session_id")); put("profile", plan.getValue("profile"))
                    put("artifactCount", plan.getValue("items").jsonArray.size); put("totalByteCountDecimal", plan.getValue("total_byte_count").jsonPrimitive.content)
                }
                "artifactDescriptor" -> {
                    val item = plan.getValue("items").jsonArray[control.getValue("index").jsonPrimitive.int].jsonObject
                    buildJsonObject {
                        for ((wire, native) in listOf("artifact_id" to "artifactId", "relative_path" to "relativePath", "media_type" to "mediaType", "write_mode" to "writeMode", "sha256" to "sha256")) put(native, item.getValue(wire))
                        put("byteCountDecimal", item.getValue("byte_count").jsonPrimitive.content)
                    }
                }
                "disposeSession" -> JsonNull
                else -> error("unexpected synthetic operation")
            }
            return mutate(op, buildJsonObject { put("ok", true); put("result", result) })
        }
        override fun cancel() { cancels++ }
        override fun close() { closes++; if (failClose) error("synthetic cleanup payload") }
    }
    companion object {
        private fun JsonObject.changed(key: String, value: JsonElement): JsonObject = JsonObject(toMutableMap().apply { put(key, value) })
    }
}
