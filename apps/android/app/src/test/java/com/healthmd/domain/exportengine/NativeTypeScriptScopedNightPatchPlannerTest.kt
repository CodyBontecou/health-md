package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.data.export.ScopedNightPatchInput
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Exact measured JNI input tuples -> real persistent Node controller, no capture/destination/SDK. */
class NativeTypeScriptScopedNightPatchPlannerTest {
    private fun cases(): List<JsonObject> {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/scoped-night-note-native-inputs-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(14353, bytes.size)
        assertEquals("eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5", sha256Hex(bytes))
        val corpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        assertEquals("healthmd.migration_scoped_android_night_note_inputs", corpus.text("schema"))
        return corpus.getValue("cases").jsonArray.map { it.jsonObject }.also { assertEquals(8, it.size) }
    }
    private fun input(value: JsonObject): ScopedNightPatchInput {
        assertEquals("ANDROID_FROZEN_V4", value.text("profile"))
        return ScopedNightPatchInput(CoreMetricRegistryProfile.ANDROID_FROZEN_V4, value.text("record_json_utf8"),
            value.text("calendar_timezone"), value.text("bases_utf8"), value.text("markdown_utf8"),
            value.getValue("selected_properties").jsonArray.map { it.jsonPrimitive.content },
            value.getValue("inject_sections").jsonPrimitive.boolean)
    }
    private fun planner(client: TypeScriptDailyShadowHostClient) = NativeTypeScriptScopedNightPatchPlanner(
        TypeScriptDailyShadowHostFactory { client }, Dispatchers.Default)

    @Test fun allEightMeasuredNativeTuplesProduceExactOwnedPatchBytesThroughActualController() = runBlocking {
        for (sample in cases()) {
            val native = input(sample)
            val host = TypeScriptDailyShadowProcessHost()
            val actual = planner(host).prepare(native)
            val expected = sample.text("actual_patch_utf8").encodeToByteArray()
            assertArrayEquals(expected, actual)
            assertEquals(sample.text("actual_patch_sha256"), sha256Hex(actual))
            assertEquals(1, host.uploads.size)
            val upload = host.uploads.single()
            assertEquals("scoped_note_input", upload.first)
            assertTrue(upload.second.size <= 262144)
            val wire = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(upload.second)).jsonObject
            assertEquals(setOf("profile", "calendar_timezone", "record_json", "bases", "markdown", "selected_properties", "inject_sections"), wire.keys)
            assertEquals("android_frozen_v4", wire.text("profile")); assertEquals(native.calendarTimezone, wire.text("calendar_timezone"))
            assertEquals(native.recordJson, wire.text("record_json")); assertEquals(native.bases, wire.text("bases")); assertEquals(native.markdown, wire.text("markdown"))
            assertEquals(native.selectedProperties, wire.getValue("selected_properties").jsonArray.map { it.jsonPrimitive.content })
            assertEquals(native.injectSections, wire.getValue("inject_sections").jsonPrimitive.boolean)
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
            assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
        }
    }

    @Test fun unsupportedClockProfileAndOversizeOrMalformedNativeInputNeverAllocatesHost() = runBlocking {
        val native = input(cases().first())
        var creates = 0
        val candidate = NativeTypeScriptScopedNightPatchPlanner(TypeScriptDailyShadowHostFactory { creates++; error("must not allocate") })
        fun changed(profile: CoreMetricRegistryProfile = native.profile, zone: String = native.calendarTimezone,
            record: String = native.recordJson) = ScopedNightPatchInput(profile, record, zone, native.bases, native.markdown,
                native.selectedProperties, native.injectSections)
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.prepare(changed(profile = CoreMetricRegistryProfile.ANDROID_ANALYTICAL_V5)) }
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.prepare(changed(zone = "America/Los_Angeles")) }
        rejected(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE) { candidate.prepare(changed(record = "x".repeat(262145))) }
        rejected(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { candidate.prepare(changed(record = "\ud800")) }
        assertEquals(0, creates)
    }

    @Test fun corruptDescriptorAndReadoutFailClosedAndDisposeOnlyOwnedClient() = runBlocking {
        val native = input(cases().first())
        val faults = listOf(
            Triple("notePatchDescriptor", "byteCountDecimal", "0"),
            Triple("notePatchDescriptor", "byteCountDecimal", "01"),
            Triple("notePatchDescriptor", "byteCountDecimal", "8388609"),
            Triple("notePatchDescriptor", "sha256", "0".repeat(64)),
            Triple("readNotePatch", "offsetDecimal", "01"),
            Triple("readNotePatch", "chunkBase64", "YR=="),
        )
        for ((target, field, value) in faults) {
            val backend = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val raw = backend.execute(controlJSON, chunkBase64)
                    if (Json.parseToJsonElement(controlJSON).jsonObject.text("op") != target) return raw
                    val envelope = Json.parseToJsonElement(raw).jsonObject
                    return JsonObject(envelope.toMutableMap().apply {
                        put("result", JsonObject(envelope.getValue("result").jsonObject.toMutableMap().apply { put(field, JsonPrimitive(value)) }))
                    }).toString()
                }
                override fun cancel() = backend.cancel()
                override fun close() = backend.close()
            }
            rejected(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(client).prepare(native) }
            assertEquals(1, backend.closeCalls); assertEquals(1, backend.cancelCalls); assertFalse(backend.isProcessAlive)
        }
    }

    @Test fun failedInputCommitPublishesNoDescriptorAndRetainsFixedDomainFailure() = runBlocking {
        val backend = TypeScriptDailyShadowProcessHost()
        val calls = mutableListOf<String>()
        val client = object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String {
                val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op"); calls += op
                if (op == "commitInput") return "{\"ok\":false,\"error\":{\"stage\":\"render\",\"code\":\"render_presentation_mismatch\",\"message\":\"fixed\"}}"
                return backend.execute(controlJSON, chunkBase64)
            }
            override fun cancel() = backend.cancel()
            override fun close() = backend.close()
        }
        rejected(TypeScriptDailyShadowFailureReason.DOMAIN_REJECTED) { planner(client).prepare(input(cases().first())) }
        assertFalse(calls.contains("notePatchDescriptor")); assertFalse(calls.contains("readNotePatch"))
        assertEquals(1, backend.closeCalls); assertEquals(1, backend.cancelCalls); assertFalse(backend.isProcessAlive)
    }

    @Test fun actualParentCancellationAndNativeCancelledWrapperCloseExactlyOnce() = runBlocking {
        for (nativeEquivalent in listOf(false, true)) {
            val entered = CountDownLatch(1)
            var closes = 0; var cancels = 0
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    entered.countDown()
                    try { CountDownLatch(1).await() }
                    catch (error: InterruptedException) {
                        if (!nativeEquivalent) throw error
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
            val native = input(cases().first())
            val job = launch(Dispatchers.Default) { planner(client).prepare(native) }
            try { assertTrue(entered.await(5, TimeUnit.SECONDS)); job.cancelAndJoin() }
            finally { job.cancelAndJoin() }
            assertTrue(job.isCancelled); assertEquals(1, cancels); assertEquals(1, closes)
        }
    }

    private suspend fun rejected(reason: TypeScriptDailyShadowFailureReason, action: suspend () -> Unit) {
        try { action(); fail("scoped patch candidate accepted invalid input or output") }
        catch (error: TypeScriptDailyShadowException) {
            assertEquals(reason, error.reason); assertEquals("typescript daily shadow failed", error.message); assertNull(error.cause)
        }
    }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
}
