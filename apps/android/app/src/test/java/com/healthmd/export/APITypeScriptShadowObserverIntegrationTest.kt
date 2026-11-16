package com.healthmd.export

import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Synthetic capture/uploader/credentials/store only. No HealthConnect, HTTP or native OS store. */
class APITypeScriptShadowObserverIntegrationTest {
    @Test fun realCandidateObservesSameNativePlanOnceInBothShadowBranchesForAllFrozenVariants() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fixture in ApiShadowFixture.cases()) for (rustFailure in listOf(false, true)) {
            val h = Harness(fixture, rustFailure = rustFailure)
            var candidateCalls = 0; var observations = 0
            val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            val candidate = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(clients::add) })
            val comparing = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                candidateCalls++; assertSame(h.captured, it.records.single()); candidate.plan(it)
            }, TypeScriptApiShadowEvidenceSink(evidence::add))
            h.observer = APITypeScriptShadowObserver { request, plan ->
                observations++; assertSame(h.chosenNative, plan); assertSame(h.nativeRequest, request)
                assertSame(h.rustRequest, request); comparing.observe(request, plan)
            }
            val originalSettings = h.settings
            val result = h.runner().exportDates(h.dates, h.settings)
            assertEquals(1, result.successCount); assertSame(originalSettings, h.settings)
            assertEquals(1, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls)
            assertEquals(1, observations); assertEquals(1, candidateCalls)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            ApiShadowFixture.assertPlan(fixture.variant.getValue("native_api_plan").jsonObject, requireNotNull(h.chosenNative))
            h.assertNativePosts(1)
            assertEquals(1, h.credentialCalls)
            if (rustFailure) assertTrue(h.diagnostics.single() is ShadowRustFailureDiagnostic)
            else {
                val original = h.originalRust()
                val expectedMatches = ExportArtifactPlanComparator().compare(requireNotNull(h.chosenNative), original).matches
                assertEquals(expectedMatches, (h.diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
                if (fixture.captured.id == "steps-body-bmi") {
                    assertEquals(1096uL, original.items.single().byteCount)
                    assertEquals(1061uL, requireNotNull(h.chosenNative).items.single().byteCount)
                    assertFalse(expectedMatches)
                }
            }
            val client = clients.single()
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
            for ((_, bytes) in client.uploads) {
                val input = TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
                assertFalse("native URL never crosses JS DTO", input.contains(ENDPOINT))
                assertFalse(input.contains(AUTH)); assertFalse(input.contains(HEADER_VALUE))
            }
        }
    }

    @Test fun faultsMismatchAndSyntheticCancellationCannotChangeChosenPostOrRecapture() = runTest {
        val fixture = ApiShadowFixture.cases().first()
        for (kind in listOf("mismatch", "fixed", "unexpected", "child_cancel", "sink", "outer")) {
            val h = Harness(fixture)
            val candidate = APITypeScriptCandidatePlanner {
                when (kind) {
                    "fixed" -> throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                    "unexpected" -> error("synthetic private diagnostic")
                    "child_cancel" -> throw CancellationException("synthetic child cancellation")
                    "mismatch" -> replaceBody(requireNotNull(h.chosenNative), requireNotNull(h.chosenNative).items.single().content + byteArrayOf(10))
                    else -> requireNotNull(h.chosenNative)
                }
            }
            val comparing = ComparingTypeScriptApiShadowObserver(candidate, TypeScriptApiShadowEvidenceSink {
                if (kind == "sink") throw CancellationException("synthetic sink cancellation")
            })
            var observed = 0
            h.observer = APITypeScriptShadowObserver { request, plan ->
                observed++; assertSame(h.chosenNative, plan)
                if (kind == "outer") throw CancellationException("synthetic outer cancellation")
                comparing.observe(request, plan)
            }
            assertEquals(1, h.runner().exportDates(h.dates, h.settings).successCount)
            assertEquals(1, observed); assertEquals(1, h.captures); h.assertNativePosts(1)
        }
    }

    @Test fun previewObservesOnlyAfterValidBodyAndNeverPosts() = runTest {
        val h = Harness(ApiShadowFixture.cases().first()); var observed = 0
        h.observer = APITypeScriptShadowObserver { request, plan ->
            observed++; assertSame(h.chosenNative, plan); assertSame(h.nativeRequest, request)
        }
        val preview = h.runner().previewDates(h.dates, h.settings)
        assertEquals(1, observed); assertEquals(1, h.captures); assertEquals(0, h.posts.size)
        assertEquals(requireNotNull(h.chosenNative).items.single().content.decodeToString(), preview.days.single().files.single().content)
        for (previewMode in listOf(false, true)) {
            val invalid = Harness(ApiShadowFixture.cases().first(), malformedNative = true)
            invalid.observer = APITypeScriptShadowObserver { _, _ -> fail("malformed body reached observer") }
            if (previewMode) invalid.runner().previewDates(invalid.dates, invalid.settings)
            else invalid.runner().exportDates(invalid.dates, invalid.settings)
            assertEquals(1, invalid.captures); assertTrue(invalid.posts.isEmpty())
        }
    }

    @Test fun rustAuthorityAndBothPinnedEnginesRetainOriginalBytesAndSkipCandidate() = runTest {
        val fixture = ApiShadowFixture.cases().first { it.captured.id == "steps-body-bmi" }
        for ((mode, pinned) in listOf(ExportEngineMode.rust to false, ExportEngineMode.rust to true, ExportEngineMode.shadow to true)) {
            val pin = if (pinned) testPin(mode).copy(ianaTimeZone = "UTC") else null
            val h = Harness(fixture, mode = mode, pin = pin); var candidates = 0
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            h.observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                candidates++; error("unsupported policy must not execute")
            }, TypeScriptApiShadowEvidenceSink(evidence::add))
            val encoded = pin?.let(ExportEnginePinCodec::encodeCanonical)
            assertEquals(1, h.runner().exportDates(h.dates, h.settings).successCount)
            assertEquals(0, candidates); assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            assertSame(pin, h.settings.executionEnginePin)
            assertEquals(encoded, h.settings.executionEnginePin?.let(ExportEnginePinCodec::encodeCanonical))
            val expected = if (mode == ExportEngineMode.rust) h.originalRust() else requireNotNull(h.chosenNative)
            assertTrue(expected.items.single().content.contentEquals(h.posts.single().encodeToByteArray()))
            if (mode == ExportEngineMode.rust) { assertEquals(1096, h.posts.single().encodeToByteArray().size); assertEquals(0, h.nativeCalls) }
        }
    }

    @Test fun legacyDefaultNullAndFailedPlanningNeverInvokeCandidate() = runTest {
        val fixture = ApiShadowFixture.cases().first()
        val legacy = Harness(fixture, mode = ExportEngineMode.legacy)
        legacy.observer = APITypeScriptShadowObserver { _, _ -> fail("legacy has no selected artifact sidecar") }
        assertEquals(1, legacy.runner().exportDates(legacy.dates, legacy.settings).successCount)
        assertEquals(0, legacy.nativeCalls); assertEquals(0, legacy.rustCalls)
        val default = Harness(fixture)
        assertEquals(1, default.runner().exportDates(default.dates, default.settings).successCount)
        default.assertNativePosts(1)
        val failed = Harness(fixture, mode = ExportEngineMode.rust, rustFailure = true)
        failed.observer = APITypeScriptShadowObserver { _, _ -> fail("failed planning reached observer") }
        assertEquals(0, failed.runner().exportDates(failed.dates, failed.settings).successCount)
        assertTrue(failed.posts.isEmpty())
    }

    @Test fun durableReplayReusesExactPreparedNativeBytesWithoutObservationCaptureOrReplanning() = runTest {
        val h = Harness(ApiShadowFixture.cases().first()); val store = MemoryStore(h.events)
        h.store = store; h.failUploads = true; var observations = 0
        h.observer = APITypeScriptShadowObserver { _, plan -> observations++; assertSame(h.chosenNative, plan) }
        val runner = h.runner(); val operation = "11111111-2222-3333-4444-555555555555"
        assertEquals(0, runner.exportDates(h.dates, h.settings, durableOperationId = operation,
            durableSettingsSnapshotJson = "synthetic-settings-v1").successCount)
        assertEquals(1, observations); assertEquals(1, h.captures)
        val saved = requireNotNull(store.current)
        assertEquals(ExportEngineMode.shadow, saved.mode); assertNull(saved.enginePinJson)
        assertEquals("synthetic-settings-v1", saved.settingsSnapshotJson); assertEquals(0, saved.acknowledgedBatchCount)
        assertTrue(requireNotNull(h.chosenNative).items.single().content.contentEquals(saved.batches.single().bytes))
        assertTrue(h.events.indexOf("observe") < h.events.indexOf("create"))
        assertTrue(h.events.indexOf("create") < h.events.indexOf("upload"))
        h.failUploads = false
        assertEquals(1, runner.exportDates(h.dates, h.settings, durableOperationId = operation,
            durableSettingsSnapshotJson = "synthetic-settings-v1").successCount)
        assertEquals(1, observations); assertEquals(1, h.captures); assertEquals(1, h.nativeCalls); assertEquals(1, h.rustCalls)
        assertEquals(1, requireNotNull(store.current).acknowledgedBatchCount)
        h.assertNativePosts(2)
        assertEquals(saved.enginePinJson, requireNotNull(store.current).enginePinJson)
        assertEquals(saved.settingsSnapshotJson, requireNotNull(store.current).settingsSnapshotJson)
    }

    @Test fun realParentCancellationAndFatalObserverStopPersistenceAndHttp() = runTest {
        val h = Harness(ApiShadowFixture.cases().first()); h.store = MemoryStore(h.events)
        val entered = CompletableDeferred<Unit>()
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val ownedClient = object : TypeScriptDailyShadowHostClient {
            @Volatile var closes = 0; @Volatile var cancels = 0
            override fun execute(controlJSON: String, chunkBase64: String): String {
                entered.complete(Unit)
                java.util.concurrent.CountDownLatch(1).await()
                error("unreachable")
            }
            override fun cancel() { cancels++ }
            override fun close() { closes++ }
        }
        h.observer = ComparingTypeScriptApiShadowObserver(NativeTypeScriptApiShadowPlanner(
            TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { ownedClient }))
        val job = launch { h.runner().exportDates(h.dates, h.settings, durableOperationId = "11111111-2222-3333-4444-555555555555") }
        entered.await(); job.cancelAndJoin()
        assertTrue(job.isCancelled); assertTrue(h.posts.isEmpty()); assertFalse(h.events.contains("create"))
        assertEquals(1, ownedClient.closes); assertEquals(1, ownedClient.cancels)
        val fatal = Harness(ApiShadowFixture.cases().first()); fatal.store = MemoryStore(fatal.events)
        val signal = object : VirtualMachineError("synthetic fatal") {}
        fatal.observer = APITypeScriptShadowObserver { _, _ -> throw signal }
        try {
            fatal.runner().exportDates(fatal.dates, fatal.settings, durableOperationId = "11111111-2222-3333-4444-555555555555")
            fail("fatal observer swallowed")
        } catch (error: VirtualMachineError) { assertSame(signal, error) }
        assertTrue(fatal.posts.isEmpty()); assertFalse(fatal.events.contains("create"))
    }

    private class Harness(val fixture: ApiShadowFixture, val mode: ExportEngineMode = ExportEngineMode.shadow,
        val pin: ExportEnginePin? = null, val rustFailure: Boolean = false, val malformedNative: Boolean = false) {
        val captured = fixture.captured.data()
        val dates = listOf(captured.date)
        val settings = fixture.request().settings.copy(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = ENDPOINT,
            executionEnginePin = pin)
        val events = mutableListOf<String>(); val posts = mutableListOf<String>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        var captures = 0; var nativeCalls = 0; var rustCalls = 0; var credentialCalls = 0
        var nativeRequest: FrozenAPIExportRequest? = null; var rustRequest: FrozenAPIExportRequest? = null
        var chosenNative: ExportArtifactPlan? = null
        var observer: APITypeScriptShadowObserver? = null
        var store: APIExportOperationStore? = null
        var failUploads = false
        fun originalRust(): ExportArtifactPlan = artifactPlan(
            Json.parseToJsonElement(fixture.text("original_default_false_rust_plan_utf8")).jsonObject, apiOnly = true)
        fun runner() = APIEndpointExportRunner(
            captureSource = object : APIExportCaptureSource {
                override fun isBeforeFirstUnlock() = false
                override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData { captures++; return captured }
            },
            envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
            uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?, requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    events += "upload"; assertEquals(ENDPOINT, endpointUrl); assertEquals(AUTH, authorizationHeader)
                    assertEquals(listOf(APIExportRequestHeader("X-Synthetic-Key", HEADER_VALUE)), requestHeaders)
                    posts += payload
                    if (failUploads) throw APIExportClientException(ExportFailureReason.NETWORK_ERROR, false, message = "synthetic failure")
                    return APIExportUploadResult(202)
                }
            },
            credentialStore = object : APIExportCredentialStore {
                override suspend fun authorizationHeader(): String = AUTH
                override suspend fun hasAuthorization() = true
                override suspend fun saveAuthorization(value: String) = Unit
                override suspend fun clearAuthorization() = Unit
                override suspend fun requestHeaders() = listOf(APIExportRequestHeader("X-Synthetic-Key", HEADER_VALUE))
                override suspend fun requestConfiguration(endpointUrl: String): APIExportRequestConfiguration {
                    credentialCalls++; return APIExportRequestConfiguration(endpointUrl, AUTH, requestHeaders(), "a".repeat(64))
                }
            },
            policyResolver = APIExportEnginePolicyResolver { ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4) },
            nativePlanner = APIExportNativePlanBuilder { request ->
                nativeCalls++; nativeRequest = request
                ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request).let {
                    (if (malformedNative) replaceBody(it, "{}".encodeToByteArray()) else it).also { plan -> chosenNative = plan }
                }
            },
            rustPlanner = APIExportRustPlanner { request ->
                rustCalls++; rustRequest = request
                if (rustFailure) error("synthetic Rust unavailable")
                APIExportRustPlan(testPin(request.mode).copy(ianaTimeZone = request.calendarTimeZone), originalRust())
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = APIExportIdSource { fixture.request().ids }, clock = { fixture.request().exportedAt },
            zoneIdProvider = { ZoneId.of("UTC") }, maxDaysPerBatch = fixture.request().maxDaysPerBatch,
            maxEncodedBytes = fixture.request().maxEncodedBytes, operationStore = store,
            typeScriptShadowObserver = observer?.let { actual -> APITypeScriptShadowObserver { request, plan -> events += "observe"; actual.observe(request, plan) } },
        )
        fun assertNativePosts(count: Int) {
            assertEquals(count, posts.size)
            posts.forEach { assertTrue("incumbent native bytes", requireNotNull(chosenNative).items.single().content.contentEquals(it.encodeToByteArray())) }
        }
    }
    private class MemoryStore(private val events: MutableList<String>) : APIExportOperationStore {
        var current: DurableAPIExportOperation? = null
        override suspend fun load(operationId: String) = current
        override suspend fun create(operation: DurableAPIExportOperation) { events += "create"; assertNull(current); current = operation }
        override suspend fun acknowledge(operationId: String, expectedFrontier: Int) {
            assertEquals(expectedFrontier, current!!.acknowledgedBatchCount)
            current = current!!.copy(acknowledgedBatchCount = expectedFrontier + 1)
        }
        override suspend fun delete(operationId: String) { current = null }
    }
    companion object {
        private const val ENDPOINT = "https://synthetic.invalid/private-api-observer"
        private const val AUTH = "Bearer synthetic-observer-token"
        private const val HEADER_VALUE = "synthetic-observer-header"
        private fun artifactPlan(value: JsonObject, apiOnly: Boolean): ExportArtifactPlan {
            val items = value.getValue("items").jsonArray.map { itemValue ->
                val item = itemValue.jsonObject
                ExportArtifactPlanItem(item.getValue("artifact_id").jsonPrimitive.content,
                    item.getValue("relative_path").jsonPrimitive.content, item.getValue("media_type").jsonPrimitive.content,
                    ExportArtifactWriteMode.valueOf(item.getValue("write_mode").jsonPrimitive.content),
                    Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content),
                    item.getValue("byte_count").jsonPrimitive.content.toULong(), item.getValue("sha256").jsonPrimitive.content)
            }.filter { !apiOnly || it.writeMode == ExportArtifactWriteMode.api_post }
            return ExportArtifactPlan(value.getValue("schema").jsonPrimitive.content,
                value.getValue("artifact_plan_version").jsonPrimitive.content.toUInt(), value.getValue("request_id").jsonPrimitive.content,
                value.getValue("session_id").jsonPrimitive.content, AndroidExportProfile.android_frozen_v4, items)
        }
        private fun replaceBody(plan: ExportArtifactPlan, bytes: ByteArray): ExportArtifactPlan {
            val old = plan.items.single(); val sha = sha256Hex(bytes)
            val id = artifactIdHex(plan.requestId, plan.sessionId, plan.profile, old.relativePath, old.mediaType, old.writeMode, sha)
            return plan.copy(items = listOf(old.copy(artifactId = id, content = bytes, sha256 = sha)))
        }
    }
}
