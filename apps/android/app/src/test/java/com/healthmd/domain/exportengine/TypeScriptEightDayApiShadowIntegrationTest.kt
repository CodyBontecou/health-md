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
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Standalone lower candidate and its typed artifact readout. */
class TypeScriptEightDayApiShadowIntegrationTest {
    @Test fun previewSelectsCompleteDefaultSplitOrFallsBackForTheWholeCapturedRange() = runTest {
        val fixture = EightDayFixture.load()
        val original = fixture.request()
        val dates = original.requestedDates
        val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val saved = original.settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        val registry = TypeScriptDailyShadowProcessHost().use { FrozenV4ApiPreviewRegistry.decode(it.registry(FrozenV4ApiPreviewRegistry.REQUEST)) }
        val builder = APIExportEnvelopeBuilder(JsonExporter())
        val native = ProductionAPIExportNativePlanBuilder(builder)
        for (control in listOf("selected", "short", "short-legacy", "wrong-partition", "bad-second", "legacy-full", "reversed")) {
            val legacy = control in setOf("short-legacy", "legacy-full")
            val mode = if (legacy) ExportEngineMode.legacy else ExportEngineMode.shadow
            val short = control == "short" || control == "short-legacy"
            val attempted = if (short) dates.takeLast(5) else dates
            val expected = when {
                short -> native.plan(fixture.request(dates = attempted, records = original.records.takeLast(5)))
                control == "legacy-full" -> null
                else -> fixture.nativePlan()
            }
            val health = mockk<HealthRepository>()
            val reads = mutableListOf<LocalDate>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.resolveCaptureContext(any(), any()) } returns capture
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val date = firstArg<List<LocalDate>>().single()
                reads += date
                listOf(original.records.single { it.date == date })
            }
            val uploader = mockk<APIExportUploader>()
            val credentials = mockk<APIExportCredentialStore>()
            val store = mockk<APIExportOperationStore>()
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            var candidateCalls = 0
            var nativeCalls = 0
            var rustCalls = 0
            val planner = NativeTypeScriptApiShadowPlanner(registryProvider = { registry },
                hostFactory = TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
            val runner = APIEndpointExportRunner(
                captureSource = apiExportCaptureSource(health), envelopeBuilder = builder,
                uploader = uploader, credentialStore = credentials, operationStore = store,
                policyResolver = { ResolvedExportEnginePolicy(mode, AndroidExportProfile.android_frozen_v4, ExportEnginePolicyTarget.API_V1_FROZEN_V4) },
                nativePlanner = { request ->
                    nativeCalls++
                    assertEquals(attempted, request.requestedDates)
                    assertEquals(original.records.filter { it.date in attempted }, request.records)
                    native.plan(request)
                },
                rustPlanner = { rustCalls++; throw UnsatisfiedLinkError("synthetic missing JNI") },
                idSource = APIExportIdSource { original.ids }, clock = { original.exportedAt }, zoneIdProvider = { capture.zoneId },
                capturedTypeScriptPreviewPlanner = { request ->
                    candidateCalls++
                    assertEquals(attempted, request.requestedDates)
                    assertEquals(original.records.filter { it.date in attempted }, request.records)
                    val candidate = planner.plan(request)
                    assertTrue(ExportArtifactPlanComparator().compare(checkNotNull(expected), candidate).matches)
                    when (control) {
                        "wrong-partition" -> native.plan(fixture.request(maxDays = 6))
                        "bad-second" -> apiArtifactPlanFromBodies(request, listOf(candidate.items.first().content, "{}".encodeToByteArray()))
                        else -> candidate
                    }
                },
            )
            val result = runner.previewDates(if (control == "reversed") dates.reversed() else dates, saved,
                maxPreviewDays = if (short) 5 else 8)
            assertEquals(8, result.requestedDateCount)
            assertEquals(attempted.size, result.previewedDateCount)
            assertEquals(short, result.isTruncated)
            assertEquals(if (legacy) listOf(attempted) else attempted.chunked(7), result.days.map { it.requestedDates })
            val files = result.days.map { it.files.single() }
            if (legacy) assertEquals("POST/api-v1.json", files.single().relativePath)
            if (expected != null) {
                assertEquals(expected.items.map { it.content.decodeToString() }, files.map { it.content })
                if (!legacy) assertEquals(expected.items.map { it.relativePath }, files.map { it.relativePath })
            }
            assertEquals(attempted.reversed(), reads)
            assertEquals(if (control == "legacy-full" || control == "reversed") 0 else 1, candidateCalls)
            assertEquals(if (control in setOf("wrong-partition", "bad-second", "reversed")) 1 else 0, nativeCalls)
            assertEquals(nativeCalls, rustCalls)
            assertEquals(candidateCalls, hosts.size)
            assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
            verify { listOf(uploader, credentials, store) wasNot Called }
        }
    }

    @Test fun ownEightDaySemanticAndTenArtifactsMatchNativeDefaultSplit() = runTest {
        val fixture = EightDayFixture.load()
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        val request = fixture.request()
        assertTrue(request.settings.executionSleepCaptureAuthorityIsFrozen)
        assertNull(request.suppliedPin)
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(request.requestedDates))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(
            request.requestedDates, request.settings.copy(dataTypes = DataTypeSelection()),
        ))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(
            debug = false, buildType = "debug", configuredApiFrozenV4 = "shadow",
        ))
        val delegate = TypeScriptDailyShadowProcessHost()
        val trace = EightDayReadout(delegate)
        var registryReads = 0
        var hosts = 0
        var candidateCalls = 0
        var selected: ExportArtifactPlan? = null
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val planner = NativeTypeScriptApiShadowPlanner(
            TypeScriptApiShadowRegistryProvider { registryReads++; assertSame(request, it); registry },
            TypeScriptDailyShadowHostFactory { hosts++; trace },
        )
        ComparingTypeScriptApiShadowObserver(
            APITypeScriptCandidatePlanner { candidateCalls++; planner.plan(it).also { plan -> selected = plan } },
            TypeScriptApiShadowEvidenceSink(evidence::add),
        ).observe(request, fixture.nativePlan())
        assertEquals(1, registryReads)
        assertEquals(1, hosts)
        assertEquals(1, candidateCalls)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        val api = checkNotNull(selected)
        TypeScriptDailyShadowTestSupport.assertPlan(fixture.json("native_api_plan_utf8"), api, 2)
        assertEquals(listOf(3730uL, 862uL), api.items.map { it.byteCount })
        assertEquals(4592uL, api.totalByteCount)
        fixture.texts("native_api_bodies_utf8").zip(api.items).forEach { (body, item) ->
            assertArrayEquals(body.encodeToByteArray(), item.content)
        }

        val expectedUploads = listOf("semantic_configuration" to fixture.text("semantic_configuration_utf8")) +
            fixture.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to fixture.text("render_configuration_utf8")) +
            fixture.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(11, expectedUploads.size)
        assertEquals(expectedUploads.size, delegate.uploads.size)
        expectedUploads.zip(delegate.uploads).forEach { (expected, observed) ->
            assertEquals(expected.first, observed.first)
            assertArrayEquals(expected.second.encodeToByteArray(), observed.second)
        }
        val semantic = ByteArrayOutputStream()
        delegate.semanticReads.forEach { (offset, bytes) ->
            assertEquals(semantic.size(), offset)
            semantic.write(bytes)
        }
        val actualSemantic = semantic.toByteArray()
        assertEquals(2682, actualSemantic.size)
        assertEquals("5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372", sha256Hex(actualSemantic))
        assertArrayEquals(fixture.text("semantic_result_utf8").encodeToByteArray(), actualSemantic)

        val full = trace.plan()
        TypeScriptDailyShadowTestSupport.assertPlan(fixture.json("artifact_plan_utf8"), full, 10)
        assertEquals(5576uL, full.totalByteCount)
        assertEquals(request.requestedDates.map { "health/$it.json" }, full.items.take(8).map { it.relativePath })
        assertEquals(List(8) { 123uL }, full.items.take(8).map { it.byteCount })
        assertEquals(full.items.drop(8), api.items)
        assertEquals(1, trace.disposals)
        assertEquals(1, delegate.closeCalls)
        assertEquals(0, delegate.cancelCalls)
        assertEquals(0L, delegate.diagnosticBytes)
        assertFalse(delegate.isProcessAlive)
    }

    @Test fun pinsCountsUnsupportedSettingsAndOutcomesStayOutsideBothLowerEntrypoints() = runTest {
        val fixture = EightDayFixture.load()
        val current = fixture.request()
        val original = current.records
        val gap = current.requestedDates.last().plusDays(1)
        val old = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC",
            registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u)
        assertTrue(ExportEnginePinCodec.isStructurallyValid(old))
        val denied = listOf(
            fixture.request(settings = current.settings.copy(includeMetadata = false)),
            fixture.request(settings = current.settings.copy(exportFormats = setOf(ExportFormat.JSON))),
            fixture.request(settings = current.settings.copy(executionSleepCaptureAuthorityIsFrozen = false)),
            fixture.request(settings = current.settings.copy(executionEnginePin = old, executionEngineAuthorityIsFrozen = true)),
            fixture.request(mode = ExportEngineMode.rust),
            fixture.request(maxDays = 6),
            fixture.request(maxBytes = 8388607uL),
            fixture.request(records = listOf(original.first().copy(activity = ActivityData(steps = 0))) + original.drop(1)),
            fixture.request(records = listOf(original.first().copy(body = BodyData(weight = 81.0))) + original.drop(1)),
            fixture.request(dates = current.requestedDates + current.requestedDates.last().plusDays(1),
                records = original + original.last().copy(date = current.requestedDates.last().plusDays(1))),
            fixture.request(dates = current.requestedDates.dropLast(1) + gap,
                records = original.dropLast(1) + original.last().copy(date = gap)),
            fixture.request(records = original.drop(1),
                failures = listOf(FailedDateDetail(original.first().date, ExportFailureReason.NO_HEALTH_DATA))),
        )
        for (request in denied) {
            val pin = request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical)
            var candidates = 0
            var registries = 0
            var hosts = 0
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(
                APITypeScriptCandidatePlanner { candidates++; error("Unexpected candidate") },
                TypeScriptApiShadowEvidenceSink(evidence::add),
            ).observe(request, fixture.nativePlan())
            assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            assertEquals(0, candidates)
            try {
                NativeTypeScriptApiShadowPlanner(
                    TypeScriptApiShadowRegistryProvider { registries++; error("Unexpected registry") },
                    TypeScriptDailyShadowHostFactory { hosts++; error("Unexpected host") },
                ).plan(request)
                fail("Unsupported eight-day scope accepted")
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, error.reason)
            }
            assertEquals(0, registries)
            assertEquals(0, hosts)
            assertEquals(pin, request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
        }
    }

    @Test fun invalidReadoutAndCallerCancellationCloseTheActualHost() = runTest {
        val fixture = EightDayFixture.load()
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (fault in Fault.entries) {
            val delegate = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient by delegate {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    val op = command.text("op")
                    val index = command["index"]?.jsonPrimitive?.int
                    if (fault == Fault.CANCEL && op == "readArtifact" && index == 9) {
                        throw CancellationException("synthetic caller cancellation")
                    }
                    val response = delegate.execute(controlJSON, chunkBase64)
                    val mutation = when {
                        fault == Fault.COUNT && op == "finishPlan" -> "artifactCount" to JsonPrimitive(9)
                        fault == Fault.TOTAL && op == "finishPlan" -> "totalByteCountDecimal" to JsonPrimitive("5577")
                        fault == Fault.HELPER_PATH && op == "artifactDescriptor" && index == 0 ->
                            "relativePath" to JsonPrimitive("health/2026-07-28.json")
                        fault == Fault.SECOND_MODE && op == "artifactDescriptor" && index == 9 ->
                            "writeMode" to JsonPrimitive("overwrite")
                        fault == Fault.SECOND_DIGEST && op == "artifactDescriptor" && index == 9 ->
                            "sha256" to JsonPrimitive("0".repeat(64))
                        else -> return response
                    }
                    val envelope = Json.parseToJsonElement(response).jsonObject
                    val revised = envelope.getValue("result").jsonObject + mutation
                    return JsonObject(envelope + ("result" to JsonObject(revised))).toString()
                }
            }
            try {
                NativeTypeScriptApiShadowPlanner(TypeScriptApiShadowRegistryProvider { registry },
                    TypeScriptDailyShadowHostFactory { client }).plan(fixture.request())
                fail("Malformed or cancelled candidate returned")
            } catch (error: CancellationException) {
                assertEquals(Fault.CANCEL, fault)
            } catch (error: TypeScriptDailyShadowException) {
                assertEquals(fault.reason, error.reason)
            }
            assertEquals(1, delegate.cancelCalls)
            assertEquals(1, delegate.closeCalls)
            assertFalse(delegate.isProcessAlive)
        }
    }

    private enum class Fault(val reason: TypeScriptDailyShadowFailureReason?) {
        COUNT(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE),
        TOTAL(TypeScriptDailyShadowFailureReason.INVALID_PLAN),
        HELPER_PATH(TypeScriptDailyShadowFailureReason.INVALID_PLAN),
        SECOND_MODE(TypeScriptDailyShadowFailureReason.INVALID_PLAN),
        SECOND_DIGEST(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE),
        CANCEL(null),
    }

    private class EightDayReadout(private val delegate: TypeScriptDailyShadowProcessHost) : TypeScriptDailyShadowHostClient by delegate {
        private var header: JsonObject? = null
        private val metadata = mutableListOf<JsonObject>()
        private val reads = mutableMapOf<Int, ByteArrayOutputStream>()
        var disposals = 0
            private set

        override fun execute(controlJSON: String, chunkBase64: String): String {
            val command = Json.parseToJsonElement(controlJSON).jsonObject
            val response = delegate.execute(controlJSON, chunkBase64)
            val result = Json.parseToJsonElement(response).jsonObject.getValue("result")
            when (command.text("op")) {
                "finishPlan" -> header = result.jsonObject
                "artifactDescriptor" -> {
                    assertEquals(metadata.size, command.getValue("index").jsonPrimitive.int)
                    metadata += result.jsonObject
                }
                "readArtifact" -> {
                    val wire = result.jsonObject
                    val index = command.getValue("index").jsonPrimitive.int
                    val bytes = reads.getOrPut(index) { ByteArrayOutputStream() }
                    assertEquals(bytes.size(), wire.text("offsetDecimal").toInt())
                    bytes.write(Base64.getDecoder().decode(wire.text("chunkBase64")))
                }
                "disposeSession" -> disposals++
            }
            return response
        }

        fun plan(): ExportArtifactPlan {
            val info = checkNotNull(header)
            assertEquals(10, info.getValue("artifactCount").jsonPrimitive.int)
            assertEquals(10, metadata.size)
            assertEquals((0 until 10).toSet(), reads.keys)
            return ExportArtifactPlan(
                info.text("schema"), info.getValue("artifactPlanVersion").jsonPrimitive.content.toUInt(),
                info.text("requestId"), info.text("sessionId"), AndroidExportProfile.valueOf(info.text("profile")),
                metadata.mapIndexed { index, item ->
                    ExportArtifactPlanItem(item.text("artifactId"), item.text("relativePath"), item.text("mediaType"),
                        ExportArtifactWriteMode.valueOf(item.text("writeMode")), reads.getValue(index).toByteArray(),
                        item.text("byteCountDecimal").toULong(), item.text("sha256"))
                },
                info.text("totalByteCountDecimal").toULong(),
            )
        }
    }
}

private class EightDayFixture(val value: JsonObject) {
    fun text(key: String) = value.text(key)
    fun texts(key: String) = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun json(key: String) = Json.parseToJsonElement(text(key)).jsonObject
    private val captured = value.getValue("captured_request").jsonObject

    fun request(
        settings: ExportSettings = Json.decodeFromString(ExportSettings.serializer(), captured.text("settings_utf8")).copy(
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS,
                AndroidExportProfile.android_frozen_v4.publicProfileId),
            executionSleepCaptureAuthorityIsFrozen = true,
        ),
        dates: List<LocalDate> = captured.getValue("dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) },
        records: List<HealthData> = captured.getValue("records_utf8").jsonArray.map {
            Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content)
        },
        failures: List<FailedDateDetail> = emptyList(),
        mode: ExportEngineMode = ExportEngineMode.shadow,
        maxDays: Int = captured.text("max_days_per_batch").toInt(),
        maxBytes: ULong = captured.text("max_encoded_bytes_decimal").toULong(),
    ) = FrozenAPIExportRequest.capture(
        dates, records, failures, settings, mode,
        APIExportIds(captured.text("request_id"), captured.text("session_id")),
        captured.text("clock_zone"), Instant.parse(captured.text("exported_at")), maxDays, maxBytes,
    )

    fun nativePlan(): ExportArtifactPlan {
        val plan = json("native_api_plan_utf8")
        return ExportArtifactPlan(plan.text("schema"), plan.text("artifact_plan_version").toUInt(),
            plan.text("request_id"), plan.text("session_id"), AndroidExportProfile.valueOf(plan.text("profile")),
            plan.getValue("items").jsonArray.map { element ->
                val item = element.jsonObject
                ExportArtifactPlanItem(item.text("artifact_id"), item.text("relative_path"), item.text("media_type"),
                    ExportArtifactWriteMode.valueOf(item.text("write_mode")), Base64.getDecoder().decode(item.text("content_base64")),
                    item.text("byte_count").toULong(), item.text("sha256"))
            }, plan.text("total_byte_count").toULong())
    }

    companion object {
        fun load(): EightDayFixture {
            val root = TypeScriptDailyShadowTestSupport.root()
            val fixture = Files.readAllBytes(root.resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-eight-day-native-capture-v1.json"))
            assertEquals(46371, fixture.size)
            assertEquals("f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2", sha256Hex(fixture))
            val raw = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixture)).jsonObject
            assertEquals("e41dfa4b300c65ab72103d0299a71861e68456e8", raw.text("source_checkpoint"))
            val row = raw.getValue("case").jsonObject
            assertEquals("eight-utc-days-default-seven-plus-one", row.text("id"))
            return EightDayFixture(row)
        }
    }
}

private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
