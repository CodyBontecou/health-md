package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportOperationStore
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.apiExportCaptureSource
import com.healthmd.domain.model.*
import com.healthmd.domain.render.HealthMdRenderInputAdapter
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
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Actual empty native producer inputs; never constructs a successful HealthData/day. */
class TypeScriptApiFailureShadowIntegrationTest {
    @Test fun previewSelectsExactEmptyAndLockedOutcomesWithoutCapturingRecords() = runTest {
        val empty = TypeScriptApiFailureFixture.cases().single {
            it.text("case_id") == "none" && it.text("max_encoded_bytes") == "8388608"
        }
        val locked = TypeScriptApiFailureFixture.deviceLocked()
        val registry = TypeScriptDailyShadowProcessHost().use {
            FrozenV4ApiPreviewRegistry.decode(it.registry(FrozenV4ApiPreviewRegistry.REQUEST))
        }
        for ((fixture, reason) in listOf(empty to ExportFailureReason.NO_HEALTH_DATA, locked to ExportFailureReason.DEVICE_LOCKED)) {
            val original = fixture.request(reason = reason)
            val date = original.requestedDates.single()
            val capture = checkNotNull(original.captureContext).copy(exportProfileID = null)
            val saved = original.settings.copy(exportTarget = ExportTarget.API_ENDPOINT,
                executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
            val expected = fixture.value.getValue("native_api_plan").jsonObject
            val item = fixture.plan().items.single()
            for (control in listOf("selected", "legacy", "malformed", "saved-context", "duplicate", "denied")) {
                if (reason == ExportFailureReason.DEVICE_LOCKED && control == "denied") continue
                val mode = if (control == "legacy") ExportEngineMode.legacy else ExportEngineMode.shadow
                val settings = if (control == "saved-context") saved.copy(
                    executionSleepCaptureContext = capture, executionSleepCaptureAuthorityIsFrozen = true,
                ) else saved
                val health = mockk<HealthRepository>()
                var reads = 0
                every { health.isBeforeFirstUnlock() } returns (reason == ExportFailureReason.DEVICE_LOCKED)
                coEvery { health.resolveCaptureContext(any(), any()) } returns capture
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    assertEquals(listOf(date), firstArg<List<LocalDate>>())
                    reads++
                    if (control == "denied") throw SecurityException("synthetic permission denied")
                    emptyList()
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
                        assertTrue(request.records.isEmpty())
                        assertEquals(if (control == "denied") ExportFailureReason.ACCESS_DENIED else reason,
                            request.failedDateDetails.single().reason)
                        native.plan(request)
                    },
                    rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                    idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt }, zoneIdProvider = { capture.zoneId },
                    capturedTypeScriptPreviewPlanner = { request ->
                        candidateCalls++
                        assertTrue(request.records.isEmpty())
                        assertEquals(original.failedDateDetails, request.failedDateDetails)
                        val plan = planner.plan(request)
                        ApiShadowFixture.assertPlan(expected, plan)
                        if (control == "malformed") apiArtifactPlanFromBodies(request, listOf("{}".encodeToByteArray())) else plan
                    },
                )
                val result = runner.previewDates(if (control == "duplicate") listOf(date, date) else listOf(date), settings)
                assertEquals(1, result.requestedDateCount)
                assertEquals(0, result.previewedDateCount)
                assertFalse(result.isTruncated)
                if (control == "legacy") {
                    if (reason == ExportFailureReason.NO_HEALTH_DATA) assertTrue(result.days.isEmpty())
                    else {
                        assertEquals(reason, result.days.single().failureReason)
                        assertTrue(result.days.single().files.isEmpty())
                    }
                } else {
                    val day = result.days.single()
                    assertEquals(listOf(date), day.requestedDates)
                    val file = day.files.single()
                    assertEquals(item.relativePath, file.relativePath)
                    if (control != "denied") assertEquals(item.content.decodeToString(), file.content)
                }
                assertEquals(if (reason == ExportFailureReason.DEVICE_LOCKED) 0 else 1, reads)
                assertEquals(if (control == "selected" || control == "malformed") 1 else 0, candidateCalls)
                assertEquals(if (control == "selected" || control == "legacy") 0 else 1, nativeCalls)
                assertEquals(nativeCalls, rustCalls)
                assertEquals(candidateCalls, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                verify { listOf(uploader, credentials, store) wasNot Called }
            }
        }
    }

    @Test fun eightClosedFailuresUseOwnEmptySemanticsAndExactNativeApiPlanWithObserver() = runTest {
        compareExactFailureCases(TypeScriptApiFailureFixture.cases())
    }

    @Test fun twoAccessDeniedFailuresUseOwnEmptySemanticsAndExactNativeApiPlanWithObserver() = runTest {
        compareExactFailureCases(TypeScriptApiFailureFixture.accessDeniedCases(), ExportFailureReason.ACCESS_DENIED)
    }

    @Test fun beforeFirstUnlockUsesOwnEmptySemanticsAndExactNativeApiPlanWithObserver() = runTest {
        compareExactFailureCases(listOf(TypeScriptApiFailureFixture.deviceLocked()), ExportFailureReason.DEVICE_LOCKED)
    }

    private suspend fun compareExactFailureCases(fixtures: List<TypeScriptApiFailureFixture>,
        reason: ExportFailureReason = ExportFailureReason.NO_HEALTH_DATA) {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fixture in fixtures) {
            lateinit var client: TypeScriptDailyShadowProcessHost
            var registryCalls = 0; var candidateCalls = 0; var actual: ExportArtifactPlan? = null
            val request = fixture.request(reason = reason)
            assertEquals(reason, request.failedDateDetails.single().reason)
            val candidate = NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider {
                registryCalls++; assertSame(request, it); registry
            }, TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also { client = it } })
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                candidateCalls++; candidate.plan(it).also { plan -> actual = plan }
            }, TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, fixture.plan())
            ApiShadowFixture.assertPlan(fixture.value.getValue("native_api_plan").jsonObject, requireNotNull(actual))
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            assertEquals(1, candidateCalls); assertEquals(1, registryCalls); assertTrue(request.records.isEmpty())
            assertEquals(1, request.failedDateDetails.size)
            val expected = listOf("semantic_configuration" to fixture.text("semantic_configuration_utf8")) +
                fixture.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                listOf("render_configuration" to fixture.text("render_configuration_utf8")) +
                fixture.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(expected.size, client.uploads.size)
            expected.zip(client.uploads).forEach { (input, uploaded) ->
                assertEquals(input.first, uploaded.first)
                assertTrue("exact empty native producer bytes", input.second.encodeToByteArray().contentEquals(uploaded.second))
            }
            val semantic = fixture.text("semantic_result_utf8").encodeToByteArray(); val read = ByteArray(semantic.size)
            client.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(read, offset) }
            assertTrue("same owned empty semantic bytes", semantic.contentEquals(read))
            val empty = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(read)).jsonObject
            for (key in listOf("days", "rollups", "retained_extensions")) assertTrue(empty.getValue(key).jsonArray.isEmpty())
            assertEquals("0", empty.getValue("records_accepted").jsonPrimitive.content)
            assertEquals("0", empty.getValue("records_filtered").jsonPrimitive.content)
            assertEquals(1, client.closeCalls); assertEquals(0, client.cancelCalls); assertFalse(client.isProcessAlive)
        }
    }

    @Test fun nativeUnitProjectionStillRejectsEmptyPresentationAndClosedScopeRejectsBeforeAuthority() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val fixture = TypeScriptApiFailureFixture.cases().first(); val request = fixture.request()
        try {
            HealthMdRenderInputAdapter.encode(fixture.text("semantic_result_utf8").encodeToByteArray(), registry, "UTC",
                HealthMdRenderInputAdapter.Options(request.ids.requestId, listOf("json"), nativeApiUnits = true,
                    api = HealthMdRenderInputAdapter.ApiOptions(1, request.exportedAt.toString(), "android",
                        request.dateRangeStart.toString(), request.dateRangeEnd.toString())), presentationByOwnerDate = emptyMap())
            fail("successful native-unit guard was weakened")
        } catch (error: HealthMdRenderInputAdapter.AdapterException) { assertEquals("native API unit projection is unsupported", error.message) }
        val pins = listOf(ExportEngineMode.shadow, ExportEngineMode.rust).map { mode -> testPin(mode).copy(ianaTimeZone = "UTC") }
        val requests = listOf(fixture.request(reason = ExportFailureReason.UNKNOWN),
            fixture.request(reason = ExportFailureReason.ACCESS_DENIED, details = ""),
            fixture.request(reason = ExportFailureReason.ACCESS_DENIED, details = "synthetic_failure"), fixture.request(details = "\u0085"),
            fixture.request(zone = "Etc/UTC")) + pins.map { fixture.request(mode = it.engine, pin = it) } +
            TypeScriptApiFailureFixture.deviceLocked().let { locked ->
                listOf(
                    locked.request(reason = ExportFailureReason.DEVICE_LOCKED, details = ""),
                    locked.request(reason = ExportFailureReason.DEVICE_LOCKED, mode = ExportEngineMode.legacy),
                    locked.request(reason = ExportFailureReason.DEVICE_LOCKED, maxDays = 1),
                    locked.request(reason = ExportFailureReason.DEVICE_LOCKED, maxBytes = 1uL),
                )
            }
        for (invalid in requests) {
            var reads = 0; var creates = 0
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { reads++; registry },
                    TypeScriptDailyShadowHostFactory { creates++; error("must not create") }).plan(invalid)
                fail("unqualified failure scope accepted")
            } catch (error: TypeScriptDailyShadowException) { assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason) }
            assertEquals(0, reads); assertEquals(0, creates)
            var observations = 0
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { observations++; error("must skip unqualified failure") })
                .observe(invalid, fixture.plan())
            assertEquals(0, observations)
        }
        var calls = 0
        ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { calls++; error("Rust must skip") })
            .observe(fixture.request(mode = ExportEngineMode.rust), fixture.plan())
        assertEquals(0, calls)
    }

    @Test fun falseEmptySemanticCountersAndInventedHelperOrBadMetadataAreRejected() = runTest {
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val fixture = TypeScriptApiFailureFixture.cases().first()
        for (fault in listOf("records_accepted", "days", "rollups", "retained_extensions", "helper", "path", "count", "digest")) {
            val delegate = TypeScriptDailyShadowProcessHost()
            val semanticRoot = Json.parseToJsonElement(fixture.text("semantic_result_utf8")).jsonObject
            val changed = semanticRoot.toMutableMap()
            if (fault == "records_accepted") changed[fault] = JsonPrimitive(1)
            if (fault in listOf("days", "rollups", "retained_extensions")) changed[fault] = JsonArray(listOf(buildJsonObject { put("owner_date", "2026-03-15") }))
            val semantic = JsonObject(changed).toString().encodeToByteArray()
            val semanticFault = fault in listOf("records_accepted", "days", "rollups", "retained_extensions")
            fun descriptor() = buildJsonObject { put("byteCountDecimal", semantic.size.toString()); put("sha256", sha256Hex(semantic)) }
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    val op = command.getValue("op").jsonPrimitive.content
                    val raw = delegate.execute(controlJSON, chunkBase64)
                    val envelope = Json.parseToJsonElement(raw).jsonObject.toMutableMap()
                    if (semanticFault) {
                        if (op == "semanticDescriptor") envelope["result"] = descriptor()
                        if (op == "commitInput" && envelope["result"] is JsonObject) {
                            val result = envelope.getValue("result").jsonObject
                            if ("state" in result) envelope["result"] = JsonObject(result.toMutableMap().apply { put("result", descriptor()) })
                        }
                        if (op == "readSemanticResult") {
                            val offset = command.getValue("offsetDecimal").jsonPrimitive.content.toInt()
                            val maximum = command.getValue("maximumBytes").jsonPrimitive.int
                            envelope["result"] = buildJsonObject { put("offsetDecimal", offset.toString()); put("chunkBase64",
                                java.util.Base64.getEncoder().encodeToString(semantic.copyOfRange(offset, minOf(offset + maximum, semantic.size)))) }
                        }
                    }
                    if (fault == "helper" && op == "finishPlan") envelope["result"] = JsonObject(envelope.getValue("result").jsonObject.toMutableMap().apply { put("artifactCount", JsonPrimitive(2)) })
                    if (op == "artifactDescriptor" && fault in listOf("path", "count", "digest")) {
                        val item = envelope.getValue("result").jsonObject.toMutableMap()
                        when (fault) { "path" -> item["relativePath"] = JsonPrimitive("health/fabricated.json")
                            "count" -> item["byteCountDecimal"] = JsonPrimitive("33554433")
                            "digest" -> item["sha256"] = JsonPrimitive("0".repeat(64)) }
                        envelope["result"] = JsonObject(item)
                    }
                    return JsonObject(envelope).toString()
                }
                override fun cancel() = delegate.cancel()
                override fun close() = delegate.close()
            }
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }).plan(fixture.request())
                fail("false empty outcome accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(if (fault == "path") TypeScriptDailyShadowFailureReason.INVALID_PLAN
                    else TypeScriptDailyShadowFailureReason.INVALID_RESPONSE, error.reason)
            }
            assertEquals(1, delegate.closeCalls); assertEquals(1, delegate.cancelCalls); assertFalse(delegate.isProcessAlive)
        }
    }
}

internal class TypeScriptApiFailureFixture(val value: JsonObject) {
    fun text(key: String) = value.getValue(key).jsonPrimitive.content
    fun texts(key: String) = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun request(details: String? = originalDetails(), reason: ExportFailureReason = ExportFailureReason.NO_HEALTH_DATA,
        zone: String = "UTC", mode: ExportEngineMode = ExportEngineMode.shadow, pin: ExportEnginePin? = null,
        maxDays: Int? = null, maxBytes: ULong? = null): FrozenAPIExportRequest {
        val config = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject
        val api = config.getValue("api").jsonObject
        val date = LocalDate.parse(api.getValue("date_range_start").jsonPrimitive.content)
        val settings = TypeScriptDailyShadowTestSupport.cases().first().settings().copy(executionEnginePin = pin,
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of(zone), SleepDayAttribution.NIGHT_BEGINS, "android-frozen-v4"))
        return FrozenAPIExportRequest.capture(listOf(date), emptyList(), listOf(FailedDateDetail(date, reason, details)), settings,
            mode, APIExportIds(config.getValue("request_id").jsonPrimitive.content, config.getValue("session_id").jsonPrimitive.content),
            zone, Instant.parse(text("clock")), maxDaysPerBatch = maxDays ?: api.getValue("max_days_per_batch").jsonPrimitive.int,
            maxEncodedBytes = maxBytes ?: text("max_encoded_bytes").toULong())
    }
    private fun originalDetails(): String? {
        val value = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject.getValue("api").jsonObject
            .getValue("failed_date_details").jsonArray.single().jsonObject.getValue("error_details")
        return if (value === JsonNull) null else value.jsonPrimitive.content
    }
    fun plan(): ExportArtifactPlan = planFrom(value.getValue("native_api_plan").jsonObject)
    companion object {
        fun cases(): List<TypeScriptApiFailureFixture> {
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-api-failure-native-capture-v1.json"))
            assertEquals(106240, bytes.size); assertEquals("2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572", sha256Hex(bytes))
            return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray
                .map { TypeScriptApiFailureFixture(it.jsonObject) }.also { assertEquals(8, it.size) }
        }
        fun accessDeniedCases(): List<TypeScriptApiFailureFixture> {
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-api-access-denied-native-capture-v1.json"))
            // Coordinator pins the wrapper containing the two untouched actual native/Rust captures.
            assertEquals(ACCESS_DENIED_FIXTURE_BYTES, bytes.size)
            assertEquals(ACCESS_DENIED_FIXTURE_SHA256, sha256Hex(bytes))
            return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray
                .map { TypeScriptApiFailureFixture(it.jsonObject) }.also { assertEquals(2, it.size) }
        }
        private const val ACCESS_DENIED_FIXTURE_BYTES = 25982
        private const val ACCESS_DENIED_FIXTURE_SHA256 = "462fa8deabcbe8ec5b77d5cf5bcd120afd236c83b1688b4dab6989250ccbe8a3"

        fun deviceLocked(): TypeScriptApiFailureFixture {
            val path = "packages/healthmd-typescript/tests/fixtures/android-frozen-api-device-locked-native-capture-v1.json"
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(path))
            assertEquals(23770, bytes.size)
            assertEquals("7fd3b19c1c2bd705e543af9e12f46572eec704457b83ed4f46c4277d6b841af7", sha256Hex(bytes))
            val input = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
                .getValue("cases").jsonArray.single().jsonObject
            return TypeScriptApiFailureFixture(input).also { assertEquals("device-locked-null-details", it.text("case_id")) }
        }

        fun planFrom(value: JsonObject): ExportArtifactPlan {
            val item = value.getValue("items").jsonArray.single().jsonObject
            return ExportArtifactPlan(value.getValue("schema").jsonPrimitive.content, value.getValue("artifact_plan_version").jsonPrimitive.content.toUInt(),
                value.getValue("request_id").jsonPrimitive.content, value.getValue("session_id").jsonPrimitive.content, AndroidExportProfile.android_frozen_v4,
                listOf(ExportArtifactPlanItem(item.getValue("artifact_id").jsonPrimitive.content, item.getValue("relative_path").jsonPrimitive.content,
                    item.getValue("media_type").jsonPrimitive.content, ExportArtifactWriteMode.api_post,
                    java.util.Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content),
                    item.getValue("byte_count").jsonPrimitive.content.toULong(), item.getValue("sha256").jsonPrimitive.content)))
        }
    }
}
