package com.healthmd.export

import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/** Two synthetic provider outcomes, real native plan and TS candidate; fake HTTP/credential/store ports. */
class APITypeScriptMixedShadowObserverIntegrationTest {
    @Test fun mixedCaptureComparesRealCandidateAndDeliversUnchangedNativeBatchesInBothShadowBranches() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val fixtures = TypeScriptMixedApiFixture.cases().filter { it.request().failedDateDetails.single().errorDetails == null }
        assertEquals(10, fixtures.size)
        for (fixture in fixtures) for (rustFailure in listOf(false, true)) {
            val h = Harness(fixture, rustFailure)
            var candidates = 0
            val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            val candidate = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(clients::add) })
            val comparing = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { request ->
                candidates++; assertSame(h.captured, request.records.single())
                assertEquals(2, request.requestedDates.size); assertEquals(1, request.failedDateDetails.size)
                assertNull(request.failedDateDetails.single().errorDetails); candidate.plan(request)
            }, TypeScriptApiShadowEvidenceSink(evidence::add))
            h.observer = APITypeScriptShadowObserver { request, plan -> assertSame(h.chosen, plan); comparing.observe(request, plan) }
            val result = h.runner().exportDates(h.dates, h.settings)
            assertEquals(1, result.successCount); assertEquals(2, result.totalCount)
            assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
            assertEquals(h.dates.last(), result.failedDateDetails.single().date)
            assertEquals(2, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls); assertEquals(1, candidates)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            TypeScriptMixedApiFixture.assertPlan(fixture.value.getValue("native_api_plan").jsonObject, requireNotNull(h.chosen))
            h.assertPosts(requireNotNull(h.chosen).items.map { it.content.decodeToString() })
            assertEquals(1, clients.single().closeCalls); assertEquals(0, clients.single().cancelCalls)
            assertFalse(clients.single().isProcessAlive)
            for ((_, bytes) in clients.single().uploads) {
                val text = TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
                assertFalse(text.contains(ENDPOINT)); assertFalse(text.contains(AUTH))
            }
            if (rustFailure) assertTrue(h.diagnostics.single() is ShadowRustFailureDiagnostic)
            else assertTrue((h.diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
        }
    }

    @Test fun splitDurableReplayResumesOnlyUnacknowledgedFailureBatchWithoutRecaptureOrObservation() = runTest {
        val fixture = nullFixtures().first { it.request().maxDaysPerBatch == 1 }
        val h = Harness(fixture); val store = MemoryStore(h.events); h.store = store; h.failAtPost = 2
        var observations = 0
        h.observer = APITypeScriptShadowObserver { request, plan ->
            observations++; assertEquals(1, request.records.size); assertSame(h.chosen, plan)
        }
        val runner = h.runner(); val id = "11111111-2222-3333-4444-555555555555"
        runner.exportDates(h.dates, h.settings, durableOperationId = id, durableSettingsSnapshotJson = "mixed-settings-v1")
        val prepared = requireNotNull(store.current)
        assertEquals(2, prepared.batches.size); assertEquals(1, prepared.acknowledgedBatchCount)
        assertEquals(setOf(h.dates.first()), prepared.recordDates)
        assertEquals(1, prepared.captureFailures.size); assertEquals(ExportFailureReason.NO_HEALTH_DATA, prepared.captureFailures.single().reason)
        assertEquals("mixed-settings-v1", prepared.settingsSnapshotJson); assertNull(prepared.enginePinJson)
        val bodies = requireNotNull(h.chosen).items.map { it.content.decodeToString() }
        prepared.batches.zip(bodies).forEach { (batch, body) -> assertTrue(batch.bytes.contentEquals(body.encodeToByteArray())) }
        assertTrue(h.events.indexOf("observe") < h.events.indexOf("create")); assertTrue(h.events.indexOf("create") < h.events.indexOf("post"))
        h.assertPosts(bodies)
        val result = runner.exportDates(h.dates, h.settings, durableOperationId = id, durableSettingsSnapshotJson = "mixed-settings-v1")
        assertEquals(1, result.successCount); assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
        assertEquals(2, requireNotNull(store.current).acknowledgedBatchCount)
        assertEquals(1, observations); assertEquals(2, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls)
        h.assertPosts(bodies + bodies.last())
        assertEquals(prepared.settingsSnapshotJson, requireNotNull(store.current).settingsSnapshotJson)
        assertEquals(prepared.enginePinJson, requireNotNull(store.current).enginePinJson)
    }

    @Test fun optionalCandidateAndEvidenceFaultsLeaveMixedNativeUploadAndPreviewSemanticsIntact() = runTest {
        val fixture = nullFixtures().first { it.request().maxEncodedBytes == 1uL }
        for (kind in listOf("default", "fault", "child_cancel", "sink")) {
            val h = Harness(fixture)
            if (kind != "default") h.observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                if (kind == "child_cancel") throw CancellationException("synthetic child cancellation")
                if (kind == "fault") throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                requireNotNull(h.chosen)
            }, TypeScriptApiShadowEvidenceSink { if (kind == "sink") error("synthetic diagnostic failure") })
            val result = h.runner().exportDates(h.dates, h.settings)
            assertEquals(1, result.successCount); assertEquals(2, h.captures)
            h.assertPosts(requireNotNull(h.chosen).items.map { it.content.decodeToString() })
        }
        val preview = Harness(fixture); var observations = 0
        preview.observer = APITypeScriptShadowObserver { request, plan ->
            observations++; assertEquals(2, request.requestedDates.size); assertSame(preview.chosen, plan)
        }
        preview.runner().previewDates(preview.dates, preview.settings)
        assertEquals(1, observations); assertEquals(2, preview.captures); assertTrue(preview.posts.isEmpty())
    }

    private class Harness(val fixture: TypeScriptMixedApiFixture, val rustFailure: Boolean = false) {
        private val frozen = fixture.request()
        val dates = frozen.requestedDates
        val captured = frozen.records.single()
        val settings = frozen.settings.copy(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = ENDPOINT)
        var chosen: ExportArtifactPlan? = null
        var captures = 0; var nativeCalls = 0; var rustCalls = 0
        var observer: APITypeScriptShadowObserver? = null
        var store: APIExportOperationStore? = null
        var failAtPost: Int? = null
        val events = mutableListOf<String>(); val posts = mutableListOf<String>(); val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        fun runner() = APIEndpointExportRunner(
            captureSource = object : APIExportCaptureSource {
                override fun isBeforeFirstUnlock() = false
                override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData {
                    captures++; assertTrue(date in dates)
                    return if (date == captured.date) captured else HealthData(date).also { assertFalse(it.hasAnyData) }
                }
            },
            envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
            uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?, requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    assertEquals(ENDPOINT, endpointUrl); assertEquals(AUTH, authorizationHeader); assertTrue(requestHeaders.isEmpty())
                    events += "post"; posts += payload
                    if (posts.size == failAtPost) throw APIExportClientException(ExportFailureReason.NETWORK_ERROR, false, message = "synthetic upload failure")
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
                nativeCalls++; assertSame(captured, request.records.single()); assertEquals(ExportFailureReason.NO_HEALTH_DATA, request.failedDateDetails.single().reason)
                ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request).also { chosen = it }
            },
            // A controllable planner exercises both shadow branches; actual Rust/native-unit
            // equality comes from the independently frozen producer oracle, not this fake.
            rustPlanner = APIExportRustPlanner { request ->
                rustCalls++; if (rustFailure) error("synthetic Rust unavailable")
                APIExportRustPlan(testPin(request.mode).copy(ianaTimeZone = "UTC"), fixture.plan())
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { frozen.ids },
            clock = { frozen.exportedAt }, zoneIdProvider = { ZoneId.of("UTC") }, maxDaysPerBatch = frozen.maxDaysPerBatch,
            maxEncodedBytes = frozen.maxEncodedBytes, operationStore = store,
            typeScriptShadowObserver = observer?.let { actual -> APITypeScriptShadowObserver { request, plan -> events += "observe"; actual.observe(request, plan) } },
        )
        fun assertPosts(expected: List<String>) { assertEquals(expected, posts) }
    }
    private class MemoryStore(private val events: MutableList<String>) : APIExportOperationStore {
        var current: DurableAPIExportOperation? = null
        override suspend fun load(operationId: String) = current
        override suspend fun create(operation: DurableAPIExportOperation) { events += "create"; current = operation }
        override suspend fun acknowledge(operationId: String, expectedFrontier: Int) {
            assertEquals(expectedFrontier, current!!.acknowledgedBatchCount)
            current = current!!.copy(acknowledgedBatchCount = expectedFrontier + 1)
        }
        override suspend fun delete(operationId: String) { current = null }
    }
    companion object {
        private const val ENDPOINT = "https://synthetic.invalid/mixed-shadow"
        private const val AUTH = "Bearer synthetic-mixed-shadow"
        private fun nullFixtures() = TypeScriptMixedApiFixture.cases().filter { it.request().failedDateDetails.single().errorDetails == null }
    }
}
