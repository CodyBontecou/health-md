package com.healthmd.domain.exportengine

import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.ExportFailureReason
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class NativeTypeScriptApiShadowPlannerTest {
    private fun registry() = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
    @Test fun apiAndHelperMetadataAreBothValidatedBeforeReturningAnyPlan() = runBlocking {
        val registry = registry(); val request = ApiShadowFixture.cases().first().request()
        for (index in 0..1) for (field in listOf("relativePath", "mediaType", "writeMode", "artifactId", "byteCountDecimal", "sha256")) {
            val delegate = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val response = delegate.execute(controlJSON, chunkBase64)
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    if (command.getValue("op").jsonPrimitive.content != "artifactDescriptor" ||
                        command.getValue("index").jsonPrimitive.int != index) return response
                    val envelope = Json.parseToJsonElement(response).jsonObject
                    val item = envelope.getValue("result").jsonObject.toMutableMap()
                    item[field] = JsonPrimitive(if (field == "byteCountDecimal") (if (index == 0) "8388609" else "33554433") else "invalid")
                    return JsonObject(envelope.toMutableMap().apply { put("result", JsonObject(item)) }).toString()
                }
                override fun cancel() = delegate.cancel()
                override fun close() = delegate.close()
            }
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }).plan(request)
                fail("malformed full plan accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertTrue(error.reason in setOf(TypeScriptDailyShadowFailureReason.INVALID_PLAN, TypeScriptDailyShadowFailureReason.INVALID_RESPONSE))
            }
            assertEquals(1, delegate.closeCalls); assertEquals(1, delegate.cancelCalls); assertFalse(delegate.isProcessAlive)
        }
    }
    @Test fun missingExplicitClockAndMismatchedRegistrySkipBeforeHostCreation() = runBlocking {
        val fixture = ApiShadowFixture.cases().first(); val original = fixture.request(); var creates = 0
        val missing = FrozenAPIExportRequest.capture(original.requestedDates, original.records, emptyList(),
            original.settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false),
            original.mode, original.ids, original.calendarTimeZone, original.exportedAt)
        val registry = registry()
        val failureOnly = FrozenAPIExportRequest.capture(original.requestedDates, emptyList(),
            // The characterized UTC NO_HEALTH_DATA outcome is now supported; other reasons remain closed.
            listOf(FailedDateDetail(original.requestedDates.single(), ExportFailureReason.UNKNOWN)),
            original.settings, original.mode, original.ids, original.calendarTimeZone, original.exportedAt)
        // Adjacent two-success days are now admitted; non-adjacent scope remains closed.
        val secondDay = original.records.single().copy(date = original.records.single().date.plusDays(2))
        val multiDay = FrozenAPIExportRequest.capture(original.requestedDates + secondDay.date,
            original.records + secondDay, emptyList(), original.settings, original.mode, original.ids,
            original.calendarTimeZone, original.exportedAt)
        val pinned = listOf(ExportEngineMode.shadow, ExportEngineMode.rust).map { mode ->
            val pin = testPin(mode).copy(ianaTimeZone = original.calendarTimeZone)
            assertTrue(ExportEnginePinCodec.isStructurallyValid(pin))
            val encoded = ExportEnginePinCodec.encodeCanonical(pin)
            val request = FrozenAPIExportRequest.capture(original.requestedDates, original.records, emptyList(),
                original.settings.copy(executionEnginePin = pin), pin.engine, original.ids,
                original.calendarTimeZone, original.exportedAt)
            assertSame(pin, request.suppliedPin)
            assertEquals(encoded, ExportEnginePinCodec.encodeCanonical(requireNotNull(request.suppliedPin)))
            request to encoded
        }
        for (request in listOf(missing, failureOnly, multiDay) + pinned.map { it.first }) {
            var registryCalls = 0
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registryCalls++; registry },
                    TypeScriptDailyShadowHostFactory { creates++; error("must not create") }).plan(request)
                fail("unsupported scope accepted")
            } catch (error: TypeScriptDailyShadowException) { assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason) }
            assertEquals(0, registryCalls)
        }
        pinned.forEach { (request, encoded) ->
            assertEquals(encoded, ExportEnginePinCodec.encodeCanonical(requireNotNull(request.suppliedPin)))
            assertEquals(request.mode, request.suppliedPin?.engine)
        }
        try {
            NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry.copy(registrySha256 = "0".repeat(64)) },
                TypeScriptDailyShadowHostFactory { creates++; error("must not create") }).plan(original)
            fail("mismatched registry accepted")
        } catch (error: TypeScriptDailyShadowException) { assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason) }
        assertEquals(0, creates)
    }
    @Test fun parentCancellationPreservesInterruptionAndClosesOwnedClientExactlyOnce() = runBlocking {
        val registry = registry(); val request = ApiShadowFixture.cases().first().request(); val entered = CountDownLatch(1)
        val client = object : TypeScriptDailyShadowHostClient {
            @Volatile var closes = 0; @Volatile var cancels = 0
            override fun execute(controlJSON: String, chunkBase64: String): String {
                entered.countDown(); CountDownLatch(1).await(); error("unreachable")
            }
            override fun cancel() { cancels++ }
            override fun close() { closes++ }
        }
        val job = launch(Dispatchers.Default) {
            NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }).plan(request)
        }
        try { assertTrue(entered.await(5, TimeUnit.SECONDS)); job.cancelAndJoin() }
        finally { job.cancelAndJoin() }
        assertTrue(job.isCancelled); assertEquals(1, client.closes); assertEquals(1, client.cancels)
    }
}
