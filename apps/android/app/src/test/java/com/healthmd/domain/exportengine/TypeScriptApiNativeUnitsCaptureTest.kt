package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.JsonExporter
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * New candidate input policy only; the original failed producer characterization stays retained.
 * Explicit characterization: HEALTHMD_CHARACTERIZE_MIGRATION_API=1 runs the real comparison.
 * Ordinary broad JVM suites skip this source-built Rust/Node prerequisite; the coordinator's
 * focused gate must assert one actual test, zero skips. Capture output is separately opt-in via
 * HEALTHMD_CAPTURE_MIGRATION_API_FIXTURE=1. No TS API renderer, SDK or endpoint is invoked.
 */
class TypeScriptApiNativeUnitsCaptureTest {
    @Test
    fun candidateNativeApiUnitsMatchWithoutChangingOriginalRustInputFamily() {
        assumeTrue("Explicit synthetic API characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_MIGRATION_API") == "1")
        val writeCapture = System.getenv("HEALTHMD_CAPTURE_MIGRATION_API_FIXTURE") == "1"
        val root = TypeScriptDailyShadowTestSupport.root()
        val output = root.resolve(".pi/rn-migration/M2/native-api-units/capture")
        if (writeCapture) Files.createDirectories(output)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val oraclePath = Path.of(System.getProperty("healthmd.migration.dailyOracle")
            ?: root.resolve(".pi/rn-migration/M2/api-native-capture/oracle/migration_daily_shadow_oracle").toString())
        val source = root.resolve("packages/healthmd-core-rust/crates/healthmd-core/examples/migration_daily_shadow_oracle.rs")
        assertEquals("67c249c3dea41c73ec685b942e716bd4a16a40c760fdf0b5ab2feec59dbd5812", sha256Hex(Files.readAllBytes(source)))
        verifyOracleProvenance(root, oraclePath)
        for (case in TypeScriptDailyShadowTestSupport.cases(root)) {
            var captures = 0
            val data = run { captures++; case.data() }
            val ids = case.ids()
            val settings = case.settings().copy(formatCustomization = case.settings().formatCustomization.forFrozenApiV4())
            assertEquals(UnitPreference.METRIC, settings.formatCustomization.unitPreference)
            assertEquals("", settings.apiEndpointUrl)
            val clock = Instant.parse("2026-03-16T00:00:00Z")
            fun frozenApi(target: ULong) = FrozenAPIExportRequest.capture(
                requestedDates = listOf(data.date), records = listOf(data), failedDateDetails = emptyList(),
                settings = settings, mode = ExportEngineMode.shadow,
                ids = APIExportIds(ids.requestId, ids.sessionId), calendarTimeZone = "UTC", exportedAt = clock,
                maxDaysPerBatch = 1, maxEncodedBytes = target,
            )
            val request = frozenApi(FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES)
            assertSame(data, request.records.single())
            assertEquals("UTC", request.captureContext!!.zoneId.id)
            val customization = request.settings.formatCustomization.forFrozenApiV4()
            val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
                sessionId = request.ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                selection = request.settings.metricSelection, registry = registry,
                calendarTimeZone = request.calendarTimeZone, retainPlatformExtensions = false,
                captureContext = request.captureContext,
            )
            val batches = HealthMdSemanticInputAdapter.boundedBatches(
                sessionId = request.ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                healthData = request.records, registry = registry, converter = customization.unitConverter,
                calendarTimeZone = request.calendarTimeZone, timeFormat = customization.timeFormat,
                includeLegacyAndroidAliases = false, captureContext = request.captureContext,
            ).map { it.bytes }
            assertArrayEquals("API producer must preserve this capture's semantic input", case.text("semantic_configuration_utf8").encodeToByteArray(), configuration)
            assertEquals(case.texts("semantic_batches_utf8").size, batches.size)
            case.texts("semantic_batches_utf8").zip(batches).forEach { (expected, actual) ->
                assertArrayEquals("API producer must reuse the same SDK capture", expected.encodeToByteArray(), actual)
            }
            // This is the session's own completed TS result, not a fabricated API semantic fixture.
            val semantic = TypeScriptDailyShadowProcessHost(root).use { host ->
                open(host)
                upload(host, "semantic_configuration", configuration, 0)
                batches.forEachIndexed { index, bytes -> upload(host, "semantic_batch", bytes, index) }
                val descriptor = call(host, "semanticDescriptor").jsonObject
                readSemantic(host, descriptor)
            }
            assertArrayEquals(case.text("semantic_result_utf8").encodeToByteArray(), semantic)
            val nativeBuilder = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
            val defaultNative = nativeBuilder.plan(request)
            assertEquals(1, defaultNative.items.size)
            val targetOne = frozenApi(1uL)
            assertEquals(defaultNative, nativeBuilder.plan(targetOne))
            assertTrue(defaultNative.items.single().byteCount > 1uL)
            val captured = mutableListOf<JsonObject>()
            for (frozen in listOf(request, targetOne)) {
                val defaults = HealthMdRenderInputAdapter.Options(
                    renderProfileRevision = 2u, requestId = frozen.ids.requestId, formats = listOf("json"),
                    unitSystem = "metric", includeMetadata = frozen.settings.includeMetadata,
                    groupByCategory = frozen.settings.groupByCategory, includePlatformExtensions = false,
                    includeGranularData = false, detail = frozen.settings.exportDetailSelection(),
                    rawCaptureStatus = "not_requested", writeMode = "overwrite",
                    api = HealthMdRenderInputAdapter.ApiOptions(
                        envelopeVersion = frozen.envelopeVersion, exportedAt = frozen.exportedAt.toString(),
                        source = "android", dateRangeStart = frozen.dateRangeStart.toString(),
                        dateRangeEnd = frozen.dateRangeEnd.toString(), maxDaysPerBatch = frozen.maxDaysPerBatch,
                        maxEncodedBytes = frozen.maxEncodedBytes,
                    ),
                )
                fun encode(options: HealthMdRenderInputAdapter.Options) = HealthMdRenderInputAdapter.encode(
                    semanticResult = semantic, registry = registry, calendarTimeZone = frozen.calendarTimeZone,
                    options = options, presentationByOwnerDate = frozen.records.associateBy { it.date.toString() },
                    presentationCustomization = customization, captureContext = frozen.captureContext,
                )
                val original = encode(defaults)
                val explicitFalse = encode(defaults.copy(nativeApiUnits = false))
                assertInputEquals(original, explicitFalse)
                val render = encode(defaults.copy(nativeApiUnits = true))
                assertArrayEquals("Private option must not alter serialized configuration", original.configuration, render.configuration)
                assertOnlyNativeBmiUnitDifference(case.id, original.batches, render.batches)
                // Fixed guard errors, never a fallback into another producer or profile.
                for (invalid in listOf(defaults.copy(nativeApiUnits = true, api = null),
                        defaults.copy(nativeApiUnits = true, api = defaults.api!!.copy(envelopeVersion = 2)),
                        defaults.copy(nativeApiUnits = true, api = defaults.api!!.copy(source = "other")))) {
                    try { encode(invalid); throw AssertionError("Invalid native API unit scope was admitted") }
                    catch (error: HealthMdRenderInputAdapter.AdapterException) {
                        assertEquals("native API unit projection is unsupported", error.message)
                    }
                }
                try {
                    HealthMdRenderInputAdapter.encode(semantic, registry, frozen.calendarTimeZone,
                        defaults.copy(nativeApiUnits = true), presentationCustomization = customization,
                        captureContext = frozen.captureContext)
                    throw AssertionError("Missing native presentation was admitted")
                } catch (error: HealthMdRenderInputAdapter.AdapterException) {
                    assertEquals("native API unit projection is unsupported", error.message)
                }
                try {
                    HealthMdRenderInputAdapter.encode(semantic, registry.copy(profileId = "android_analytical_v5"),
                        frozen.calendarTimeZone, defaults.copy(nativeApiUnits = true),
                        presentationByOwnerDate = frozen.records.associateBy { it.date.toString() },
                        presentationCustomization = customization, captureContext = frozen.captureContext)
                    throw AssertionError("Non-frozen API profile was admitted")
                } catch (error: HealthMdRenderInputAdapter.AdapterException) {
                    assertEquals("native API unit projection is unsupported", error.message)
                }
                try {
                    HealthMdRenderInputAdapter.encode(semantic, registry, frozen.calendarTimeZone,
                        defaults.copy(nativeApiUnits = true), presentationByOwnerDate = mapOf("1970-01-01" to data),
                        presentationCustomization = customization, captureContext = frozen.captureContext)
                    throw AssertionError("Unbound native owner-date presentation was admitted")
                } catch (error: HealthMdRenderInputAdapter.AdapterException) {
                    assertEquals("native API unit projection is unsupported", error.message)
                }
                if (case.id == "steps-body-bmi") {
                    try {
                        val missingBmi = data.copy(body = data.body.copy(bmi = null))
                        HealthMdRenderInputAdapter.encode(semantic, registry, frozen.calendarTimeZone,
                            defaults.copy(nativeApiUnits = true), presentationByOwnerDate = mapOf(data.date.toString() to missingBmi),
                            presentationCustomization = customization, captureContext = frozen.captureContext)
                        throw AssertionError("Absent native presentation value authorized an invented API unit")
                    } catch (error: HealthMdRenderInputAdapter.AdapterException) {
                        assertEquals("native API unit projection is unsupported", error.message)
                    }
                }
                val originalSteps = listOf(step("semantic_open", configuration)) + batches.map { step("semantic_batch", it) } +
                    step("render_open", original.configuration) + original.batches.map { step("render_batch", it) } +
                    buildJsonObject { put("op", "render_finish") }
                val originalResponse = oracle(oraclePath, buildJsonObject { put("steps", JsonArray(originalSteps)) })
                val originalResults = originalResponse.getValue("results").jsonArray.map { it.jsonObject }
                assertTrue(originalResults.all { it.getValue("ok").jsonPrimitive.boolean })
                val originalPlanBytes = resultBytes(originalResults.last())
                val originalPlan = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(originalPlanBytes)).jsonObject
                assertOriginalRustFamily(case.id, originalPlan, nativeBuilder.plan(frozen))
                val steps = listOf(step("semantic_open", configuration)) + batches.map { step("semantic_batch", it) } +
                    step("render_open", render.configuration) + render.batches.map { step("render_batch", it) } +
                    buildJsonObject { put("op", "render_finish") }
                val oracleRequest = buildJsonObject { put("steps", JsonArray(steps)) }
                val results = oracle(oraclePath, oracleRequest).getValue("results").jsonArray.map { it.jsonObject }
                assertEquals(steps.size, results.size)
                assertTrue("Public Rust oracle rejected actual synthetic API producer", results.all { it.getValue("ok").jsonPrimitive.boolean })
                assertArrayEquals("Semantic source must remain the same independently owned result", semantic,
                    resultBytes(results[batches.size]))
                val fullPlanBytes = resultBytes(results.last())
                val fullPlan = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fullPlanBytes)).jsonObject
                val allItems = fullPlan.getValue("items").jsonArray.map { it.jsonObject }
                assertEquals(2, allItems.size) // Local JSON helper, followed by API; consumer filters helper out.
                assertEquals("overwrite", allItems.first().text("write_mode"))
                val api = allItems.filter { it.text("write_mode") == "api_post" }
                assertEquals(1, api.size)
                val native = nativeBuilder.plan(frozen)
                // New input-family evidence is distinct from the retained original mismatch.
                val diagnostic = buildJsonObject {
                    put("input_policy", "candidate.native_api_units.v1")
                    put("native_api_units", true)
                    put("original_default_false_rust_plan_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(originalPlanBytes))
                    put("original_default_false_render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(original.configuration))
                    put("original_default_false_render_batches_utf8", JsonArray(original.batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("max_encoded_bytes", frozen.maxEncodedBytes.toString())
                    put("semantic_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(configuration))
                    put("semantic_batches_utf8", JsonArray(batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("semantic_result_source", "own completed existing Node TS session, hash-verified native readout")
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic))
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configuration))
                    put("render_batches_utf8", JsonArray(render.batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("oracle_request", oracleRequest)
                    put("full_rust_artifact_plan_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(fullPlanBytes))
                    put("native_api_plan", nativePlan(native))
                    put("comparison_status", "pending_assertions")
                }
                if (writeCapture) Files.write(output.resolve("${case.id}-target-${frozen.maxEncodedBytes}-diagnostic.json"),
                    diagnostic.toString().encodeToByteArray())
                compareApiOnly(fullPlan, api.single(), native)
                captured += JsonObject(diagnostic + mapOf(
                    "comparison_status" to JsonPrimitive("passed"),
                    "api_native_rust_all_bytes_and_metadata_match" to JsonPrimitive(true),
                ))
            }
            assertEquals(1, captures)
            val receipt = buildJsonObject {
                put("schema", "healthmd.migration_api_native_units_candidate_capture")
                put("schema_version", 1)
                put("case_id", case.id)
                put("capture_count", captures)
                put("calendar_time_zone", "UTC")
                put("exported_at", clock.toString())
                put("variants", JsonArray(captured))
            }.toString().encodeToByteArray()
            if (writeCapture) Files.write(output.resolve("${case.id}-api-producer.json"), receipt)
        }
    }

    @Test
    fun captureHistoricalBerlinSleepDetailForApiAgainstNativeAndRust() = runTest {
        assumeTrue("Explicit synthetic Berlin detail API capture",
            System.getenv("HEALTHMD_CHARACTERIZE_BERLIN_DETAIL_API") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val seedPath = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-policy-native-capture-v1.json")
        val seed = Files.readAllBytes(seedPath)
        assertEquals("d8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507", sha256Hex(seed))
        val captured = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(seed)).jsonObject
            .getValue("cases").jsonArray.map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
            .single { it.id == "sleep-detailed-all-formats" }
        val data = captured.data()
        val authority = Json.parseToJsonElement(captured.text("semantic_configuration_utf8")).jsonObject
        val zone = authority.text("calendar_time_zone")
        assertEquals("Europe/Berlin", zone)
        val context = AndroidCaptureContext(ZoneId.of(zone), SleepDayAttribution.NIGHT_BEGINS,
            AndroidExportProfile.android_frozen_v4.publicProfileId)
        val utcExportedAt = Instant.parse("2026-10-25T08:00:00Z")
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val oraclePath = root.resolve(".pi/rn-migration/M2/api-native-capture/oracle/migration_daily_shadow_oracle")
        verifyOracleProvenance(root, oraclePath)
        val output = root.resolve(".pi/rn-migration/M2/api-berlin-detail/capture")
        Files.createDirectories(output)
        val nativeBuilder = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val failures = mutableListOf<Throwable>()

        for (detailed in listOf(false, true)) {
            val id = if (detailed) "berlin-sleep-detail" else "berlin-sleep-summary"
            val source = captured.settings()
            val settings = source.copy(
                formatCustomization = source.formatCustomization.forFrozenApiV4(),
                detailOverrides = if (detailed) source.detailOverrides else emptyMap(),
                executionSleepCaptureContext = context,
                executionSleepCaptureAuthorityIsFrozen = true,
            )
            assertEquals(detailed, settings.exportDetailSelection().sleepSessionList)
            assertEquals("", settings.apiEndpointUrl)
            val request = FrozenAPIExportRequest.capture(requestedDates = listOf(data.date),
                records = listOf(data), failedDateDetails = emptyList(), settings = settings,
                mode = ExportEngineMode.shadow, ids = APIExportIds("migration-$id-request", "migration-$id-session"),
                calendarTimeZone = context.zoneId.id, exportedAt = utcExportedAt, maxDaysPerBatch = 1)
            assertSame(data, request.records.single())
            val customization = request.settings.formatCustomization.forFrozenApiV4()
            val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
                sessionId = request.ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                selection = request.settings.metricSelection, registry = registry,
                calendarTimeZone = zone, retainPlatformExtensions = false, captureContext = context,
            )
            val batches = HealthMdSemanticInputAdapter.boundedBatches(
                sessionId = request.ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                healthData = request.records, registry = registry, converter = customization.unitConverter,
                calendarTimeZone = zone, timeFormat = customization.timeFormat, includeLegacyAndroidAliases = false,
                captureContext = context,
            ).map { it.bytes }
            val semanticSteps = listOf(step("semantic_open", configuration)) + batches.map { step("semantic_batch", it) }
            val semanticResults = oracle(oraclePath, buildJsonObject { put("steps", JsonArray(semanticSteps)) })
                .getValue("results").jsonArray.map { it.jsonObject }
            val semantic = resultBytes(semanticResults.last())
            val render = HealthMdRenderInputAdapter.encode(
                semanticResult = semantic, registry = registry, calendarTimeZone = zone,
                options = HealthMdRenderInputAdapter.Options(
                    requestId = request.ids.requestId, renderProfileRevision = 2u, formats = listOf("json"),
                    includeMetadata = settings.includeMetadata, groupByCategory = settings.groupByCategory,
                    includeGranularData = settings.includeGranularData, detail = settings.exportDetailSelection(),
                    nativeApiUnits = true,
                    nativeApiTimestamps = true,
                    api = HealthMdRenderInputAdapter.ApiOptions(
                        envelopeVersion = request.envelopeVersion, exportedAt = request.exportedAt.toString(),
                        source = "android", dateRangeStart = request.dateRangeStart.toString(),
                        dateRangeEnd = request.dateRangeEnd.toString(), maxDaysPerBatch = request.maxDaysPerBatch,
                        maxEncodedBytes = request.maxEncodedBytes,
                    ),
                ),
                presentationByOwnerDate = mapOf(data.date.toString() to data),
                presentationCustomization = customization, captureContext = context,
            )
            val steps = semanticSteps + step("render_open", render.configuration) +
                render.batches.map { step("render_batch", it) } + buildJsonObject { put("op", "render_finish") }
            val oracleRequest = buildJsonObject { put("steps", JsonArray(steps)) }
            val rust = oracle(oraclePath, oracleRequest)
            val native = nativeBuilder.plan(request)
            val result = buildJsonObject {
                put("id", id)
                put("capture_count", 1)
                put("capture_utf8", captured.text("capture_utf8"))
                put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
                put("semantic_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(configuration))
                put("semantic_batches_utf8", JsonArray(batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic))
                put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configuration))
                put("render_batches_utf8", JsonArray(render.batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                put("oracle_request", oracleRequest)
                put("rust_response", rust)
                put("native_api_plan", nativePlan(native))
            }
            Files.write(output.resolve("$id.json"), result.toString().encodeToByteArray(), StandardOpenOption.CREATE_NEW)
            val results = rust.getValue("results").jsonArray.map { it.jsonObject }
            assertTrue("Actual public Rust API oracle rejected the captured native input",
                results.all { it.getValue("ok").jsonPrimitive.boolean })
            assertArrayEquals(semantic, resultBytes(results[batches.size]))
            val full = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(resultBytes(results.last()))).jsonObject
            val api = full.getValue("items").jsonArray.map { it.jsonObject }.single { it.text("write_mode") == "api_post" }
            try {
                compareApiOnly(full, api, native)
            } catch (failure: AssertionError) {
                failures.add(AssertionError("Frozen API parity failed for $id", failure))
            }
        }
        org.junit.runners.model.MultipleFailureException.assertEmpty(failures)
    }

    private fun assertInputEquals(expected: HealthMdRenderInputAdapter.EncodedInput, actual: HealthMdRenderInputAdapter.EncodedInput) {
        assertArrayEquals("Omitted option must remain byte-identical to explicit false", expected.configuration, actual.configuration)
        assertEquals(expected.batches.size, actual.batches.size)
        expected.batches.zip(actual.batches).forEach { (a, b) -> assertArrayEquals(a, b) }
    }

    private fun assertOnlyNativeBmiUnitDifference(caseId: String, original: List<ByteArray>, candidate: List<ByteArray>) {
        assertEquals(original.size, candidate.size)
        original.zip(candidate).forEach { (before, after) ->
            val input = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(before)).jsonObject
            val expectedDays = input.getValue("days").jsonArray.map { dayElement ->
                val day = dayElement.jsonObject
                val metrics = day.getValue("metrics").jsonArray.map { metricElement ->
                    val metric = metricElement.jsonObject
                    if (caseId == "steps-body-bmi" && metric.text("output_key") == "bmi") {
                        assertEquals("unitless", metric.text("unit"))
                        JsonObject(metric + ("unit" to JsonPrimitive("")))
                    } else metric
                }
                JsonObject(day + ("metrics" to JsonArray(metrics)))
            }
            val expected = JsonObject(input + ("days" to JsonArray(expectedDays)))
            assertEquals("Only the scoped native BMI presentation unit may change", expected,
                Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(after)))
        }
    }

    private fun assertOriginalRustFamily(caseId: String, plan: JsonObject, native: ExportArtifactPlan) {
        val api = plan.getValue("items").jsonArray.map { it.jsonObject }.single { it.text("write_mode") == "api_post" }
        val bodyCase = caseId == "steps-body-bmi"
        assertEquals(if (bodyCase) 1096 else 864, Base64.getDecoder().decode(api.text("content_base64")).size)
        assertEquals(if (bodyCase) "1ec39a413caeed60bf2b2a9c9a72e770afeec3f15d795a02027f77aef549389a" else
            "8e245ba44d46df57617751669ac5c11fb3e495be6af6f738162640be5ee14ca5", api.text("sha256"))
        assertEquals(if (bodyCase) "1af2680e98fe5b19e6bae25d20251e0d706e02980ad06dff80639645b3345fa1" else
            "4272e265eca59ebcb6152f3620984dc95e55c0a7a19001025860486f27915825", api.text("artifact_id"))
        val equal = Base64.getDecoder().decode(api.text("content_base64")).contentEquals(native.items.single().content)
        assertEquals("Original default producer BMI mismatch is retained, not silently repaired", !bodyCase, equal)
    }

    /** Verify the coordinator's actual source-build receipt; never infer a binary from timestamps. */
    private fun verifyOracleProvenance(root: Path, binary: Path) {
        val path = Path.of(System.getProperty("healthmd.migration.oracleProvenance")
            ?: root.resolve(".pi/rn-migration/M2/api-native-capture/oracle-provenance.json").toString())
        check(Files.isRegularFile(path)) { "Source-built synthetic oracle receipt is required" }
        val receipt = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(Files.readAllBytes(path))).jsonObject
        assertEquals("healthmd.migration_source_oracle_build", receipt.text("schema"))
        assertEquals("1", receipt.text("schema_version"))
        assertEquals("passed", receipt.text("status"))
        val command = receipt.text("command")
        assertTrue(command.contains("cargo build") && command.contains("--locked") &&
            command.contains("--offline") && command.contains("migration_daily_shadow_oracle"))
        val toolchain = receipt.getValue("toolchain").jsonObject
        for (key in listOf("rustc", "cargo")) {
            val version = toolchain.text(key)
            assertTrue(version.isNotBlank() && version.length <= 1024)
        }
        val recordedBinary = root.resolve(receipt.text("binary_path")).toAbsolutePath().normalize()
        assertEquals(binary.toAbsolutePath().normalize(), recordedBinary)
        check(Files.isRegularFile(recordedBinary) && Files.isExecutable(recordedBinary)) { "Source-built synthetic oracle unavailable" }
        assertEquals(receipt.text("binary_sha256"), sha256Hex(Files.readAllBytes(recordedBinary)))
        val required = mutableSetOf(
            "packages/healthmd-core-rust/Cargo.toml", "packages/healthmd-core-rust/Cargo.lock",
            "packages/healthmd-core-rust/crates/healthmd-core/Cargo.toml",
            "packages/healthmd-core-rust/crates/healthmd-core/examples/migration_daily_shadow_oracle.rs",
        )
        for (directory in listOf("src", "registry")) {
            Files.walk(root.resolve("packages/healthmd-core-rust/crates/healthmd-core/$directory")).use { paths ->
                paths.filter { Files.isRegularFile(it) }.forEach { required += root.relativize(it).toString() }
            }
        }
        val inputs = receipt.getValue("source_sha256").jsonObject
        assertTrue("Source-built oracle receipt must cover every compiled core source/registry input", inputs.keys.containsAll(required))
        for ((relative, digest) in inputs) {
            val input = root.resolve(relative).toAbsolutePath().normalize()
            check(input.startsWith(root.toAbsolutePath().normalize()) && Files.isRegularFile(input)) { "Synthetic oracle source input unavailable" }
            assertEquals(digest.jsonPrimitive.content, sha256Hex(Files.readAllBytes(input)))
        }
    }

    private fun compareApiOnly(full: JsonObject, api: JsonObject, native: ExportArtifactPlan) {
        assertEquals(full.text("schema"), native.schema)
        assertEquals(full.text("artifact_plan_version").toUInt(), native.artifactPlanVersion)
        assertEquals(full.text("request_id"), native.requestId)
        assertEquals(full.text("session_id"), native.sessionId)
        assertEquals(AndroidExportProfile.android_frozen_v4, native.profile)
        assertEquals(1, native.items.size)
        val item = native.items.single()
        assertEquals(api.text("artifact_id"), item.artifactId)
        assertEquals(api.text("relative_path"), item.relativePath)
        assertEquals("api/${native.requestId}-0000.json", item.relativePath)
        assertEquals("application/json", item.mediaType)
        assertEquals(api.text("media_type"), item.mediaType)
        assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
        assertEquals(api.text("byte_count").toULong(), item.byteCount)
        assertEquals(api.text("sha256"), item.sha256)
        assertEquals(item.byteCount, native.totalByteCount)
        assertArrayEquals("Actual native API envelope must match public Rust exact bytes",
            Base64.getDecoder().decode(api.text("content_base64")), item.content)
    }

    private fun nativePlan(plan: ExportArtifactPlan) = buildJsonObject {
        put("schema", plan.schema); put("artifact_plan_version", plan.artifactPlanVersion.toInt())
        put("request_id", plan.requestId); put("session_id", plan.sessionId); put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId); put("relative_path", item.relativePath)
            put("media_type", item.mediaType); put("write_mode", item.writeMode.name)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
            put("byte_count", item.byteCount.toLong()); put("sha256", item.sha256)
        } }))
    }

    private fun open(host: TypeScriptDailyShadowProcessHost) {
        call(host, "open", buildJsonObject { put("operation", "android_frozen_v4_daily_overwrite_shadow") })
    }

    private fun call(host: TypeScriptDailyShadowProcessHost, op: String, fields: JsonObject = buildJsonObject { }, chunk: String = "") =
        Json.parseToJsonElement(host.execute(buildJsonObject {
            put("version", 1); put("op", op); fields.forEach { (key, value) -> put(key, value) }
        }.toString(), chunk)).jsonObject.let {
            assertTrue("Existing TS semantic transport rejected synthetic producer", it.getValue("ok").jsonPrimitive.boolean)
            it.getValue("result")
        }

    private fun upload(host: TypeScriptDailyShadowProcessHost, kind: String, bytes: ByteArray, ordinal: Int) {
        val upload = call(host, "beginInput", buildJsonObject {
            put("kind", kind); put("ordinalDecimal", ordinal.toString()); put("byteCountDecimal", bytes.size.toString())
            put("sha256", sha256Hex(bytes))
        }).jsonObject.text("upload")
        var offset = 0
        while (offset < bytes.size) {
            val next = minOf(offset + 65536, bytes.size)
            call(host, "appendInput", buildJsonObject { put("upload", upload); put("offsetDecimal", offset.toString()) },
                Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, next)))
            offset = next
        }
        call(host, "commitInput", buildJsonObject { put("upload", upload) })
    }

    private fun readSemantic(host: TypeScriptDailyShadowProcessHost, descriptor: JsonObject): ByteArray {
        val length = descriptor.text("byteCountDecimal").toULong()
        check(length <= 33554432uL) { "Synthetic semantic result exceeded bound" }
        val bytes = ByteArrayOutputStream()
        while (bytes.size().toULong() < length) {
            val result = call(host, "readSemanticResult", buildJsonObject {
                put("offsetDecimal", bytes.size().toString()); put("maximumBytes", 65536)
            }).jsonObject
            assertEquals(bytes.size().toString(), result.text("offsetDecimal"))
            val chunk = Base64.getDecoder().decode(result.text("chunkBase64"))
            check(chunk.isNotEmpty() && chunk.size <= 65536 && bytes.size().toULong() + chunk.size.toULong() <= length)
            bytes.write(chunk)
        }
        return bytes.toByteArray().also {
            assertEquals(length, it.size.toULong()); assertEquals(descriptor.text("sha256"), sha256Hex(it))
        }
    }

    private fun step(op: String, bytes: ByteArray) = buildJsonObject {
        put("op", op); put("json", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
    }

    private fun resultBytes(result: JsonObject): ByteArray {
        val bytes = Base64.getDecoder().decode(result.text("bytes_base64"))
        assertEquals(result.getValue("byte_count").jsonPrimitive.long, bytes.size.toLong())
        assertEquals(result.text("sha256"), sha256Hex(bytes))
        return bytes
    }

    private fun oracle(binary: Path, request: JsonObject): JsonObject {
        val input = request.toString().encodeToByteArray()
        check(input.size <= MAX_ORACLE_BYTES) { "Synthetic oracle input exceeded bound" }
        val process = ProcessBuilder(binary.toString()).start()
        val readers = Executors.newFixedThreadPool(2) { work -> Thread(work, "synthetic-api-oracle").apply { isDaemon = true } }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        fun remaining() = (deadline - System.nanoTime()).coerceAtLeast(1L)
        try {
            val stdout = readers.submit<ByteArray> { boundedRead(process.inputStream) }
            val stderr = readers.submit<Long> {
                val buffer = ByteArray(4096)
                var total = 0L
                while (true) {
                    val count = process.errorStream.read(buffer)
                    if (count < 0) break
                    total = minOf(MAX_ORACLE_BYTES + 1L, total + count)
                }
                total
            }
            process.outputStream.use { it.write(input) }
            val bytes = stdout.get(remaining(), TimeUnit.NANOSECONDS)
            check(bytes.size <= MAX_ORACLE_BYTES && stderr.get(remaining(), TimeUnit.NANOSECONDS) == 0L)
            check(process.waitFor(remaining(), TimeUnit.NANOSECONDS) && process.exitValue() == 0)
            return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        } finally {
            process.destroyForcibly()
            runCatching { process.waitFor(2, TimeUnit.SECONDS) }
            runCatching { process.outputStream.close() }; runCatching { process.inputStream.close() }
            runCatching { process.errorStream.close() }; readers.shutdownNow()
        }
    }

    private fun boundedRead(input: InputStream): ByteArray {
        val result = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (result.size() <= MAX_ORACLE_BYTES) {
            val count = input.read(buffer, 0, minOf(buffer.size, MAX_ORACLE_BYTES + 1 - result.size()))
            if (count < 0) break
            result.write(buffer, 0, count)
        }
        return result.toByteArray()
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
    private companion object { const val MAX_ORACLE_BYTES = 8 * 1024 * 1024 }
}
