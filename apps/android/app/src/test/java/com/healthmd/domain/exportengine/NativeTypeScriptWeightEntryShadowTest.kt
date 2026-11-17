package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.data.export.*
import com.healthmd.direct.*
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.nio.file.Files
import java.time.ZoneId
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Native capture/entry bytes remain authoritative; candidate has no writer/provider/UUID port. */
class NativeTypeScriptWeightEntryShadowTest {
    private fun cases(): List<Case> {
        val p = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-weight-entry-native-capture-v1.json")
        val bytes = Files.readAllBytes(p)
        assertEquals(56131, bytes.size)
        assertEquals("b2c97d47349b2f9017b3e7a4ec2ee5ad0c6a78b653e4511885a174578bbc2160", sha256Hex(bytes))
        return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            .getValue("cases").jsonArray.map { Case(it.jsonObject) }.also { assertEquals(2, it.size) }
    }
    private fun plannerUploadCases(): Map<String, JsonObject> {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-weight-entry-native-planner-uploads-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(35643, bytes.size)
        assertEquals("9521624a51798cf71364bb894fa0dd22e1dcd9669c0617fe61fb370c6d5f692c", sha256Hex(bytes))
        val corpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        assertEquals("healthmd.migration_weight_entry_native_planner_uploads", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        val rows = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(2, rows.size)
        return rows.associateBy { it.text("case_id") }.also { assertEquals(setOf("steps-only", "steps-body-bmi"), it.keys) }
    }
    private class Case(val value: JsonObject) {
        val frozen = value.getValue("frozen_input").jsonObject
        val id = value.text("case_id")
        val source = TypeScriptDailyShadowTestSupport.cases().single { it.id == id }
        fun data() = Json.decodeFromString(HealthData.serializer(), frozen.text("capture_utf8"))
        fun settings() = Json.decodeFromString(ExportSettings.serializer(), frozen.text("child_settings_utf8")).copy(
            executionSleepCaptureContext = source.settings().executionSleepCaptureContext,
            executionSleepCaptureAuthorityIsFrozen = true)
        fun request() = FrozenDailyAggregateExportRequest.capture(data(), settings(), AndroidExportProfile.android_frozen_v4,
            ExportEngineMode.shadow, source.ids())
        fun entry(): NativeWeightEntryShadow? = frozen.getValue("native_exporter_entries").jsonArray.singleOrNull()?.jsonObject?.let {
            NativeWeightEntryShadow(it.text("relative_path"), it.text("content_utf8").encodeToByteArray())
        }
        fun plan() = Json.parseToJsonElement(value.text("attested_full_plan_utf8")).jsonObject
    }
    private fun registry() = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
    private fun planner(registry: CoreMetricRegistrySnapshot, host: TypeScriptDailyShadowHostClient) = NativeTypeScriptDailyShadowPlanner(
        TypeScriptDailyShadowRegistryProvider { registry }, TypeScriptDailyShadowHostFactory { host }, Dispatchers.Default)

    @Test fun actualBothCasesMatchOwnSemanticRenderInputsAndAllOrderedNativeArtifactBytes() = runBlocking {
        val registry = registry()
        val uploadCases = plannerUploadCases()
        for (sample in cases()) {
            val host = TypeScriptDailyShadowProcessHost()
            val actual = planner(registry, host).planWeightEntry(sample.request(), sample.entry())
            assertPlan(sample.plan(), actual)
            val captured = uploadCases.getValue(sample.id)
            assertEquals("b2c97d47349b2f9017b3e7a4ec2ee5ad0c6a78b653e4511885a174578bbc2160", captured.text("original_native_fixture_sha256"))
            assertEquals(sample.frozen.text("capture_utf8"), captured.text("source_capture_utf8"))
            assertEquals(sample.frozen.text("child_settings_utf8"), captured.text("source_child_settings_utf8"))
            val expected = captured.getValue("actual_uploads").jsonArray.map { it.jsonObject }
            assertEquals(expected.size, host.uploads.size)
            val ordinals = mutableMapOf<String, Int>()
            expected.zip(host.uploads).forEach { (old, new) ->
                assertEquals(old.text("kind"), new.first)
                val ordinal = ordinals.getOrDefault(new.first, 0); ordinals[new.first] = ordinal + 1
                assertEquals(ordinal, old.getValue("ordinal").jsonPrimitive.int)
                assertEquals(old.text("byte_count_decimal"), new.second.size.toString())
                assertEquals(old.text("sha256"), sha256Hex(new.second))
                assertArrayEquals(old.text("json_utf8").encodeToByteArray(), new.second)
            }
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls); assertFalse(host.isProcessAlive)
            assertEquals(0L, host.diagnosticBytes)
            val native = sample.frozen.getValue("native_direct_artifacts").jsonArray
            assertEquals(native.size, actual.items.size)
            native.zip(actual.items).forEach { (element, item) ->
                val original = element.jsonObject
                assertEquals(original.text("relative_path"), item.relativePath)
                assertEquals("OVERWRITE", original.text("write_mode"))
                assertEquals(original.text("sha256"), item.sha256)
                assertArrayEquals(Base64.getDecoder().decode(original.text("content_base64")), item.content)
                assertNotEquals(original.text("native_protocol_artifact_uuid"), item.artifactId)
            }
        }
    }

    @Test fun actualDirectHookUsesOneCaptureAndSameOwnedEntryBeforeUnchangedNativeStaging() = runBlocking {
        val registry = registry()
        for (sample in cases()) {
            val data = sample.data(); var captures = 0; var observations = 0; var failure: Throwable? = null
            var compared: ExportArtifactPlan? = null
            var observed: List<DirectLocalWriteShadowArtifact>? = null
            val repository = mockk<HealthRepository>()
            coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers { captures++; listOf(data) }
            val host = TypeScriptDailyShadowProcessHost()
            val candidate = planner(registry, host)
            val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> LocalDailyAggregatePlanningResult.Legacy },
                weightEntryShadow = DirectWeightEntryShadowConfiguration(DailyAggregateExportIdSource { sample.source.ids() },
                    DirectWeightEntryShadowObserver { request, entry, incumbent ->
                        try { observations++; observed = incumbent; compared = candidate.planWeightEntry(request, entry) }
                        catch (error: Throwable) { failure = error; throw error }
                    }))
            val temporary = Files.createTempDirectory("healthmd-weight-shadow-").toFile()
            try {
                val files = producer.produce(temporary, listOf(data.date), sample.settings(), requireNotNull(sample.settings().executionSleepCaptureContext))
                assertNull(failure); assertEquals(1, captures); assertEquals(1, observations)
                val plan = requireNotNull(compared); assertPlan(sample.plan(), plan)
                assertEquals(plan.items.size, files.size); assertEquals(files.size, requireNotNull(observed).size)
                assertEquals(files.size, files.map { it.artifactId }.distinct().size)
                files.zip(plan.items).forEach { (native, item) ->
                    assertEquals(4, UUID.fromString(native.artifactId).version())
                    assertNotEquals(native.artifactId, item.artifactId)
                    assertEquals(item.relativePath, native.relativePath); assertEquals(FileWriteMode.OVERWRITE, native.writeMode)
                    assertNull(native.scopedNotePolicy); assertArrayEquals(item.content, native.file.readBytes())
                    assertEquals(if (item.relativePath.endsWith(".json")) ArtifactFormat.JSON else ArtifactFormat.MARKDOWN, native.format)
                }
                requireNotNull(observed).zip(plan.items).forEach { (native, item) -> assertArrayEquals(native.bytes, item.content) }
            } finally { host.close(); check(temporary.deleteRecursively()) }
        }
    }

    @Test fun unsupportedRequestOrEntryRefusesBeforeRegistryAndHost() = runBlocking {
        val sample = cases().single { it.id == "steps-body-bmi" }; val entry = requireNotNull(sample.entry())
        var reads = 0; var creates = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { reads++; error("unused") },
            TypeScriptDailyShadowHostFactory { creates++; error("unused") })
        fun request(settings: ExportSettings = sample.settings(), mode: ExportEngineMode = ExportEngineMode.shadow) =
            FrozenDailyAggregateExportRequest.capture(sample.data(), settings, AndroidExportProfile.android_frozen_v4, mode, sample.source.ids())
        val requests = listOf(request(mode = ExportEngineMode.legacy), request(mode = ExportEngineMode.rust), request(settings = sample.settings().copy(exportFormats = setOf(ExportFormat.MARKDOWN))),
            request(settings = sample.settings().copy(includeGranularData = true)), request(settings = sample.settings().copy(
                executionSleepCaptureContext = sample.settings().executionSleepCaptureContext!!.copy(zoneId = ZoneId.of("America/Los_Angeles")))))
        for (value in requests) rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planWeightEntry(value, entry) }
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planWeightEntry(request(), null) }
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planWeightEntry(request(), NativeWeightEntryShadow("other.md", entry.content)) }
        rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planWeightEntry(request(), NativeWeightEntryShadow(entry.relativePath, "CRLF\r\n".encodeToByteArray())) }
        for (engine in listOf(ExportEngineMode.shadow, ExportEngineMode.rust)) {
            val pin = testPin(engine).copy(ianaTimeZone = "UTC")
            val value = request(settings = sample.settings().copy(executionEnginePin = pin), mode = engine)
            val encoded = ExportEnginePinCodec.encodeCanonical(pin)
            rejected(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { candidate.planWeightEntry(value, entry) }
            assertSame(pin, value.suppliedPin); assertEquals(encoded, ExportEnginePinCodec.encodeCanonical(requireNotNull(value.suppliedPin)))
        }
        assertEquals(0, reads); assertEquals(0, creates)
    }

    @Test fun orderedRolesModesCountsAndDigestRejectMalformedHostReadout() = runBlocking {
        val registry = registry(); val sample = cases().single { it.id == "steps-body-bmi" }
        for (fault in listOf("count", "json-role", "entry-path", "entry-mode", "digest")) {
            val backend = TypeScriptDailyShadowProcessHost()
            val client = object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val raw = backend.execute(controlJSON, chunkBase64)
                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                    val op = command.text("op")
                    val index = command["index"]?.jsonPrimitive?.int
                    val envelope = Json.parseToJsonElement(raw).jsonObject
                    val result = envelope.getValue("result") as? JsonObject ?: return raw
                    val changed = when {
                        op == "finishPlan" && fault == "count" -> result + ("artifactCount" to JsonPrimitive(1))
                        op == "artifactDescriptor" && index == 0 && fault == "json-role" -> result + ("relativePath" to JsonPrimitive(requireNotNull(sample.entry()).relativePath))
                        op == "artifactDescriptor" && index == 1 && fault == "entry-path" -> result + ("relativePath" to JsonPrimitive("wrong.md"))
                        op == "artifactDescriptor" && index == 1 && fault == "entry-mode" -> result + ("writeMode" to JsonPrimitive("append"))
                        op == "artifactDescriptor" && index == 1 && fault == "digest" -> result + ("sha256" to JsonPrimitive("0".repeat(64)))
                        else -> return raw
                    }
                    return JsonObject(envelope + ("result" to JsonObject(changed))).toString()
                }
                override fun cancel() = backend.cancel()
                override fun close() = backend.close()
            }
            rejected(if (fault in setOf("count", "digest")) TypeScriptDailyShadowFailureReason.INVALID_RESPONSE
                else TypeScriptDailyShadowFailureReason.INVALID_PLAN) {
                planner(registry, client).planWeightEntry(sample.request(), sample.entry())
            }
            assertEquals(1, backend.closeCalls); assertEquals(1, backend.cancelCalls); assertFalse(backend.isProcessAlive)
        }
    }

    @Test fun optionalObserverFaultsAndNondefaultTrackingNeverChooseNativeStageContent() = runBlocking {
        val sample = cases().single { it.id == "steps-body-bmi" }; val data = sample.data()
        for (control in listOf("fault", "active-cancellation", "unsupported-folder")) {
            var captures = 0; var observations = 0
            val repository = mockk<HealthRepository>()
            coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers { captures++; listOf(data) }
            val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> LocalDailyAggregatePlanningResult.Legacy },
                weightEntryShadow = DirectWeightEntryShadowConfiguration(DailyAggregateExportIdSource { sample.source.ids() },
                    DirectWeightEntryShadowObserver { _, entry, incumbent ->
                        observations++
                        entry?.content?.fill(0)
                        incumbent.forEach { it.bytes.fill(0) }
                        if (control == "active-cancellation") throw CancellationException("synthetic observer only")
                        error("synthetic observer fault")
                    }))
            val settings = sample.settings().let { if (control == "unsupported-folder") it.copy(
                individualTracking = it.individualTracking.copy(entriesFolder = "other-entries")) else it }
            val temporary = Files.createTempDirectory("healthmd-weight-fault-").toFile()
            try {
                val files = producer.produce(temporary, listOf(data.date), settings, requireNotNull(settings.executionSleepCaptureContext))
                assertEquals(1, captures); assertEquals(if (control == "unsupported-folder") 0 else 1, observations)
                assertEquals(2, files.size); assertEquals(FileWriteMode.OVERWRITE, files.first().writeMode)
                assertArrayEquals(Base64.getDecoder().decode(sample.frozen.getValue("native_direct_artifacts").jsonArray.first().jsonObject.text("content_base64")), files.first().file.readBytes())
                val nativeEntry = IndividualEntryExporter().exportEntries(data, settings.individualTracking, settings.formatCustomization).single()
                assertEquals(nativeEntry.first, files.last().relativePath)
                assertArrayEquals(nativeEntry.second.encodeToByteArray(), files.last().file.readBytes())
                assertTrue(files.all { UUID.fromString(it.artifactId).version() == 4 && it.scopedNotePolicy == null })
            } finally { check(temporary.deleteRecursively()) }
        }
    }

    @Test fun parentCancellationInterruptsCandidateAndNeverStagesNativeFiles() = runBlocking {
        val sample = cases().single { it.id == "steps-body-bmi" }; val data = sample.data()
        val entered = CompletableDeferred<Unit>(); var captures = 0
        val repository = mockk<HealthRepository>()
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers { captures++; listOf(data) }
        val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> LocalDailyAggregatePlanningResult.Legacy },
            weightEntryShadow = DirectWeightEntryShadowConfiguration(DailyAggregateExportIdSource { sample.source.ids() },
                DirectWeightEntryShadowObserver { _, _, _ -> entered.complete(Unit); awaitCancellation() }))
        val temporary = Files.createTempDirectory("healthmd-weight-cancel-").toFile()
        val job = launch(Dispatchers.Default) { producer.produce(temporary, listOf(data.date), sample.settings(), requireNotNull(sample.settings().executionSleepCaptureContext)) }
        try {
            withTimeout(5000) { entered.await() }; job.cancelAndJoin()
            assertTrue(job.isCancelled); assertEquals(1, captures)
            assertFalse(temporary.walkTopDown().any { it.isFile })
        } finally { job.cancelAndJoin(); check(temporary.deleteRecursively()) }
    }

    private suspend fun rejected(reason: TypeScriptDailyShadowFailureReason, action: suspend () -> Unit) {
        try { action(); fail("invalid weight entry candidate accepted") }
        catch (error: TypeScriptDailyShadowException) { assertEquals(reason, error.reason); assertEquals("typescript daily shadow failed", error.message) }
    }
    private fun assertPlan(expected: JsonObject, actual: ExportArtifactPlan) {
        assertEquals(expected.text("schema"), actual.schema); assertEquals(expected.text("request_id"), actual.requestId)
        assertEquals(expected.text("session_id"), actual.sessionId); assertEquals(expected.text("profile"), actual.profile.name)
        assertEquals(expected.getValue("artifact_plan_version").jsonPrimitive.int.toUInt(), actual.artifactPlanVersion)
        assertEquals(expected.getValue("total_byte_count").jsonPrimitive.content.toULong(), actual.totalByteCount)
        val items = expected.getValue("items").jsonArray; assertEquals(items.size, actual.items.size)
        items.zip(actual.items).forEach { (element, item) ->
            val e = element.jsonObject; assertEquals(e.text("artifact_id"), item.artifactId); assertEquals(e.text("relative_path"), item.relativePath)
            assertEquals(e.text("media_type"), item.mediaType); assertEquals(e.text("write_mode"), item.writeMode.name)
            assertEquals(e.getValue("byte_count").jsonPrimitive.content.toULong(), item.byteCount); assertEquals(e.text("sha256"), item.sha256)
            assertArrayEquals(Base64.getDecoder().decode(e.text("content_base64")), item.content)
        }
    }
    companion object { private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content }
}
