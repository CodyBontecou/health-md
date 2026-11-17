package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import java.io.ByteArrayOutputStream
import java.nio.file.Files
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

/** Synthetic Direct UPDATE planning only: no writer, destination, provider, persisted job or OS store. */
class NativeTypeScriptDailyDirectUpdateShadowPlannerTest {
    private fun registry() = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
    private fun planner(registry: CoreMetricRegistrySnapshot, factory: TypeScriptDailyShadowHostFactory) =
        NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { registry }, factory, Dispatchers.Default)

    private fun updateCases(): List<JsonObject> {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-direct-update-native-capture-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(48613, bytes.size)
        assertEquals("c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588", sha256Hex(bytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        assertEquals("healthmd.migration_android_frozen_direct_update_native_capture", fixture.text("schema"))
        assertEquals(1, fixture.getValue("schema_version").jsonPrimitive.int)
        return fixture.getValue("cases").jsonArray.map { it.jsonObject }.also { assertEquals(2, it.size) }
    }

    @Test fun bothNativeCapturedFamiliesMatchOwnSemanticResultAndExactRustDirectUpdatePlanWhileAppendAndOverwriteStayExact() = runBlocking {
        val registry = registry()
        for (value in updateCases()) {
            val sample = TypeScriptDailyShadowCapturedCase(value)
            var captures = 0
            val data = run { captures++; sample.data() }
            val request = sample.request(data)
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val candidate = planner(registry, TypeScriptDailyShadowHostFactory {
                TypeScriptDailyShadowProcessHost().also(hosts::add)
            })
            val actual = candidate.planDirectUpdate(request)
            assertEquals(1, captures)
            assertSame(data, request.data)
            TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), actual)
            actual.items.forEachIndexed { index, item ->
                assertEquals(if (index == 0) ExportArtifactWriteMode.markdown_merge else ExportArtifactWriteMode.overwrite, item.writeMode)
            }
            val host = hosts.single()
            val expectedUploads = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
                sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                listOf("render_configuration" to sample.text("render_configuration_utf8")) +
                sample.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(expectedUploads.size, host.uploads.size)
            expectedUploads.zip(host.uploads).forEach { (expected, upload) ->
                assertEquals(expected.first, upload.first)
                assertArrayEquals(expected.second.encodeToByteArray(), upload.second)
            }
            val semantic = ByteArrayOutputStream()
            host.semanticReads.forEach { (offset, bytes) -> assertEquals(semantic.size(), offset); semantic.write(bytes) }
            assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), semantic.toByteArray())
            val native = value.getValue("native_update_corroboration").jsonObject
            assertEquals(1, native.getValue("capture_calls").jsonPrimitive.int)
            val nativeItems = native.getValue("items").jsonArray
            assertEquals(actual.items.size, nativeItems.size)
            nativeItems.zip(actual.items).forEach { (element, item) ->
                val original = element.jsonObject
                assertEquals(original.text("relative_path"), item.relativePath)
                assertEquals(if (original.text("format") == "MARKDOWN") "MERGE_MARKDOWN" else "OVERWRITE", original.text("write_mode"))
                assertEquals(original.text("byte_count").toULong(), item.byteCount)
                assertEquals(original.text("sha256"), item.sha256)
                assertArrayEquals(Base64.getDecoder().decode(original.text("content_base64")), item.content)
                // Actual direct UUIDs are not replaced by destination-neutral plan SHA identities.
                assertNotEquals(original.text("artifact_id"), item.artifactId)
            }
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
            assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
            val overwrite = TypeScriptDailyShadowTestSupport.cases().single { it.id == sample.id }
            val original = candidate.plan(overwrite.request(data))
            TypeScriptDailyShadowTestSupport.assertPlan(overwrite.plan(), original)
            assertTrue(original.items.all { it.writeMode == ExportArtifactWriteMode.overwrite })
            original.items.zip(actual.items).forEach { (old, append) ->
                assertArrayEquals(old.content, append.content)
                if (old.writeMode != append.writeMode) assertNotEquals(old.artifactId, append.artifactId)
                else assertEquals(old.artifactId, append.artifactId)
            }
            assertEquals(2, hosts.size)
            assertEquals(1, hosts.last().closeCalls); assertEquals(0, hosts.last().cancelCalls)
            assertFalse(hosts.last().isProcessAlive)
            val appendPath = TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-direct-append-native-capture-v1.json")
            val appendBytes = Files.readAllBytes(appendPath)
            assertEquals("e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f", sha256Hex(appendBytes))
            val appendValue = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(appendBytes)).jsonObject
                .getValue("cases").jsonArray.map { it.jsonObject }.single { it.text("id") == sample.id }
            val retainedAppend = candidate.planAppend(request)
            TypeScriptDailyShadowTestSupport.assertPlan(TypeScriptDailyShadowCapturedCase(appendValue).plan(), retainedAppend)
            assertEquals(3, hosts.size)
            assertEquals(1, hosts.last().closeCalls); assertEquals(0, hosts.last().cancelCalls)
            assertFalse(hosts.last().isProcessAlive)
        }
    }

    @Test fun directUpdateRejectsWrongModePathIdentityAndDigestWithoutReturningAPlan() = runBlocking {
        val registry = registry()
        val sample = TypeScriptDailyShadowCapturedCase(updateCases().first())
        val faults = listOf(
            Triple("writeMode", "overwrite", TypeScriptDailyShadowFailureReason.INVALID_PLAN),
            Triple("writeMode", "append", TypeScriptDailyShadowFailureReason.INVALID_PLAN),
            Triple("secondWriteMode", "markdown_merge", TypeScriptDailyShadowFailureReason.INVALID_PLAN),
            Triple("relativePath", "wrong/path.md", TypeScriptDailyShadowFailureReason.INVALID_PLAN),
            Triple("artifactId", "0".repeat(64), TypeScriptDailyShadowFailureReason.INVALID_PLAN),
            Triple("sha256", "0".repeat(64), TypeScriptDailyShadowFailureReason.INVALID_RESPONSE),
        )
        for ((field, replacement, reason) in faults) {
            val backend = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val raw = backend.execute(controlJSON, chunkBase64)
                    val control = Json.parseToJsonElement(controlJSON).jsonObject
                    if (control.text("op") != "artifactDescriptor") return raw
                    if (field == "secondWriteMode" && control.getValue("index").jsonPrimitive.int != 1) return raw
                    val envelope = Json.parseToJsonElement(raw).jsonObject
                    val result = envelope.getValue("result").jsonObject
                    return JsonObject(envelope.toMutableMap().apply {
                        put("result", JsonObject(result.toMutableMap().apply { put(if (field == "secondWriteMode") "writeMode" else field, JsonPrimitive(replacement)) }))
                    }).toString()
                }
                override fun cancel() = backend.cancel()
                override fun close() = backend.close()
            }
            rejected(reason) { planner(registry, TypeScriptDailyShadowHostFactory { client }).planDirectUpdate(sample.request()) }
            assertEquals(1, backend.cancelCalls); assertEquals(1, backend.closeCalls)
            assertFalse(backend.isProcessAlive)
        }
    }

    @Test fun directUpdateRefusesNonShadowPinsAndUnsupportedCaptureBeforeRegistryOrHost() = runBlocking {
        val sample = TypeScriptDailyShadowTestSupport.cases().first()
        val settings = sample.settings()
        var registryReads = 0
        var hostCreates = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(
            TypeScriptDailyShadowRegistryProvider { registryReads++; error("must not read registry") },
            TypeScriptDailyShadowHostFactory { hostCreates++; error("must not allocate host") }, Dispatchers.Default)
        val requests = listOf(ExportEngineMode.legacy, ExportEngineMode.rust).map { mode ->
            FrozenDailyAggregateExportRequest.capture(sample.data(), settings, AndroidExportProfile.android_frozen_v4, mode, sample.ids())
        } + listOf(ExportEngineMode.shadow, ExportEngineMode.rust).map { engine ->
            val pin = testPin(engine).copy(ianaTimeZone = settings.executionSleepCaptureContext!!.zoneId.id)
            val request = FrozenDailyAggregateExportRequest.capture(sample.data(), settings.copy(executionEnginePin = pin),
                AndroidExportProfile.android_frozen_v4, engine, sample.ids())
            assertSame(pin, request.suppliedPin)
            assertEquals(ExportEnginePinCodec.encodeCanonical(pin), ExportEnginePinCodec.encodeCanonical(requireNotNull(request.suppliedPin)))
            request
        } + listOf(
            settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false),
            settings.copy(includeGranularData = true),
        ).map { FrozenDailyAggregateExportRequest.capture(sample.data(), it,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids()) }
        val otherProfile = AndroidExportProfile.android_analytical_v5
        val otherSettings = settings.copy(executionSleepCaptureContext = settings.executionSleepCaptureContext!!.copy(
            exportProfileID = otherProfile.publicProfileId))
        val otherRequest = FrozenDailyAggregateExportRequest.capture(sample.data(), otherSettings,
            otherProfile, ExportEngineMode.shadow, sample.ids())
        for (request in requests + otherRequest) rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planDirectUpdate(request) }
        assertEquals(0, registryReads)
        assertEquals(0, hostCreates)
    }

    @Test fun directUpdateParentCancellationClosesAndCancelsOnlyOwnedHost() = runBlocking {
        val entered = CountDownLatch(1)
        var closes = 0
        var cancels = 0
        val client = object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String {
                assertEquals("android_frozen_v4_daily_direct_update_shadow", Json.parseToJsonElement(controlJSON).jsonObject.text("operation"))
                entered.countDown()
                CountDownLatch(1).await()
                error("unreachable")
            }
            override fun close() { closes++ }
            override fun cancel() { cancels++ }
        }
        val candidate = planner(registry(), TypeScriptDailyShadowHostFactory { client })
        val job = launch(Dispatchers.Default) { candidate.planDirectUpdate(TypeScriptDailyShadowTestSupport.cases().first().request()) }
        try { assertTrue(entered.await(5, TimeUnit.SECONDS)); job.cancelAndJoin() }
        finally { job.cancelAndJoin() }
        assertTrue(job.isCancelled)
        assertEquals(1, cancels)
        assertEquals(1, closes)
    }

    private suspend fun rejected(reason: TypeScriptDailyShadowFailureReason, action: suspend () -> Unit) {
        try { action(); fail("Direct UPDATE candidate accepted unsupported input") }
        catch (error: TypeScriptDailyShadowException) {
            assertEquals(reason, error.reason)
            assertEquals("typescript daily shadow failed", error.message)
            assertNull(error.cause)
        }
    }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
