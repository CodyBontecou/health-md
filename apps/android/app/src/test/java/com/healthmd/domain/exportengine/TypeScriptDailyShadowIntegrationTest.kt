package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.SleepDayAttribution
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** Real Kotlin adapters -> isolated persistent Node TS controller -> native validated immutable plan. */
class TypeScriptDailyShadowIntegrationTest {
    @Test
    fun actualCapturedModelsProduceExactUploadsSemanticBytesAndAllFourValidatedArtifacts() = runTest {
        val root = TypeScriptDailyShadowTestSupport.root()
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        for (case in TypeScriptDailyShadowTestSupport.cases(root)) {
            var captures = 0
            val data = run { captures++; case.data() }
            val frozen = case.request(data)
            var registryCalls = 0
            val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val candidate = NativeTypeScriptDailyShadowPlanner(
                registryProvider = TypeScriptDailyShadowRegistryProvider { request ->
                    registryCalls++
                    assertSame(frozen, request)
                    assertSame(data, request.data)
                    registry
                },
                hostFactory = TypeScriptDailyShadowHostFactory {
                    TypeScriptDailyShadowProcessHost(root).also(clients::add)
                },
                dispatcher = Dispatchers.Default,
            )
            val actual = candidate.plan(frozen)
            assertEquals(1, captures)
            assertEquals(1, registryCalls)
            assertEquals(1, clients.size)
            assertSame(data, frozen.data)
            TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), actual)
            val client = clients.single()
            assertExactUploads(case, client)
            assertExactSemanticReadout(case, client)
            assertEquals(0, client.cancelCalls)
            assertEquals(1, client.closeCalls)
            assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
            // Mutating the returned defensive read cannot change the validated write plan.
            val copy = actual.items.first().content
            copy.fill(0)
            TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), actual)
        }
    }

    @Test
    fun observerHookComparesActualTypeScriptOnceAndReturnsSameNativeAuthorityWithoutRecaptureOrWrites() = runTest {
        val root = TypeScriptDailyShadowTestSupport.root()
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        for (case in TypeScriptDailyShadowTestSupport.cases(root)) {
            var captures = 0
            val data = run { captures++; case.data() }
            var incumbentCalls = 0
            var rustShadowCalls = 0
            var candidateCalls = 0
            var observerCalls = 0
            var incumbent: ExportArtifactPlan? = null
            var incumbentRequest: FrozenDailyAggregateExportRequest? = null
            val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val candidate = NativeTypeScriptDailyShadowPlanner(
                registryProvider = TypeScriptDailyShadowRegistryProvider { request ->
                    assertSame(incumbentRequest, request)
                    assertSame(data, request.data)
                    registry
                },
                hostFactory = TypeScriptDailyShadowHostFactory {
                    TypeScriptDailyShadowProcessHost(root).also(clients::add)
                },
                dispatcher = Dispatchers.Default,
            )
            val comparing = ComparingTypeScriptDailyShadowObserver(
                candidate = DailyAggregateTypeScriptCandidatePlanner { request ->
                    candidateCalls++
                    assertSame(incumbentRequest, request)
                    candidate.plan(request)
                },
                evidenceSink = TypeScriptDailyShadowEvidenceSink(evidence::add),
            )
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    incumbentCalls++
                    incumbentRequest = request
                    assertSame(data, request.data)
                    native.plan(request).also { incumbent = it }
                },
                policyResolver = LocalExportEnginePolicyResolver { profile ->
                    ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile,
                        ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rustShadowCalls++
                    assertSame(incumbentRequest, request)
                    // Existing Rust shadow failure stays incumbent. No Rust bridge is loaded.
                    throw IllegalStateException("synthetic incumbent shadow unavailable")
                },
                idSource = DailyAggregateExportIdSource(case::ids),
                typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { request, plan ->
                    observerCalls++
                    assertSame(incumbentRequest, request)
                    assertSame(incumbent, plan)
                    comparing.observe(request, plan)
                },
            )
            val result = planner.plan(data, case.settings())
            assertTrue(result is LocalDailyAggregatePlanningResult.Planned)
            result as LocalDailyAggregatePlanningResult.Planned
            assertSame(incumbent, result.plan)
            assertEquals(ExportEngineMode.shadow, result.mode)
            assertEquals(1, captures)
            assertEquals(1, incumbentCalls)
            assertEquals(1, rustShadowCalls)
            assertEquals(1, candidateCalls)
            assertEquals(1, observerCalls)
            assertEquals(1, clients.size)
            TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), result.plan)
            assertEquals(1, evidence.size)
            assertTrue(evidence.single() is TypeScriptDailyShadowEvidence.Compared)
            val comparison = (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison
            assertTrue(comparison.matches)
            assertExactUploads(case, clients.single())
            assertExactSemanticReadout(case, clients.single())
            assertEquals(1, clients.single().closeCalls)
            assertFalse(clients.single().isProcessAlive)
            // No destination writer, provider capture API or export service is supplied to this seam.
            // The returned native plan is the sole write authority; destination runtime is unrun.
        }
    }

    @Test
    fun allFifteenAdmittedFormatSubsetsMatchProductionNativeWithoutRecapture() = runTest {
        val root = TypeScriptDailyShadowTestSupport.root()
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val case = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        var captures = 0
        val data = run { captures++; case.data() }
        val native = TypeScriptDailyShadowTestSupport.nativePlanner()
        val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
        var registryCalls = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider { request ->
                registryCalls++
                assertSame(data, request.data)
                registry
            },
            hostFactory = TypeScriptDailyShadowHostFactory {
                TypeScriptDailyShadowProcessHost(root).also(clients::add)
            },
            dispatcher = Dispatchers.Default,
        )
        // Constructing the candidate grants no activation: only explicit plan calls below start hosts.
        assertTrue(clients.isEmpty())
        assertEquals(0, registryCalls)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        for (mask in 1 until (1 shl formats.size)) {
            val selected = formats.filterIndexed { index, _ -> (mask and (1 shl index)) != 0 }.toSet()
            val request = FrozenDailyAggregateExportRequest.capture(data, case.settings().copy(exportFormats = selected),
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, case.ids())
            assertSame(data, request.data)
            val expected = native.plan(request)
            val actual = try {
                candidate.plan(request)
            } catch (error: TypeScriptDailyShadowException) {
                val diagnostic = clients.lastOrNull()?.lastFailure
                throw AssertionError("Synthetic format subset failed: mask=$mask stage=${diagnostic?.first ?: "unknown"} " +
                    "code=${diagnostic?.second ?: "unknown"} reason=${error.reason.name}", error)
            }
            assertEquals(selected.size, actual.items.size)
            assertEquals(expected, actual)
            assertTrue(ExportArtifactPlanComparator().compare(expected, actual).matches)
            expected.items.zip(actual.items).forEach { (original, item) ->
                assertEquals(original.artifactId, item.artifactId)
                assertEquals(original.relativePath, item.relativePath)
                assertEquals(original.mediaType, item.mediaType)
                assertEquals(original.writeMode, item.writeMode)
                assertEquals(original.byteCount, item.byteCount)
                assertEquals(original.sha256, item.sha256)
                assertArrayEquals("Format subset must preserve incumbent exact bytes", original.content, item.content)
            }
            assertExactSemanticReadout(case, clients.last())
            assertEquals(1, clients.last().closeCalls)
            assertEquals(0, clients.last().cancelCalls)
            assertFalse(clients.last().isProcessAlive)
            assertEquals(0L, clients.last().diagnosticBytes)
        }
        assertEquals(1, captures)
        assertEquals(15, registryCalls)
        assertEquals(15, clients.size)
    }

    @Test
    fun nativeCoarseSleepUsesOwnSemanticBytesAndMatchesAllFourArtifacts() = runTest {
        assertSdkSummaryFixture("android-frozen-coarse-sleep-native-capture-v1.json", 14352,
            "036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4")
    }

    @Test
    fun nativeWorkoutSummaryUsesOwnSemanticBytesAndMatchesAllFourArtifacts() = runTest {
        assertSdkSummaryFixture("android-frozen-workout-summary-native-capture-v1.json", 16280,
            "5ab63924947bb21c35616f97c68b70273a84552f572b2bfe5697997057b82ba2")
    }

    private suspend fun assertSdkSummaryFixture(name: String, bytes: Int, digest: String) {
        val root = TypeScriptDailyShadowTestSupport.root()
        val raw = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/" + name))
        assertEquals(bytes, raw.size)
        assertEquals(digest, sha256Hex(raw))
        val case = TypeScriptDailyShadowCapturedCase(
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject)
        val request = case.request()
        val incumbent = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), incumbent)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val candidate = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider {
                assertSame(request, it)
                registry
            },
            hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
            dispatcher = Dispatchers.Default,
        )
        val actual = candidate.plan(request)
        TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), actual)
        assertTrue(ExportArtifactPlanComparator().compare(incumbent, actual).matches)
        val host = hosts.single()
        assertExactUploads(case, host)
        assertExactSemanticReadout(case, host)
        assertEquals(1, host.closeCalls)
        assertEquals(0, host.cancelCalls)
        assertFalse(host.isProcessAlive)
        assertEquals(0L, host.diagnosticBytes)
    }

    @Test
    fun nativeUtcUntimedContextUsesExactUploadsAndAllFourArtifacts() = runTest {
        assertExplicitCaptureContextCase("native-local-timezone-utc", "UTC")
    }

    @Test
    fun nativeLosAngelesUntimedContextUsesExactUploadsAndAllFourArtifacts() = runTest {
        assertExplicitCaptureContextCase("native-local-timezone-los-angeles", "America/Los_Angeles")
    }

    /** Explicit context applies only to these new attested cases; legacy fixture helpers keep UTC. */
    private suspend fun assertExplicitCaptureContextCase(caseId: String, expectedZone: String) {
        val root = TypeScriptDailyShadowTestSupport.root()
        val raw = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-nonautc-local-native-capture-v1.json"))
        assertEquals(18957, raw.size)
        assertEquals("11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381", sha256Hex(raw))
        val corpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
        assertEquals("healthmd.migration_nonautc_local_native_capture", (corpus.getValue("schema") as JsonPrimitive).content)
        val rows = corpus.getValue("cases") as JsonArray
        assertEquals(2, rows.size)
        val case = TypeScriptDailyShadowCapturedCase(rows.map { it.jsonObject }.single {
            (it.getValue("id") as JsonPrimitive).content == caseId
        })
        val context = Json.decodeFromString(AndroidCaptureContext.serializer(), case.text("capture_context_utf8"))
        assertEquals(expectedZone, case.text("calendar_time_zone"))
        assertEquals(expectedZone, context.zoneId.id)
        assertEquals(SleepDayAttribution.NIGHT_BEGINS, context.sleepDayAttribution)
        assertEquals(AndroidExportProfile.android_frozen_v4.publicProfileId, context.exportProfileID)
        val settings = case.settings().copy(executionSleepCaptureContext = context)
        assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
        val data = case.data()
        assertEquals("2026-03-08", data.date.toString())
        val request = FrozenDailyAggregateExportRequest.capture(data, settings,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, case.ids())
        assertEquals(expectedZone, request.captureContext!!.zoneId.id)
        val incumbent = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), incumbent)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        var registryCalls = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider { assertSame(request, it); registryCalls++; registry },
            hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
            dispatcher = Dispatchers.Default,
        )
        val actual = candidate.plan(request)
        TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), actual)
        assertTrue(ExportArtifactPlanComparator().compare(incumbent, actual).matches)
        assertEquals(1, registryCalls)
        val host = hosts.single()
        assertExactUploads(case, host)
        assertExactSemanticReadout(case, host)
        assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
        assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
    }

    @Test
    fun frozenV4LegacyStepSampleMatchesNativeJsonAndLeavesOtherWriteModesUnadmitted() = runTest {
        assertFrozenDetailCases(
            "android-frozen-step-detail-native-capture-v1.json",
            "8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1",
            listOf("steps-summary-control" to false, "steps-granular" to true),
            artifactCount = 1,
        )
    }

    @Test
    fun frozenV4GroupedDetailMatchesNativeSummaryAndAllFourGranularArtifacts() = runTest {
        assertFrozenDetailCases(
            "android-frozen-grouped-detail-native-capture-v1.json",
            "a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a",
            listOf("full-day-summary-control" to false, "full-day-granular" to true),
            artifactCount = 4,
        )
    }

    @Test
    fun frozenV4FidelityAndRichWorkoutsMatchNativeArtifacts() = runTest {
        assertFrozenDetailCases(
            "android-frozen-rich-detail-native-capture-v1.json",
            "9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1",
            listOf(
                "fidelity-default" to true,
                "fidelity-android-aliases" to true,
                "workout-summary" to false,
                "workout-granular" to true,
            ),
            artifactCount = 4,
        )
    }

    @Test
    fun frozenV4BerlinMixedDetailPreservesLegacySessionsAndSelectedFormats() = runTest {
        val root = TypeScriptDailyShadowTestSupport.root()
        val cases = readDetailCases(root, "android-frozen-mixed-policy-native-capture-v1.json", "d8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507")
        val formats = linkedMapOf(
            "sleep-detailed-all-formats" to 4,
            "heart-summary-json-csv" to 2,
            "sleep-sessions-markdown-bases" to 2,
            "berlin-global-detail-json-control" to 1,
        )
        assertEquals(formats.keys.toList(), cases.map { it.id })
        val context = AndroidCaptureContext(ZoneId.of("Europe/Berlin"), SleepDayAttribution.NIGHT_BEGINS,
            AndroidExportProfile.android_frozen_v4.publicProfileId)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        for (case in cases) {
            val settings = case.settings().copy(executionSleepCaptureContext = context)
            val request = FrozenDailyAggregateExportRequest.capture(case.data(), settings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, case.ids())
            assertEquals(context, request.captureContext)
            assertTrue(request.detail.sleepSessions)
            assertEquals(case.id != "sleep-sessions-markdown-bases", request.detail.sleepStages)
            assertEquals(case.id in listOf("sleep-detailed-all-formats", "sleep-sessions-markdown-bases"),
                request.detail.sleepSessionList)
            assertObservedDetailCase(root, registry, case, request, formats.getValue(case.id))
        }
    }

    private fun readDetailCases(root: Path, fixture: String, fixtureSha256: String): List<TypeScriptDailyShadowCapturedCase> {
        val bytes = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures").resolve(fixture))
        assertEquals(fixtureSha256, sha256Hex(bytes))
        val corpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        return (corpus.getValue("cases") as JsonArray).map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
    }

    private suspend fun assertFrozenDetailCases(
        fixture: String,
        fixtureSha256: String,
        expectedCases: List<Pair<String, Boolean>>,
        artifactCount: Int,
    ) {
        val root = TypeScriptDailyShadowTestSupport.root()
        val cases = readDetailCases(root, fixture, fixtureSha256)
        assertEquals(expectedCases.map { it.first }, cases.map { it.id })
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        for ((case, expected) in cases.zip(expectedCases)) {
            val request = case.request()
            val granular = expected.second
            assertEquals(granular, request.includeGranularData)
            assertEquals(granular, request.detail.activity)
            assertObservedDetailCase(root, registry, case, request, artifactCount)
        }
    }

    private suspend fun assertObservedDetailCase(
        root: Path,
        registry: CoreMetricRegistrySnapshot,
        case: TypeScriptDailyShadowCapturedCase,
        request: FrozenDailyAggregateExportRequest,
        artifactCount: Int,
    ) {
        val incumbent = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        TypeScriptDailyShadowTestSupport.assertPlan(case.plan(), incumbent, artifactCount)
        val hostClients = mutableListOf<TypeScriptDailyShadowProcessHost>()
        var registryReads = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider {
                assertSame(request, it)
                registryReads++
                registry
            },
            hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hostClients::add) },
            dispatcher = Dispatchers.Default,
        )
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = ComparingTypeScriptDailyShadowObserver(candidate, TypeScriptDailyShadowEvidenceSink(evidence::add))
        observer.observe(request, incumbent)
        val comparison = evidence.single() as TypeScriptDailyShadowEvidence.Compared
        assertTrue(comparison.comparison.matches)
        assertEquals(1, registryReads)
        val host = hostClients.single()
        assertExactUploads(case, host)
        assertExactSemanticReadout(case, host)
        assertEquals(1, host.closeCalls)
        assertEquals(0, host.cancelCalls)
        assertFalse(host.isProcessAlive)
        assertEquals(0L, host.diagnosticBytes)

        if (request.detail.any && !(request.formats == listOf(ExportFormat.JSON) &&
                case.id == "steps-granular")) {
            val failure = runCatching { candidate.planAppend(request) }.exceptionOrNull() as TypeScriptDailyShadowException
            assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, failure.reason)
            assertEquals(1, registryReads)
            assertEquals(1, hostClients.size)
        }
    }

    private fun assertExactUploads(case: TypeScriptDailyShadowCapturedCase, client: TypeScriptDailyShadowProcessHost) {
        val expected = listOf("semantic_configuration" to case.text("semantic_configuration_utf8")) +
            case.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to case.text("render_configuration_utf8")) +
            case.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(expected.size, client.uploads.size)
        expected.zip(client.uploads).forEach { (original, actual) ->
            assertEquals(original.first, actual.first)
            assertArrayEquals("Actual Kotlin adapter input changed", original.second.encodeToByteArray(), actual.second)
        }
    }

    private fun assertExactSemanticReadout(case: TypeScriptDailyShadowCapturedCase, client: TypeScriptDailyShadowProcessHost) {
        val output = ByteArrayOutputStream()
        for ((offset, bytes) in client.semanticReads) {
            assertEquals(output.size(), offset)
            output.write(bytes)
        }
        assertArrayEquals("Candidate must consume its own exact completed TS semantic bytes",
            case.text("semantic_result_utf8").encodeToByteArray(), output.toByteArray())
    }
}
