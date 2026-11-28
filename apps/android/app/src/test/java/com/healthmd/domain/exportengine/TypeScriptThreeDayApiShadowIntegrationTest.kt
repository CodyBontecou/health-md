package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportOperationStore
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.apiExportCaptureSource
import com.healthmd.domain.model.*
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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Sealed actual SDK owner input; the missing middle day never becomes a semantic day. */
class TypeScriptThreeDayApiShadowIntegrationTest {
    @Test fun isolatedPreviewSelectsTypeScriptAndFallsBackAsOneCapturedRange() = runTest {
        val fixture = ThreeDayApiFixture.load()
        val original = fixture.request()
        val dates = original.requestedDates
        val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val saved = original.settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        val registry = TypeScriptDailyShadowProcessHost().use { FrozenV4ApiPreviewRegistry.decode(it.registry(FrozenV4ApiPreviewRegistry.REQUEST)) }
        for (mode in listOf(ExportEngineMode.legacy, ExportEngineMode.shadow)) {
            for (control in listOf("selected", "host-failure", "wrong-range", "reversed", "frozen", "caller-cancelled")) {
                val reads = mutableListOf<LocalDate>()
                val health = mockk<HealthRepository>()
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
                val entered = CompletableDeferred<Unit>()
                var candidateCalls = 0
                var nativeCalls = 0
                var rustCalls = 0
                var comparisonCalls = 0
                val builder = APIExportEnvelopeBuilder(JsonExporter())
                val planner = NativeTypeScriptApiShadowPlanner(registryProvider = { registry },
                    hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
                val runner = APIEndpointExportRunner(
                    captureSource = apiExportCaptureSource(health), envelopeBuilder = builder,
                    uploader = uploader, credentialStore = credentials, operationStore = store,
                    policyResolver = APIExportEnginePolicyResolver {
                        ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4)
                    },
                    nativePlanner = { request ->
                        nativeCalls++
                        assertEquals(dates, request.requestedDates)
                        assertEquals(original.records, request.records)
                        ProductionAPIExportNativePlanBuilder(builder).plan(request)
                    },
                    rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                    idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt },
                    zoneIdProvider = { capture.zoneId },
                    capturedTypeScriptPreviewPlanner = { request ->
                        candidateCalls++
                        assertEquals(ExportEngineMode.shadow, request.mode)
                        assertEquals(original.ids, request.ids)
                        assertEquals(original.records, request.records)
                        assertEquals(original.failedDateDetails, request.failedDateDetails)
                        assertEquals("android-frozen-v4", request.captureContext?.exportProfileID)
                        if (control == "caller-cancelled") {
                            entered.complete(Unit)
                            awaitCancellation()
                        }
                        if (control == "host-failure") throw CancellationException("synthetic candidate timeout")
                        val plan = planner.plan(request)
                        TypeScriptDailyShadowTestSupport.assertPlan(fixture.json("native_api_plan_utf8"), plan, 1)
                        if (control == "wrong-range") {
                            val body = Json.parseToJsonElement(plan.items.single().content.decodeToString()).jsonObject
                            val shortened = JsonObject(body.getValue("date_range").jsonObject + ("end" to JsonPrimitive(dates[1].toString())))
                            apiArtifactPlanFromBodies(request, listOf(JsonObject(body + ("date_range" to shortened)).toString().encodeToByteArray()))
                        } else plan
                    },
                    capturedTypeScriptPreviewObserver = APITypeScriptShadowObserver { _, _ -> comparisonCalls++ },
                )
                val callerDates = if (control == "reversed") dates.reversed() else dates
                val settings = if (control == "frozen") saved.copy(executionSleepCaptureContext = capture,
                    executionSleepCaptureAuthorityIsFrozen = true) else saved
                if (control == "caller-cancelled") {
                    val preview = async { runner.previewDates(callerDates, settings) }
                    entered.await()
                    preview.cancel()
                    preview.join()
                    assertTrue(preview.isCancelled)
                } else {
                    val preview = runner.previewDates(callerDates, settings)
                    assertEquals(2, preview.previewedDateCount)
                    assertEquals(dates, preview.days.single().requestedDates)
                    val file = preview.days.single().files.single()
                    assertEquals(fixture.text("native_api_body_utf8"), file.content)
                    assertEquals(if (mode == ExportEngineMode.legacy) "POST/api-v1.json" else apiArtifactPath(original.ids.requestId, 0),
                        file.relativePath)
                }
                assertEquals(dates.reversed(), reads)
                assertEquals(if (control == "reversed" || control == "frozen") 0 else 1, candidateCalls)
                assertEquals(if (mode == ExportEngineMode.shadow && control != "selected" && control != "caller-cancelled") 1 else 0, nativeCalls)
                assertEquals(nativeCalls, rustCalls)
                assertEquals(0, comparisonCalls)
                assertEquals(if (control == "selected" || control == "wrong-range") 1 else 0, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                verify { listOf(uploader, credentials, store) wasNot Called }
            }
        }
    }

    @Test fun capturedPreviewMatchesArchivedNativeBodyWithRustMissingOrLegacyFallback() = runTest {
        val fixture = ThreeDayApiFixture.load()
        val original = fixture.request()
        val dates = original.requestedDates
        val saved = original.settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val registryResponse = TypeScriptDailyShadowProcessHost().use { it.registry(FrozenV4ApiPreviewRegistry.REQUEST) }
        for (mode in listOf(ExportEngineMode.legacy, ExportEngineMode.shadow)) {
            for (control in listOf("selected", "bad-registry", "duplicate", "frozen")) {
                val reads = mutableListOf<LocalDate>()
                val health = mockk<HealthRepository>()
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
                var rustCalls = 0
                var registryCalls = 0
                var nativeCalls = 0
                val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
                val diagnostic = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
                    enabled = true,
                    candidate = {
                        NativeTypeScriptApiShadowPlanner(registryProvider = {
                            registryCalls++
                            assertEquals(ExportEngineMode.shadow, it.mode)
                            assertEquals(original.ids, it.ids)
                            assertEquals(original.failedDateDetails, it.failedDateDetails)
                            FrozenV4ApiPreviewRegistry.decode(if (control == "bad-registry") registryResponse + " " else registryResponse)
                        }, hostFactory = TypeScriptDailyShadowHostFactory {
                            TypeScriptDailyShadowProcessHost().also(hosts::add)
                        })
                    },
                    evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
                ))
                val builder = APIExportEnvelopeBuilder(JsonExporter())
                val runner = APIEndpointExportRunner(
                    captureSource = apiExportCaptureSource(health), envelopeBuilder = builder,
                    uploader = uploader, credentialStore = credentials, operationStore = store,
                    policyResolver = APIExportEnginePolicyResolver {
                        ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4)
                    },
                    nativePlanner = {
                        nativeCalls++
                        ProductionAPIExportNativePlanBuilder(builder).plan(it)
                    },
                    rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                    idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt },
                    zoneIdProvider = { capture.zoneId },
                    capturedTypeScriptPreviewObserver = APITypeScriptShadowObserver { request, incumbent ->
                        TypeScriptDailyShadowTestSupport.assertPlan(fixture.json("native_api_plan_utf8"), incumbent, 1)
                        diagnostic.observe(request, incumbent)
                    },
                )
                val settings = if (control == "frozen") saved.copy(executionSleepCaptureContext = capture,
                    executionSleepCaptureAuthorityIsFrozen = true) else saved
                val preview = runner.previewDates(if (control == "duplicate") dates + dates.first() else dates, settings)
                val file = preview.days.single().files.single()
                assertEquals(dates, preview.days.single().requestedDates)
                assertEquals(2, preview.previewedDateCount)
                assertEquals(fixture.text("native_api_body_utf8"), file.content)
                assertEquals(if (mode == ExportEngineMode.legacy) "POST/api-v1.json" else apiArtifactPath(original.ids.requestId, 0),
                    file.relativePath)
                assertEquals(dates.reversed(), reads)
                assertEquals(if (mode == ExportEngineMode.shadow) 1 else 0, nativeCalls)
                assertEquals(nativeCalls, rustCalls)
                assertEquals(if (control == "selected" || control == "bad-registry") 1 else 0, registryCalls)
                assertEquals(if (control == "selected") 1 else 0, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                when (control) {
                    "selected" -> assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                    "bad-registry" -> assertEquals(TypeScriptApiShadowEvidence.Failed(
                        AndroidExportProfile.android_frozen_v4, TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE), evidence.single())
                    else -> assertTrue(evidence.isEmpty())
                }
                verify { listOf(uploader, credentials, store) wasNot Called }
            }
        }
    }

    @Test fun ownSemanticAndAllThreeArtifactsMatchSealedNativeAndRustCapture() = runTest {
        val fixture = ThreeDayApiFixture.load()
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val request = fixture.request()
        val delegate = TypeScriptDailyShadowProcessHost()
        val trace = ReadoutTrace(delegate)
        var registryCalls = 0
        var candidateCalls = 0
        var plan: ExportArtifactPlan? = null
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val planner = NativeTypeScriptApiShadowPlanner(
            TypeScriptApiShadowRegistryProvider { registryCalls++; assertSame(request, it); registry },
            TypeScriptDailyShadowHostFactory { trace },
        )
        ComparingTypeScriptApiShadowObserver(
            APITypeScriptCandidatePlanner { candidateCalls++; planner.plan(it).also { result -> plan = result } },
            TypeScriptApiShadowEvidenceSink(evidence::add),
        ).observe(request, fixture.nativePlan())
        assertEquals(1, registryCalls)
        assertEquals(1, candidateCalls)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        TypeScriptDailyShadowTestSupport.assertPlan(fixture.json("native_api_plan_utf8"), requireNotNull(plan), 1)

        val expectedUploads = listOf("semantic_configuration" to fixture.text("semantic_configuration_utf8")) +
            fixture.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to fixture.text("render_configuration_utf8")) +
            fixture.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(2, fixture.texts("semantic_batches_utf8").size)
        assertEquals(expectedUploads.size, delegate.uploads.size)
        expectedUploads.zip(delegate.uploads).forEach { (expected, actual) ->
            assertEquals(expected.first, actual.first)
            assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
        }
        val semantic = ByteArray(fixture.text("semantic_result_utf8").encodeToByteArray().size)
        delegate.semanticReads.forEach { (offset, bytes) -> bytes.copyInto(semantic, offset) }
        assertArrayEquals(fixture.text("semantic_result_utf8").encodeToByteArray(), semantic)
        assertEquals("37a8530843903a964f5a9b17d1da0c70ea1f9df3edc1474c11594b36fe440e2d", sha256Hex(semantic))
        val dates = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(semantic)).jsonObject
            .getValue("days").jsonArray.map { it.jsonObject.getValue("owner_date").jsonPrimitive.content }
        assertEquals(listOf("2026-07-10", "2026-07-12"), dates)

        val full = fixture.json("artifact_plan_utf8")
        assertEquals(3, requireNotNull(trace.header).getValue("artifactCount").jsonPrimitive.int)
        assertEquals("1690", requireNotNull(trace.header).getValue("totalByteCountDecimal").jsonPrimitive.content)
        val items = full.getValue("items").jsonArray
        assertEquals(3, trace.descriptors.size)
        items.forEachIndexed { index, element ->
            val expected = element.jsonObject
            val descriptor = trace.descriptors[index]
            for ((wire, native) in listOf("artifact_id" to "artifactId", "relative_path" to "relativePath",
                "media_type" to "mediaType", "write_mode" to "writeMode", "byte_count" to "byteCountDecimal", "sha256" to "sha256")) {
                assertEquals(expected.getValue(wire).jsonPrimitive.content, descriptor.getValue(native).jsonPrimitive.content)
            }
            val bytes = Base64.getDecoder().decode(expected.getValue("content_base64").jsonPrimitive.content)
            val actual = ByteArray(bytes.size)
            trace.artifactReads.getValue(index).forEach { (offset, chunk) -> chunk.copyInto(actual, offset) }
            assertArrayEquals(bytes, actual)
        }
        assertEquals(1, delegate.closeCalls)
        assertEquals(0, delegate.cancelCalls)
        assertEquals(0L, delegate.diagnosticBytes)
        assertFalse(delegate.isProcessAlive)
    }

    @Test fun unsupportedThreeDaySettingsOutcomesAndOldPinsStopBeforeRegistryAndHost() = runTest {
        val fixture = ThreeDayApiFixture.load()
        val original = fixture.request()
        val requests = listOf(
            fixture.request(settings = original.settings.copy(includeMetadata = false)),
            fixture.request(settings = original.settings.copy(exportFormats = setOf(ExportFormat.JSON))),
            fixture.request(maxDays = 1),
            fixture.request(failures = listOf(FailedDateDetail(original.requestedDates[1], ExportFailureReason.UNKNOWN))),
            fixture.request(failures = listOf(FailedDateDetail(original.requestedDates[1], ExportFailureReason.NO_HEALTH_DATA, "visible"))),
            fixture.request(records = original.records.mapIndexed { index, record -> if (index == 0) record.copy(activity = ActivityData(steps = 0)) else record }),
            fixture.request(mode = ExportEngineMode.rust),
        ) + listOf(ExportEngineMode.shadow, ExportEngineMode.rust).map { mode ->
            fixture.request(mode = mode, settings = original.settings.copy(executionEnginePin = testPin(mode).copy(ianaTimeZone = "UTC")))
        }
        for (request in requests) {
            var candidates = 0
            val before = request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical)
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; error("must skip") },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, fixture.nativePlan())
            assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            assertEquals(0, candidates)
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { error("no registry") },
                    TypeScriptDailyShadowHostFactory { error("no host") }).plan(request)
                fail("unsupported three-day candidate accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason)
            }
            assertEquals(before, request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
        }
    }

    @Test fun exactFullPlanCountOrderDigestAndTotalFailClosed() = runTest {
        val fixture = ThreeDayApiFixture.load()
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fault in listOf("low_count", "high_count", "order", "digest", "total")) {
            val delegate = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    val envelope = Json.parseToJsonElement(delegate.execute(controlJSON, chunkBase64)).jsonObject.toMutableMap()
                    val op = command.getValue("op").jsonPrimitive.content
                    if (op == "finishPlan") {
                        val value = envelope.getValue("result").jsonObject.toMutableMap()
                        when (fault) {
                            "low_count" -> value["artifactCount"] = JsonPrimitive(2)
                            "high_count" -> value["artifactCount"] = JsonPrimitive(4)
                            "total" -> value["totalByteCountDecimal"] = JsonPrimitive("0")
                        }
                        envelope["result"] = JsonObject(value)
                    }
                    if (op == "artifactDescriptor") {
                        val index = command.getValue("index").jsonPrimitive.int
                        val value = envelope.getValue("result").jsonObject.toMutableMap()
                        if (fault == "order" && index == 0) value["relativePath"] = JsonPrimitive("health/2026-07-12.json")
                        if (fault == "digest" && index == 2) value["sha256"] = JsonPrimitive("0".repeat(64))
                        envelope["result"] = JsonObject(value)
                    }
                    return JsonObject(envelope).toString()
                }
                override fun cancel() = delegate.cancel()
                override fun close() = delegate.close()
            }
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { client }).plan(fixture.request())
                fail("malformed three-day readout accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(if (fault == "order" || fault == "total") TypeScriptDailyShadowFailureReason.INVALID_PLAN
                    else TypeScriptDailyShadowFailureReason.INVALID_RESPONSE, error.reason)
            }
            assertEquals(1, delegate.cancelCalls)
            assertEquals(1, delegate.closeCalls)
            assertFalse(delegate.isProcessAlive)
        }
    }

    private class ReadoutTrace(private val delegate: TypeScriptDailyShadowProcessHost) : TypeScriptDailyShadowHostClient {
        var header: JsonObject? = null
        val descriptors = mutableListOf<JsonObject>()
        val artifactReads = mutableMapOf<Int, MutableList<Pair<Int, ByteArray>>>()
        override fun execute(controlJSON: String, chunkBase64: String): String {
            val command = Json.parseToJsonElement(controlJSON).jsonObject
            val response = delegate.execute(controlJSON, chunkBase64)
            val result = Json.parseToJsonElement(response).jsonObject["result"]
            when (command.getValue("op").jsonPrimitive.content) {
                "finishPlan" -> header = result?.jsonObject
                "artifactDescriptor" -> descriptors.add(requireNotNull(result).jsonObject)
                "readArtifact" -> {
                    val value = requireNotNull(result).jsonObject
                    val index = command.getValue("index").jsonPrimitive.int
                    artifactReads.getOrPut(index) { mutableListOf() }.add(value.getValue("offsetDecimal").jsonPrimitive.int to
                        Base64.getDecoder().decode(value.getValue("chunkBase64").jsonPrimitive.content))
                }
            }
            return response
        }
        override fun cancel() = delegate.cancel()
        override fun close() = delegate.close()
    }
}

private class ThreeDayApiFixture(val value: JsonObject) {
    fun text(key: String): String = value.getValue(key).jsonPrimitive.content
    fun texts(key: String): List<String> = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun json(key: String): JsonObject = Json.parseToJsonElement(text(key)).jsonObject
    private val captured get() = value.getValue("captured_request").jsonObject
    fun request(
        settings: ExportSettings? = null,
        mode: ExportEngineMode = ExportEngineMode.shadow,
        records: List<HealthData>? = null,
        failures: List<FailedDateDetail>? = null,
        maxDays: Int = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS,
    ): FrozenAPIExportRequest {
        val frozen = settings ?: Json.decodeFromString(ExportSettings.serializer(), captured.getValue("settings_utf8").jsonPrimitive.content).copy(
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS, "android-frozen-v4"),
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        return FrozenAPIExportRequest.capture(
            captured.getValue("requested_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) },
            records ?: captured.getValue("records_utf8").jsonArray.map { Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content) },
            failures ?: captured.getValue("failed_date_details").jsonArray.map { it.jsonObject.let { failure ->
                FailedDateDetail(LocalDate.parse(failure.getValue("date").jsonPrimitive.content),
                    ExportFailureReason.valueOf(failure.getValue("reason").jsonPrimitive.content),
                    failure.getValue("error_details").let { details -> if (details === JsonNull) null else details.jsonPrimitive.content })
            } }, frozen, mode,
            APIExportIds(captured.getValue("request_id").jsonPrimitive.content, captured.getValue("session_id").jsonPrimitive.content),
            captured.getValue("calendar_time_zone").jsonPrimitive.content,
            Instant.parse(captured.getValue("exported_at").jsonPrimitive.content), maxDays,
            captured.getValue("max_encoded_bytes_decimal").jsonPrimitive.content.toULong(),
        )
    }
    fun nativePlan(): ExportArtifactPlan {
        val plan = json("native_api_plan_utf8")
        return ExportArtifactPlan(plan.getValue("schema").jsonPrimitive.content,
            plan.getValue("artifact_plan_version").jsonPrimitive.content.toUInt(),
            plan.getValue("request_id").jsonPrimitive.content, plan.getValue("session_id").jsonPrimitive.content,
            AndroidExportProfile.android_frozen_v4,
            plan.getValue("items").jsonArray.map { it.jsonObject.let { item -> ExportArtifactPlanItem(
                item.getValue("artifact_id").jsonPrimitive.content, item.getValue("relative_path").jsonPrimitive.content,
                item.getValue("media_type").jsonPrimitive.content, ExportArtifactWriteMode.api_post,
                Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content),
                item.getValue("byte_count").jsonPrimitive.content.toULong(), item.getValue("sha256").jsonPrimitive.content) } },
            plan.getValue("total_byte_count").jsonPrimitive.content.toULong())
    }
    companion object {
        fun load(): ThreeDayApiFixture {
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-three-day-native-capture-v1.json"))
            assertEquals(26456, bytes.size)
            assertEquals("0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5", sha256Hex(bytes))
            return ThreeDayApiFixture(Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("case").jsonObject)
        }
    }
}
