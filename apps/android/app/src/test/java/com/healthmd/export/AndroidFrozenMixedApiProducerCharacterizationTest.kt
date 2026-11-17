package com.healthmd.export

import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.JsonExporter
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import java.nio.file.Files
import java.nio.file.StandardOpenOption
import java.time.Instant
import java.util.Base64
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Actual Kotlin batching characterization only; never calls the mixed TS renderer or a phone. */
class AndroidFrozenMixedApiProducerCharacterizationTest {
    @Test fun actualAdjacentSuccessThenNoDataFreezesNativeBatchThresholdsAndRenderInputs() {
        assumeTrue("Explicit synthetic mixed API producer only", System.getenv("HEALTHMD_CHARACTERIZE_MIXED_API") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val directory = root.resolve(".pi/rn-migration/M2/mixed-api-producer")
        val capture = System.getenv("HEALTHMD_CAPTURE_MIXED_API_FIXTURE") == "1"
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val successSources = ApiShadowFixture.cases().filter { it.variant.getValue("max_encoded_bytes").jsonPrimitive.content.toULong() == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES }
        assertEquals(2, successSources.size)
        val cases = mutableListOf<JsonObject>()
        for (source in successSources) {
            var captures = 0
            val data = run { captures++; source.captured.data() }
            val first = data.date; val failedDate = first.plusDays(1)
            val exportedAt = Instant.parse(source.case.getValue("exported_at").jsonPrimitive.content)
            val settings = source.captured.settings()
            val customization = settings.formatCustomization.forFrozenApiV4()
            assertEquals("UTC", settings.executionSleepCaptureContext!!.zoneId.id)
            assertFalse(settings.includeGranularData); assertFalse(settings.exportDetailSelection().any)
            for ((detailId, detail) in listOf("none" to null, "ascii" to "synthetic_mixed_failure")) {
                val ids = APIExportIds("migration-mixed-${source.captured.id}-$detailId-request", "migration-mixed-${source.captured.id}-$detailId-session")
                val failure = FailedDateDetail(failedDate, ExportFailureReason.NO_HEALTH_DATA, detail)
                fun request(days: Int, bytes: ULong) = FrozenAPIExportRequest.capture(
                    requestedDates = listOf(first, failedDate), records = listOf(data), failedDateDetails = listOf(failure),
                    settings = settings, mode = ExportEngineMode.shadow, ids = ids, calendarTimeZone = "UTC",
                    exportedAt = exportedAt, maxDaysPerBatch = days, maxEncodedBytes = bytes,
                )
                val baseline = request(2, FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES)
                val combined = native.plan(baseline)
                assertEquals(1, combined.items.size)
                val threshold = combined.items.single().byteCount
                assertTrue(threshold > 1uL && threshold < 8_388_608uL)
                val semanticConfiguration = HealthMdSemanticInputAdapter.sessionConfiguration(
                    sessionId = ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    selection = baseline.settings.metricSelection, registry = registry, calendarTimeZone = "UTC",
                    retainPlatformExtensions = false, captureContext = baseline.captureContext,
                )
                val semanticBatches = HealthMdSemanticInputAdapter.boundedBatches(
                    sessionId = ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    healthData = baseline.records, registry = registry, converter = customization.unitConverter,
                    calendarTimeZone = "UTC", timeFormat = customization.timeFormat,
                    includeLegacyAndroidAliases = customization.includeLegacyAndroidAliases,
                    includeAndroidNativeFields = customization.includeAndroidNativeFields, captureContext = baseline.captureContext,
                ).map { it.bytes }
                val semantic = TypeScriptDailyShadowProcessHost(root).use { host ->
                    call(host, "open", "operation" to JsonPrimitive("android_frozen_v4_api_v1_shadow"))
                    upload(host, "semantic_configuration", 0, semanticConfiguration)
                    semanticBatches.forEachIndexed { index, bytes -> upload(host, "semantic_batch", index, bytes) }
                    val descriptor = call(host, "semanticDescriptor").jsonObject
                    val size = descriptor.getValue("byteCountDecimal").jsonPrimitive.content.toInt()
                    assertTrue(size in 1..33_554_432)
                    val bytes = ByteArray(size)
                    var offset = 0
                    while (offset < size) {
                        val count = minOf(65536, size - offset)
                        val read = call(host, "readSemanticResult", "offsetDecimal" to JsonPrimitive(offset.toString()), "maximumBytes" to JsonPrimitive(count)).jsonObject
                        assertEquals(offset.toString(), read.getValue("offsetDecimal").jsonPrimitive.content)
                        val encoded = read.getValue("chunkBase64").jsonPrimitive.content
                        val chunk = Base64.getDecoder().decode(encoded)
                        assertEquals(encoded, Base64.getEncoder().encodeToString(chunk)); assertEquals(count, chunk.size)
                        chunk.copyInto(bytes, offset); offset += count
                    }
                    assertEquals(descriptor.getValue("sha256").jsonPrimitive.content, sha256Hex(bytes)); bytes
                }
                val own = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(semantic)).jsonObject
                assertEquals("completed", own.getValue("state").jsonPrimitive.content)
                assertEquals(semanticBatches.size.toString(), own.getValue("next_batch_index").jsonPrimitive.content)
                val ownDays = own.getValue("days").jsonArray
                assertEquals(1, ownDays.size); assertEquals(first.toString(), ownDays.single().jsonObject.getValue("owner_date").jsonPrimitive.content)
                assertTrue(own.getValue("rollups").jsonArray.isEmpty()); assertTrue(own.getValue("retained_extensions").jsonArray.isEmpty())
                val controls = listOf(
                    Triple("default", 2, FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES),
                    Triple("max-days-1", 1, FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES),
                    Triple("target-1", 2, 1uL), Triple("exact-combined-threshold", 2, threshold),
                    Triple("combined-threshold-minus-1", 2, threshold - 1uL),
                )
                for ((control, maxDays, target) in controls) {
                    val frozen = request(maxDays, target)
                    assertSame(data, frozen.records.single()); assertEquals(1, frozen.failedDateDetails.size)
                    val plan = native.plan(frozen)
                    val expectedCount = if (control == "default" || control == "exact-combined-threshold") 1 else 2
                    assertEquals(expectedCount, plan.items.size)
                    if (control == "exact-combined-threshold") assertEquals(combined, plan)
                    plan.items.forEachIndexed { index, item ->
                        assertEquals(apiArtifactPath(ids.requestId, index), item.relativePath)
                        assertEquals("application/json", item.mediaType); assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
                        assertEquals(item.byteCount.toInt(), item.content.size); assertEquals(item.sha256, sha256Hex(item.content))
                        assertEquals(item.artifactId, artifactIdHex(ids.requestId, ids.sessionId, frozen.profile,
                            item.relativePath, item.mediaType, item.writeMode, item.sha256))
                    }
                    if (expectedCount == 2) {
                        // Independent unchanged successful producer body, not a fabricated expected record.
                        val sourceBody = source.variant.getValue("native_api_plan").jsonObject.getValue("items").jsonArray.single().jsonObject
                            .getValue("content_base64").jsonPrimitive.content
                        assertTrue("split success equals independently frozen native success", Base64.getDecoder().decode(sourceBody).contentEquals(plan.items.first().content))
                        val firstBody = Json.parseToJsonElement(plan.items[0].content.decodeToString()).jsonObject
                        val lastBody = Json.parseToJsonElement(plan.items[1].content.decodeToString()).jsonObject
                        assertEquals("1", firstBody.getValue("record_count").jsonPrimitive.content)
                        assertEquals("0", lastBody.getValue("record_count").jsonPrimitive.content)
                        assertTrue(firstBody.getValue("failed_date_details").jsonArray.isEmpty())
                        assertEquals(1, lastBody.getValue("failed_date_details").jsonArray.size)
                    }
                    val timestamp = APIExportEnvelopeBuilder.failureTimestamp(failedDate, "UTC")
                    assertEquals(failedDate.toString() + "T00:00:00Z", timestamp)
                    val render = HealthMdRenderInputAdapter.encode(
                        semanticResult = semantic, registry = registry, calendarTimeZone = "UTC",
                        options = HealthMdRenderInputAdapter.Options(
                            renderProfileRevision = 2u, requestId = ids.requestId, formats = listOf("json"), unitSystem = "metric",
                            includeMetadata = frozen.settings.includeMetadata, groupByCategory = frozen.settings.groupByCategory,
                            includePlatformExtensions = false, includeGranularData = false, detail = frozen.settings.exportDetailSelection(),
                            rawCaptureStatus = "not_requested", writeMode = "overwrite", nativeApiUnits = true,
                            api = HealthMdRenderInputAdapter.ApiOptions(
                                envelopeVersion = 1, exportedAt = frozen.exportedAt.toString(), source = "android",
                                dateRangeStart = first.toString(), dateRangeEnd = failedDate.toString(),
                                failedDateDetails = listOf(HealthMdRenderInputAdapter.ApiFailureOptions(failedDate.toString(), timestamp,
                                    APIExportEnvelopeBuilder.failureReasonWireValue(failure.reason), detail)),
                                maxDaysPerBatch = maxDays, maxEncodedBytes = target,
                            ),
                        ),
                        presentationByOwnerDate = mapOf(first.toString() to data), presentationCustomization = customization,
                        captureContext = frozen.captureContext,
                    )
                    val steps = listOf(step("semantic_open", semanticConfiguration)) + semanticBatches.map { step("semantic_batch", it) } +
                        step("render_open", render.configuration) + render.batches.map { step("render_batch", it) } +
                        buildJsonObject { put("op", "render_finish") }
                    cases += buildJsonObject {
                        put("schema", "healthmd.migration_android_frozen_mixed_api_case"); put("schema_version", 1)
                        put("case_id", "${source.captured.id}-$detailId-$control"); put("source_capture_id", source.captured.id)
                        put("capture_count", captures); put("successful_capture_count", 1); put("failed_outcome_count", 1)
                        put("native_api_units", true); put("calendar_time_zone", "UTC"); put("exported_at", frozen.exportedAt.toString())
                        put("max_days_per_batch", maxDays); put("max_encoded_bytes", target.toString()); put("combined_byte_threshold", threshold.toString())
                        put("source_success_native_api", buildJsonObject {
                            put("semantic_configuration_utf8", source.text("semantic_configuration_utf8"))
                            put("semantic_batches_utf8", JsonArray(source.texts("semantic_batches_utf8").map(::JsonPrimitive)))
                            put("semantic_result_utf8", source.text("semantic_result_utf8"))
                            put("render_configuration_utf8", source.text("render_configuration_utf8"))
                            put("render_batches_utf8", JsonArray(source.texts("render_batches_utf8").map(::JsonPrimitive)))
                            put("native_api_plan", source.variant.getValue("native_api_plan"))
                        })
                        put("semantic_configuration_utf8", semanticConfiguration.decodeToString())
                        put("semantic_batches_utf8", JsonArray(semanticBatches.map { JsonPrimitive(it.decodeToString()) }))
                        put("semantic_result_source", "own existing TS semantic session; native length/SHA verified")
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic))
                        put("render_configuration_utf8", render.configuration.decodeToString())
                        put("render_batches_utf8", JsonArray(render.batches.map { JsonPrimitive(it.decodeToString()) }))
                        put("oracle_request", buildJsonObject { put("steps", JsonArray(steps)) })
                        put("native_api_plan", nativePlan(plan))
                        put("comparison_status", "native producer captured; Rust source oracle comparison pending")
                    }
                }
            }
            assertEquals(1, captures)
        }
        assertEquals(20, cases.size)
        val corpus = buildJsonObject {
            put("schema", "healthmd.migration_android_frozen_mixed_api_capture"); put("schema_version", 1)
            put("source", "actual immutable SDK capture/Kotlin semantic+render adapters/own TS semantics/native API builder; Rust mixed renderer not invoked")
            put("source_capture_sha256", "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
            put("source_success_api_sha256", "421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e")
            put("production_sources", buildJsonObject {
                for (path in listOf("apps/android/app/src/main/java/com/healthmd/data/export/APIExportEnvelopeBuilder.kt",
                    "apps/android/app/src/main/java/com/healthmd/domain/exportengine/APIExportEnginePlanner.kt",
                    "apps/android/app/src/main/java/com/healthmd/domain/semantic/HealthMdSemanticInputAdapter.kt",
                    "apps/android/app/src/main/java/com/healthmd/domain/render/HealthMdRenderInputAdapter.kt")) put(path, sha256Hex(Files.readAllBytes(root.resolve(path))))
            })
            put("cases", JsonArray(cases))
        }.toString().encodeToByteArray()
        if (capture) {
            Files.createDirectories(directory)
            val output = directory.resolve("native-mixed-api-producer-v1.json")
            if (Files.exists(output)) assertTrue("never replace captured producer bytes", corpus.contentEquals(Files.readAllBytes(output)))
            else Files.write(output, corpus, StandardOpenOption.CREATE_NEW)
        }
        val fixtureBytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-api-native-capture-v1.json"))
        assertEquals("independent mixed producer/oracle corpus length", 657297, fixtureBytes.size)
        assertEquals("independent mixed producer/oracle corpus SHA", "683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b", sha256Hex(fixtureBytes))
        val qualified = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject
        assertTrue("independent oracle qualification retained", "oracle_qualification" in qualified)
        val nativeFields = qualified.toMutableMap().apply { remove("oracle_qualification") }
        nativeFields["cases"] = JsonArray(qualified.getValue("cases").jsonArray.map { value ->
            val item = value.jsonObject
            assertTrue("independently observed full Rust plan retained", "rust_native_units_full_plan" in item)
            JsonObject(item.toMutableMap().apply { remove("rust_native_units_full_plan") })
        })
        // Object equality checks every field, with exact byte strings and ordered arrays; never
        // omit source pins, controls, DTOs, semantic output, metadata or native artifact bodies.
        // A mismatch reports only a fixed message, not synthetic record/body fields.
        assertTrue("all generated native producer JSON matches the independent frozen corpus",
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(corpus)) == JsonObject(nativeFields))
    }

    private fun step(op: String, bytes: ByteArray) = buildJsonObject { put("op", op); put("json", TypeScriptDailyShadowTestSupport.strictUtf8(bytes)) }
    private fun call(host: TypeScriptDailyShadowProcessHost, op: String, vararg fields: Pair<String, JsonElement>, chunk: String = ""): JsonElement {
        val control = JsonObject(linkedMapOf("version" to JsonPrimitive(1), "op" to JsonPrimitive(op), *fields)).toString()
        val response = Json.parseToJsonElement(host.execute(control, chunk)).jsonObject
        assertTrue("existing semantic host rejected actual producer input", response.getValue("ok").jsonPrimitive.boolean)
        return response.getValue("result")
    }
    private fun upload(host: TypeScriptDailyShadowProcessHost, kind: String, ordinal: Int, bytes: ByteArray) {
        val begun = call(host, "beginInput", "kind" to JsonPrimitive(kind), "ordinalDecimal" to JsonPrimitive(ordinal.toString()),
            "byteCountDecimal" to JsonPrimitive(bytes.size.toString()), "sha256" to JsonPrimitive(sha256Hex(bytes))).jsonObject
        val upload = begun.getValue("upload").jsonPrimitive.content
        var offset = 0
        while (offset < bytes.size) {
            val count = minOf(65536, bytes.size - offset)
            val appended = call(host, "appendInput", "upload" to JsonPrimitive(upload), "offsetDecimal" to JsonPrimitive(offset.toString()),
                chunk = Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, offset + count))).jsonObject
            offset += count; assertEquals(offset.toString(), appended.getValue("acceptedOffsetDecimal").jsonPrimitive.content)
        }
        call(host, "commitInput", "upload" to JsonPrimitive(upload))
    }
    private fun nativePlan(plan: ExportArtifactPlan) = buildJsonObject {
        put("schema", plan.schema); put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId); put("session_id", plan.sessionId); put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toString())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId); put("relative_path", item.relativePath); put("media_type", item.mediaType)
            put("write_mode", item.writeMode.name); put("byte_count", item.byteCount.toString()); put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }
}
