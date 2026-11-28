package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportOperationStore
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.apiExportCaptureSource
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import io.mockk.Called
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.nio.file.Files
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Actual frozen native captures -> Kotlin adapters -> real Node controller -> validated API plan. */
class TypeScriptApiShadowIntegrationTest {
    @Test fun previewSelectsFrozenBodyUnitsAndTrailingNoDataWithoutJni() = runTest {
        val body = ApiShadowFixture.cases().single {
            it.captured.id == "steps-body-bmi" &&
                it.text("max_encoded_bytes") == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString()
        }
        val trailingEmpty = TypeScriptMixedApiFixture.cases().single { it.text("case_id") == "steps-only-none-default" }
        val fixtures = listOf(body.request() to body.variant, trailingEmpty.request() to trailingEmpty.value)
        val registry = TypeScriptDailyShadowProcessHost().use {
            FrozenV4ApiPreviewRegistry.decode(it.registry(FrozenV4ApiPreviewRegistry.REQUEST))
        }
        for ((original, fixture) in fixtures) {
            val dates = original.requestedDates
            val capture = checkNotNull(original.captureContext).copy(exportProfileID = null)
            val saved = original.settings.copy(exportTarget = ExportTarget.API_ENDPOINT,
                executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
            val expected = fixture.getValue("native_api_plan").jsonObject
            val item = expected.getValue("items").jsonArray.single().jsonObject
            val exactBody = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content).decodeToString()
            val controls = listOf("legacy", "shadow", "bad-body", "saved-context", "duplicate")
            for (control in controls) {
                val settings = if (control == "saved-context") saved.copy(
                    executionSleepCaptureContext = capture, executionSleepCaptureAuthorityIsFrozen = true,
                ) else saved
                val mode = if (control == "legacy") ExportEngineMode.legacy else ExportEngineMode.shadow
                val health = mockk<HealthRepository>()
                val reads = mutableListOf<LocalDate>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(any(), any()) } returns capture
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    val date = firstArg<List<LocalDate>>().single()
                    reads += date
                    listOfNotNull(original.records.singleOrNull { it.date == date })
                }
                val uploader = mockk<APIExportUploader>()
                val credentials = mockk<APIExportCredentialStore>()
                val store = mockk<APIExportOperationStore>()
                val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                var candidateCalls = 0
                var nativeCalls = 0
                var rustCalls = 0
                val builder = APIExportEnvelopeBuilder(JsonExporter())
                val native = ProductionAPIExportNativePlanBuilder(builder)
                val planner = NativeTypeScriptApiShadowPlanner(registryProvider = { registry },
                    hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
                val runner = APIEndpointExportRunner(
                    captureSource = apiExportCaptureSource(health), envelopeBuilder = builder,
                    uploader = uploader, credentialStore = credentials, operationStore = store,
                    policyResolver = { ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4) },
                    nativePlanner = { request ->
                        nativeCalls++
                        assertEquals(original.records, request.records)
                        assertEquals(original.failedDateDetails, request.failedDateDetails)
                        native.plan(request)
                    },
                    rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                    idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt }, zoneIdProvider = { capture.zoneId },
                    capturedTypeScriptPreviewPlanner = { request ->
                        candidateCalls++
                        assertEquals(original.records, request.records)
                        assertEquals(original.failedDateDetails, request.failedDateDetails)
                        val plan = planner.plan(request)
                        ApiShadowFixture.assertPlan(expected, plan)
                        if (control == "bad-body") apiArtifactPlanFromBodies(request, listOf("{}".encodeToByteArray())) else plan
                    },
                )
                val preview = runner.previewDates(if (control == "duplicate") dates + dates.first() else dates, settings)
                assertEquals(1, preview.previewedDateCount)
                assertEquals(dates, preview.days.single().requestedDates)
                val file = preview.days.single().files.single()
                assertEquals(exactBody, file.content)
                assertEquals(if (mode == ExportEngineMode.legacy) "POST/api-v1.json" else item.getValue("relative_path").jsonPrimitive.content,
                    file.relativePath)
                assertEquals(dates.reversed(), reads)
                assertEquals(if (control in setOf("legacy", "shadow", "bad-body")) 1 else 0, candidateCalls)
                assertEquals(if (control == "legacy" || control == "shadow") 0 else 1, nativeCalls)
                assertEquals(nativeCalls, rustCalls)
                assertEquals(candidateCalls, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                verify { listOf(uploader, credentials, store) wasNot Called }
            }
        }
    }

    @Test fun berlinPreviewSelectsExactSummaryAndDetailWithNativeFallback() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use {
            FrozenV4ApiPreviewRegistry.decode(it.registry(FrozenV4ApiPreviewRegistry.REQUEST))
        }
        for (fixture in berlinCases()) {
            val original = berlinRequest(fixture)
            val record = original.records.single()
            val capture = checkNotNull(original.captureContext).copy(exportProfileID = null)
            val saved = original.settings.copy(exportTarget = ExportTarget.API_ENDPOINT,
                executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
            val item = fixture.getValue("native_api_plan").jsonObject.getValue("items").jsonArray.single().jsonObject
            val exactBody = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content).decodeToString()
            val detailed = saved.detailOverrides.isNotEmpty()
            val controls = listOf("legacy", "shadow", "wrong-envelope", "saved-context", "global-detail") +
                if (detailed) listOf("missing-offset") else emptyList()
            for (control in controls) {
                val settings = when (control) {
                    "saved-context" -> saved.copy(executionSleepCaptureContext = capture, executionSleepCaptureAuthorityIsFrozen = true)
                    "global-detail" -> saved.copy(includeGranularData = true)
                    else -> saved
                }
                val captured = if (control == "missing-offset") record.copy(sleep = record.sleep.copy(sessions =
                    listOf(record.sleep.sessions.first().copy(exactStartTime = null)) + record.sleep.sessions.drop(1))) else record
                val mode = if (control == "legacy") ExportEngineMode.legacy else ExportEngineMode.shadow
                val health = mockk<HealthRepository>()
                var captures = 0
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(any(), any()) } returns capture
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    assertEquals(listOf(record.date), firstArg<List<LocalDate>>())
                    assertEquals(capture.zoneId, arg<ZoneId>(3))
                    assertEquals(settings.captureDetailSelection(), arg<ExportDetailSelection>(6))
                    captures++
                    listOf(captured)
                }
                val uploader = mockk<APIExportUploader>()
                val credentials = mockk<APIExportCredentialStore>()
                val store = mockk<APIExportOperationStore>()
                val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                var candidateCalls = 0
                var nativeCalls = 0
                var rustCalls = 0
                var nativeBody: String? = null
                val builder = APIExportEnvelopeBuilder(JsonExporter())
                val native = ProductionAPIExportNativePlanBuilder(builder)
                val planner = NativeTypeScriptApiShadowPlanner(registryProvider = { registry },
                    hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
                val runner = APIEndpointExportRunner(
                    captureSource = apiExportCaptureSource(health), envelopeBuilder = builder,
                    uploader = uploader, credentialStore = credentials, operationStore = store,
                    policyResolver = { ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4) },
                    nativePlanner = { request ->
                        nativeCalls++
                        assertEquals(listOf(captured), request.records)
                        native.plan(request).also { nativeBody = it.items.single().content.decodeToString() }
                    },
                    rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                    idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt }, zoneIdProvider = { capture.zoneId },
                    capturedTypeScriptPreviewPlanner = { request ->
                        candidateCalls++
                        assertEquals(listOf(record), request.records)
                        assertEquals(7, request.maxDaysPerBatch)
                        val plan = planner.plan(request)
                        ApiShadowFixture.assertPlan(fixture.getValue("native_api_plan").jsonObject, plan)
                        if (control == "wrong-envelope") apiArtifactPlanFromBodies(request, listOf("{}".encodeToByteArray())) else plan
                    },
                )
                val preview = runner.previewDates(listOf(record.date), settings)
                assertEquals(1, preview.previewedDateCount)
                assertEquals(listOf(record.date), preview.days.single().requestedDates)
                val file = preview.days.single().files.single()
                val attemptsCandidate = control in setOf("legacy", "shadow", "wrong-envelope")
                assertEquals(if (attemptsCandidate) exactBody else checkNotNull(nativeBody), file.content)
                assertEquals(if (mode == ExportEngineMode.legacy) "POST/api-v1.json" else item.getValue("relative_path").jsonPrimitive.content,
                    file.relativePath)
                assertEquals(if (attemptsCandidate) 1 else 0, candidateCalls)
                assertEquals(if (control == "legacy" || control == "shadow") 0 else 1, nativeCalls)
                assertEquals(nativeCalls, rustCalls)
                assertEquals(candidateCalls, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                assertEquals(1, captures)
                verify { listOf(uploader, credentials, store) wasNot Called }
            }
        }
    }

    @Test fun bothNativeCapturedDaysAndBothTargetsMatchExactApiBytesAndRawUploads() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fixture in ApiShadowFixture.cases()) {
            val request = fixture.request()
            var calls = 0
            lateinit var client: TypeScriptDailyShadowProcessHost
            val planner = NativeTypeScriptApiShadowPlanner(
                TypeScriptApiShadowRegistryProvider { assertSame(request, it); calls++; registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } }, Dispatchers.Default,
            )
            val plan = planner.plan(request)
            ApiShadowFixture.assertPlan(fixture.variant.getValue("native_api_plan").jsonObject, plan)
            assertEquals(1, calls); assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls)
            assertFalse(client.isProcessAlive); assertEquals(0L, client.diagnosticBytes)
            val expected = listOf("semantic_configuration" to fixture.text("semantic_configuration_utf8")) +
                fixture.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                listOf("render_configuration" to fixture.text("render_configuration_utf8")) +
                fixture.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(expected.size, client.uploads.size)
            expected.zip(client.uploads).forEach { (input, actual) ->
                assertEquals(input.first, actual.first)
                assertTrue("actual native adapter DTO bytes", input.second.encodeToByteArray().contentEquals(actual.second))
            }
            val semantic = fixture.text("semantic_result_utf8").encodeToByteArray()
            val read = ByteArray(semantic.size)
            client.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(read, offset) }
            assertTrue("own TS semantic result exact bytes", semantic.contentEquals(read))
            val copy = plan.items.single().content; copy.fill(0)
            ApiShadowFixture.assertPlan(fixture.variant.getValue("native_api_plan").jsonObject, plan)
        }
    }

    @Test fun berlinSleepSummaryAndDetailMatchActualNativeApiAndFrozenOwnInputs() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val incumbent = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val cases = berlinCases()
        assertEquals(listOf("berlin-sleep-summary", "berlin-sleep-detail"), cases.map { it.getValue("id").jsonPrimitive.content })
        for (fixture in cases) {
            val request = berlinRequest(fixture)
            val expected = fixture.getValue("native_api_plan").jsonObject
            val native = incumbent.plan(request)
            ApiShadowFixture.assertPlan(expected, native)
            lateinit var client: TypeScriptDailyShadowProcessHost
            var reads = 0
            val planner = NativeTypeScriptApiShadowPlanner(
                TypeScriptApiShadowRegistryProvider { assertSame(request, it); reads++; registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } },
            )
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            val observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                assertSame(request, it)
                planner.plan(it).also { candidate -> ApiShadowFixture.assertPlan(expected, candidate) }
            }, TypeScriptApiShadowEvidenceSink(evidence::add))
            observer.observe(request, native)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            assertEquals(1, reads)
            val uploads = listOf("semantic_configuration" to fixture.getValue("semantic_configuration_utf8")) +
                fixture.getValue("semantic_batches_utf8").jsonArray.map { "semantic_batch" to it } +
                listOf("render_configuration" to fixture.getValue("render_configuration_utf8")) +
                fixture.getValue("render_batches_utf8").jsonArray.map { "render_batch" to it }
            assertEquals(uploads.size, client.uploads.size)
            uploads.zip(client.uploads).forEach { (input, actual) ->
                assertEquals(input.first, actual.first)
                assertArrayEquals(input.second.jsonPrimitive.content.encodeToByteArray(), actual.second)
            }
            val semantic = fixture.getValue("semantic_result_utf8").jsonPrimitive.content.encodeToByteArray()
            val read = ByteArray(semantic.size)
            client.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(read, offset) }
            assertArrayEquals(semantic, read)
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
        }
    }

    @Test fun berlinDetailsStillRejectGlobalGranularAndNonshadowAuthorityBeforeRegistryOrHost() = runTest {
        val fixture = berlinCases().last()
        val global = berlinRequest(fixture, globalDetail = true)
        val rust = berlinRequest(fixture, mode = ExportEngineMode.rust)
        val incumbent = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        for (request in listOf(global, rust)) {
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            var candidates = 0
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; error("must skip") },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent.plan(request))
            assertEquals(0, candidates)
            assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            var reads = 0
            var creates = 0
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { reads++; error("must skip") },
                    TypeScriptDailyShadowHostFactory { creates++; error("must skip") }).plan(request)
                fail("unqualified authority entered the candidate")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason)
            }
            assertEquals(0, reads)
            assertEquals(0, creates)
        }
    }

    private fun berlinCases(): List<JsonObject> {
        val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-berlin-api-native-capture-v1.json"))
        assertEquals(58663, bytes.size)
        assertEquals("f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0", sha256Hex(bytes))
        return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            .getValue("cases").jsonArray.map { it.jsonObject }
    }

    private fun berlinRequest(fixture: JsonObject, mode: ExportEngineMode = ExportEngineMode.shadow,
        globalDetail: Boolean = false): FrozenAPIExportRequest {
        val capture = TypeScriptDailyShadowCapturedCase(fixture)
        val data = capture.data()
        val config = Json.parseToJsonElement(fixture.getValue("render_configuration_utf8").jsonPrimitive.content).jsonObject
        val api = config.getValue("api").jsonObject
        val zone = ZoneId.of(config.getValue("calendar_time_zone").jsonPrimitive.content)
        val context = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS, AndroidExportProfile.android_frozen_v4.publicProfileId)
        val settings = capture.settings().copy(includeGranularData = globalDetail,
            executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
        return FrozenAPIExportRequest.capture(listOf(data.date), listOf(data), emptyList(), settings, mode,
            APIExportIds(config.getValue("request_id").jsonPrimitive.content, config.getValue("session_id").jsonPrimitive.content),
            zone.id, Instant.parse(api.getValue("exported_at").jsonPrimitive.content),
            maxDaysPerBatch = api.getValue("max_days_per_batch").jsonPrimitive.int,
            maxEncodedBytes = api.getValue("max_encoded_bytes").jsonPrimitive.content.toULong())
    }
}

internal class ApiShadowFixture(val captured: TypeScriptDailyShadowCapturedCase, val case: JsonObject, val variant: JsonObject) {
    fun text(key: String): String = variant.getValue(key).jsonPrimitive.content
    fun texts(key: String): List<String> = variant.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun request(): FrozenAPIExportRequest {
        val config = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject
        val api = config.getValue("api").jsonObject
        val data = captured.data()
        return FrozenAPIExportRequest.capture(
            requestedDates = listOf(data.date), records = listOf(data), failedDateDetails = emptyList(),
            settings = captured.settings(), mode = ExportEngineMode.shadow,
            ids = APIExportIds(config.getValue("request_id").jsonPrimitive.content, config.getValue("session_id").jsonPrimitive.content),
            calendarTimeZone = case.getValue("calendar_time_zone").jsonPrimitive.content,
            exportedAt = Instant.parse(case.getValue("exported_at").jsonPrimitive.content),
            maxDaysPerBatch = api.getValue("max_days_per_batch").jsonPrimitive.int,
            maxEncodedBytes = variant.getValue("max_encoded_bytes").jsonPrimitive.content.toULong(),
        )
    }
    companion object {
        fun cases(): List<ApiShadowFixture> {
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-api-native-capture-v1.json"))
            assertEquals(138816, bytes.size)
            assertEquals("421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e", sha256Hex(bytes))
            val root = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            val captures = TypeScriptDailyShadowTestSupport.cases()
            return root.getValue("cases").jsonArray.flatMap { element ->
                val case = element.jsonObject
                val capture = captures.single { it.id == case.getValue("case_id").jsonPrimitive.content }
                case.getValue("variants").jsonArray.map { ApiShadowFixture(capture, case, it.jsonObject) }
            }.also { assertEquals(4, it.size) }
        }
        fun assertPlan(expected: JsonObject, actual: ExportArtifactPlan) {
            assertEquals(expected.getValue("schema").jsonPrimitive.content, actual.schema)
            assertEquals(expected.getValue("artifact_plan_version").jsonPrimitive.content.toUInt(), actual.artifactPlanVersion)
            assertEquals(expected.getValue("request_id").jsonPrimitive.content, actual.requestId)
            assertEquals(expected.getValue("session_id").jsonPrimitive.content, actual.sessionId)
            assertEquals(AndroidExportProfile.android_frozen_v4, actual.profile)
            assertEquals(expected.getValue("total_byte_count").jsonPrimitive.content.toULong(), actual.totalByteCount)
            val items = expected.getValue("items").jsonArray; assertEquals(1, items.size); assertEquals(1, actual.items.size)
            val original = items.single().jsonObject; val item = actual.items.single()
            assertEquals(original.getValue("artifact_id").jsonPrimitive.content, item.artifactId)
            assertEquals(original.getValue("relative_path").jsonPrimitive.content, item.relativePath)
            assertEquals(original.getValue("media_type").jsonPrimitive.content, item.mediaType)
            assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
            assertEquals(original.getValue("byte_count").jsonPrimitive.content.toULong(), item.byteCount)
            assertEquals(original.getValue("sha256").jsonPrimitive.content, item.sha256)
            assertTrue("exact frozen native API bytes", Base64.getDecoder().decode(original.getValue("content_base64").jsonPrimitive.content).contentEquals(item.content))
        }
    }
}
