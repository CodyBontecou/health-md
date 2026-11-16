package com.healthmd.export

import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/** Empty provider capture -> existing runner failure -> opt-in shadow; no actual network/SDK/store. */
class APITypeScriptFailureShadowObserverIntegrationTest {
    @Test fun emptyProviderIsFilteredAndBothShadowBranchesCompareOwnRealCandidateThenDeliverFailure() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val fixtures = TypeScriptApiFailureFixture.cases().filter { it.request().failedDateDetails.single().errorDetails == null }
        assertEquals(2, fixtures.size)
        for (fixture in fixtures) for (rustFailure in listOf(false, true)) {
            val h = Harness(fixture, rustFailure)
            var calls = 0; lateinit var client: TypeScriptDailyShadowProcessHost
            val candidate = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } })
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            val comparing = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { request ->
                calls++; assertTrue(request.records.isEmpty()); assertEquals(1, request.failedDateDetails.size)
                assertNull(request.failedDateDetails.single().errorDetails); candidate.plan(request)
            }, TypeScriptApiShadowEvidenceSink(evidence::add))
            h.observer = APITypeScriptShadowObserver { request, plan -> assertSame(h.chosen, plan); comparing.observe(request, plan) }
            val result = h.runner().exportDates(h.dates, h.settings)
            assertEquals(0, result.successCount); assertEquals(1, result.totalCount)
            assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
            assertEquals(1, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls); assertEquals(1, calls)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            ApiShadowFixture.assertPlan(fixture.value.getValue("native_api_plan").jsonObject, requireNotNull(h.chosen))
            h.assertPosts(1)
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
            for ((kind, bytes) in client.uploads) {
                val text = TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
                assertFalse(text.contains(ENDPOINT)); assertFalse(text.contains(AUTH))
                if (kind == "semantic_batch") {
                    val root = kotlinx.serialization.json.Json.parseToJsonElement(text) as kotlinx.serialization.json.JsonObject
                    assertEquals("[]", root.getValue("records").toString()); assertEquals("[]", root.getValue("owner_dates").toString())
                }
            }
            if (rustFailure) assertTrue(h.diagnostics.single() is ShadowRustFailureDiagnostic)
            else assertTrue((h.diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
        }
    }

    @Test fun durableFailureDeliveryReplaysExactBytesWithoutCaptureOrReobservation() = runTest {
        val fixture = nullFixture(); val h = Harness(fixture); val store = MemoryStore(h.events); h.store = store
        var observations = 0
        h.observer = APITypeScriptShadowObserver { request, plan -> observations++; assertTrue(request.records.isEmpty()); assertSame(h.chosen, plan) }
        h.failUpload = true
        val runner = h.runner(); val id = "11111111-2222-3333-4444-555555555555"
        runner.exportDates(h.dates, h.settings, durableOperationId = id, durableSettingsSnapshotJson = "failure-settings-v1")
        val first = requireNotNull(store.current)
        assertTrue(first.recordDates.isEmpty()); assertEquals(1, first.captureFailures.size)
        assertEquals(ExportFailureReason.NO_HEALTH_DATA, first.captureFailures.single().reason)
        assertNull(first.enginePinJson); assertEquals("failure-settings-v1", first.settingsSnapshotJson)
        assertEquals(0, first.acknowledgedBatchCount)
        assertTrue(requireNotNull(h.chosen).items.single().content.contentEquals(first.batches.single().bytes))
        assertTrue(h.events.indexOf("observe") < h.events.indexOf("create")); assertTrue(h.events.indexOf("create") < h.events.indexOf("post"))
        h.failUpload = false
        val delivered = runner.exportDates(h.dates, h.settings, durableOperationId = id, durableSettingsSnapshotJson = "failure-settings-v1")
        assertEquals(0, delivered.successCount); assertEquals(ExportFailureReason.NO_HEALTH_DATA, delivered.failedDateDetails.single().reason)
        assertEquals(1, requireNotNull(store.current).acknowledgedBatchCount)
        assertEquals(1, observations); assertEquals(1, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls)
        h.assertPosts(2)
    }

    @Test fun previewAndDiagnosticFaultsKeepEmptyCaptureAndFailureBodySemantics() = runTest {
        val preview = Harness(nullFixture()); var observations = 0
        preview.observer = APITypeScriptShadowObserver { request, plan -> observations++; assertTrue(request.records.isEmpty()); assertSame(preview.chosen, plan) }
        preview.runner().previewDates(preview.dates, preview.settings)
        assertEquals(1, observations); assertEquals(1, preview.captures); assertTrue(preview.posts.isEmpty())
        for (kind in listOf("fault", "child_cancel", "sink")) {
            val h = Harness(nullFixture())
            h.observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                if (kind == "child_cancel") throw CancellationException("synthetic child")
                if (kind == "fault") throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                requireNotNull(h.chosen)
            }, TypeScriptApiShadowEvidenceSink { if (kind == "sink") error("synthetic sink") })
            val result = h.runner().exportDates(h.dates, h.settings)
            assertEquals(0, result.successCount); assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
            assertEquals(1, h.captures); h.assertPosts(1)
        }
    }

    @Test fun cancellationClosesOwnedFailureCandidateAndStopsBeforePostOrJournal() = runTest {
        val h = Harness(nullFixture()); h.store = MemoryStore(h.events)
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val entered = CompletableDeferred<Unit>()
        val client = object : TypeScriptDailyShadowHostClient {
            @Volatile var closes = 0; @Volatile var cancels = 0
            override fun execute(controlJSON: String, chunkBase64: String): String { entered.complete(Unit); java.util.concurrent.CountDownLatch(1).await(); error("unreachable") }
            override fun cancel() { cancels++ }
            override fun close() { closes++ }
        }
        h.observer = ComparingTypeScriptApiShadowObserver(NativeTypeScriptApiShadowPlanner(
            TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }))
        val job = launch { h.runner().exportDates(h.dates, h.settings, durableOperationId = "11111111-2222-3333-4444-555555555555") }
        entered.await(); job.cancelAndJoin()
        assertTrue(job.isCancelled); assertEquals(1, client.closes); assertEquals(1, client.cancels)
        assertTrue(h.posts.isEmpty()); assertFalse(h.events.contains("create"))
    }

    private class Harness(val fixture: TypeScriptApiFailureFixture, val rustFailure: Boolean = false) {
        private val frozen = fixture.request()
        val dates = frozen.requestedDates
        val settings = frozen.settings.copy(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = ENDPOINT)
        var chosen: ExportArtifactPlan? = null
        var captures = 0; var nativeCalls = 0; var rustCalls = 0
        var observer: APITypeScriptShadowObserver? = null
        var store: APIExportOperationStore? = null
        var failUpload = false
        val events = mutableListOf<String>(); val posts = mutableListOf<String>(); val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        fun runner() = APIEndpointExportRunner(
            captureSource = object : APIExportCaptureSource {
                override fun isBeforeFirstUnlock() = false
                override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData {
                    captures++
                    // A legitimate empty provider result, never a successful placeholder record.
                    return HealthData(date).also { assertFalse(it.hasAnyData) }
                }
            },
            envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
            uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?, requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    assertEquals(ENDPOINT, endpointUrl); assertEquals(AUTH, authorizationHeader); assertTrue(requestHeaders.isEmpty())
                    events += "post"; posts += payload
                    if (failUpload) throw APIExportClientException(ExportFailureReason.NETWORK_ERROR, false, message = "synthetic failure")
                    return APIExportUploadResult(202)
                }
            },
            credentialStore = object : APIExportCredentialStore {
                override suspend fun authorizationHeader() = AUTH
                override suspend fun hasAuthorization() = true
                override suspend fun saveAuthorization(value: String) = Unit
                override suspend fun clearAuthorization() = Unit
                override suspend fun requestConfiguration(endpointUrl: String) = APIExportRequestConfiguration(endpointUrl, AUTH, emptyList(), "a".repeat(64))
            },
            policyResolver = APIExportEnginePolicyResolver { ResolvedExportEnginePolicy(ExportEngineMode.shadow, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4) },
            nativePlanner = APIExportNativePlanBuilder { request ->
                nativeCalls++; assertTrue(request.records.isEmpty()); assertEquals(ExportFailureReason.NO_HEALTH_DATA, request.failedDateDetails.single().reason)
                ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request).also { chosen = it }
            },
            rustPlanner = APIExportRustPlanner { request ->
                rustCalls++; if (rustFailure) error("synthetic Rust unavailable")
                APIExportRustPlan(testPin(request.mode).copy(ianaTimeZone = "UTC"), fixture.plan())
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { frozen.ids },
            clock = { frozen.exportedAt }, zoneIdProvider = { ZoneId.of("UTC") }, maxDaysPerBatch = frozen.maxDaysPerBatch,
            maxEncodedBytes = frozen.maxEncodedBytes, operationStore = store,
            typeScriptShadowObserver = observer?.let { actual -> APITypeScriptShadowObserver { request, plan -> events += "observe"; actual.observe(request, plan) } },
        )
        fun assertPosts(count: Int) { assertEquals(count, posts.size); posts.forEach { assertTrue(requireNotNull(chosen).items.single().content.contentEquals(it.encodeToByteArray())) } }
    }
    private class MemoryStore(private val events: MutableList<String>) : APIExportOperationStore {
        var current: DurableAPIExportOperation? = null
        override suspend fun load(operationId: String) = current
        override suspend fun create(operation: DurableAPIExportOperation) { events += "create"; current = operation }
        override suspend fun acknowledge(operationId: String, expectedFrontier: Int) { assertEquals(expectedFrontier, current!!.acknowledgedBatchCount); current = current!!.copy(acknowledgedBatchCount = expectedFrontier + 1) }
        override suspend fun delete(operationId: String) { current = null }
    }
    companion object {
        private const val ENDPOINT = "https://synthetic.invalid/failure-shadow"
        private const val AUTH = "Bearer synthetic-failure-shadow"
        private fun nullFixture() = TypeScriptApiFailureFixture.cases().first { it.request().failedDateDetails.single().errorDetails == null }
    }
}
