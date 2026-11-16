package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.JsonExporter
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.FailedDateDetail
import java.time.LocalDate
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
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
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Staged characterization only: no failure-only TS renderer/candidate admission is implemented.
 * HEALTHMD_CHARACTERIZE_MIGRATION_API=1 runs the actual source-built Kotlin/TS-semantic/Rust
 * producer comparison; the focused coordinator gate must assert one actual test, zero skips.
 * HEALTHMD_CAPTURE_MIGRATION_API_FIXTURE=1 separately writes opted-in synthetic evidence.
 */
class TypeScriptApiFailureOnlyCaptureTest {
    @Test
    fun actualEmptyCaptureProducesOneExactNativeApiFailureEnvelopeWithoutFabricatingHealthData() {
        assumeTrue("Explicit synthetic API failure characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_MIGRATION_API") == "1")
        val writeCapture = System.getenv("HEALTHMD_CAPTURE_MIGRATION_API_FIXTURE") == "1"
        val root = TypeScriptDailyShadowTestSupport.root()
        val corpusBytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-api-failure-native-capture-v1.json"))
        assertEquals("2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572", sha256Hex(corpusBytes))
        val frozenCases = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(corpusBytes))
            .jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(8, frozenCases.size)
        val output = root.resolve(".pi/rn-migration/M2/failure-only-producer/capture")
        if (writeCapture) Files.createDirectories(output)
        val oraclePath = Path.of(System.getProperty("healthmd.migration.dailyOracle")
            ?: root.resolve(".pi/rn-migration/M2/api-native-capture/oracle/migration_daily_shadow_oracle").toString())
        val source = root.resolve("packages/healthmd-core-rust/crates/healthmd-core/examples/migration_daily_shadow_oracle.rs")
        assertEquals("67c249c3dea41c73ec685b942e716bd4a16a40c760fdf0b5ab2feec59dbd5812", sha256Hex(Files.readAllBytes(source)))
        verifyOracleProvenance(root, oraclePath)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        // Reuse only immutable settings/context, never materialize a successful HealthData model.
        val settings = TypeScriptDailyShadowTestSupport.cases(root).first().settings()
        assertEquals(UnitPreference.METRIC, settings.formatCustomization.unitPreference)
        assertEquals("", settings.apiEndpointUrl)
        val date = LocalDate.of(2026, 3, 15)
        val clock = Instant.parse("2026-03-16T00:00:00Z")
        val ids = APIExportIds("migration-failure-only-request", "migration-failure-only-session")
        fun frozen(details: String?, target: ULong) = FrozenAPIExportRequest.capture(
            requestedDates = listOf(date), records = emptyList(),
            failedDateDetails = listOf(FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA, details)),
            settings = settings, mode = ExportEngineMode.shadow, ids = ids, calendarTimeZone = "UTC",
            exportedAt = clock, maxDaysPerBatch = 1, maxEncodedBytes = target,
        )
        val initial = frozen(null, FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES)
        val customization = initial.settings.formatCustomization.forFrozenApiV4()
        val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
            sessionId = ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
            selection = initial.settings.metricSelection, registry = registry,
            calendarTimeZone = initial.calendarTimeZone, retainPlatformExtensions = false,
            captureContext = initial.captureContext,
        )
        val batches = HealthMdSemanticInputAdapter.boundedBatches(
            sessionId = ids.sessionId, profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
            healthData = initial.records, registry = registry, converter = customization.unitConverter,
            calendarTimeZone = initial.calendarTimeZone, timeFormat = customization.timeFormat,
            includeLegacyAndroidAliases = false, captureContext = initial.captureContext,
        ).map { it.bytes }
        assertEquals(1, batches.size)
        val emptyBatch = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(batches.single())).jsonObject
        assertTrue(emptyBatch.getValue("owner_dates").jsonArray.isEmpty())
        assertTrue(emptyBatch.getValue("records").jsonArray.isEmpty())
        assertEquals("0", emptyBatch.text("batch_index"))
        assertTrue(emptyBatch.getValue("final_batch").jsonPrimitive.boolean)
        val semantic = TypeScriptDailyShadowProcessHost(root).use { host ->
            open(host)
            upload(host, "semantic_configuration", configuration, 0)
            upload(host, "semantic_batch", batches.single(), 0)
            readSemantic(host, call(host, "semanticDescriptor").jsonObject)
        }
        val ownResult = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(semantic)).jsonObject
        assertEquals("completed", ownResult.text("state"))
        assertEquals("1", ownResult.text("next_batch_index"))
        assertEquals("0", ownResult.text("records_accepted"))
        assertEquals("0", ownResult.text("records_filtered"))
        for (key in listOf("days", "rollups", "retained_extensions")) assertTrue(ownResult.getValue(key).jsonArray.isEmpty())
        val builder = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val cases = listOf("none" to null, "ascii-plain" to "synthetic_failure",
            "ascii-padded" to " synthetic_failure ", "ascii-blank" to "   ")
        for ((label, details) in cases) {
            // Scope is None or visible ASCII; do not claim Kotlin/Rust Unicode trim equivalence.
            assertTrue(details == null || details.all { it.code in 0x20..0x7e })
            val ordinary = frozen(details, FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES)
            val ordinaryNative = builder.plan(ordinary)
            assertEquals(ordinaryNative, builder.plan(frozen(details, 1uL)))
            for (target in listOf(FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES, 1uL)) {
                val request = frozen(details, target)
                assertTrue(request.records.isEmpty())
                assertEquals(1, request.failedDateDetails.size)
                val failure = request.failedDateDetails.single()
                val timestamp = APIExportEnvelopeBuilder.failureTimestamp(failure.date, request.calendarTimeZone)
                val reason = APIExportEnvelopeBuilder.failureReasonWireValue(failure.reason)
                assertEquals("2026-03-15T00:00:00Z", timestamp)
                assertEquals("no_health_data", reason)
                val render = HealthMdRenderInputAdapter.encode(
                    semanticResult = semantic, registry = registry, calendarTimeZone = request.calendarTimeZone,
                    options = HealthMdRenderInputAdapter.Options(
                        renderProfileRevision = 2u, requestId = ids.requestId, formats = listOf("json"),
                        unitSystem = "metric", includeMetadata = request.settings.includeMetadata,
                        groupByCategory = request.settings.groupByCategory, includePlatformExtensions = false,
                        includeGranularData = false, detail = request.settings.exportDetailSelection(),
                        rawCaptureStatus = "not_requested", writeMode = "overwrite",
                        api = HealthMdRenderInputAdapter.ApiOptions(
                            envelopeVersion = 1, exportedAt = clock.toString(), source = "android",
                            dateRangeStart = date.toString(), dateRangeEnd = date.toString(),
                            failedDateDetails = listOf(HealthMdRenderInputAdapter.ApiFailureOptions(
                                ownerDate = failure.date.toString(), timestamp = timestamp, reason = reason,
                                errorDetails = failure.errorDetails)),
                            maxDaysPerBatch = 1, maxEncodedBytes = target,
                        ),
                        // Zero semantic/native records require no native unit projection.
                        nativeApiUnits = false,
                    ),
                    presentationByOwnerDate = emptyMap(), presentationCustomization = customization,
                    captureContext = request.captureContext,
                )
                assertEquals(1, render.batches.size)
                val emptyRender = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(render.batches.single())).jsonObject
                assertTrue(emptyRender.getValue("days").jsonArray.isEmpty())
                assertTrue(emptyRender.getValue("final_batch").jsonPrimitive.boolean)
                val steps = listOf(step("semantic_open", configuration), step("semantic_batch", batches.single()),
                    step("render_open", render.configuration), step("render_batch", render.batches.single()),
                    buildJsonObject { put("op", "render_finish") })
                val oracleRequest = buildJsonObject { put("steps", JsonArray(steps)) }
                if (writeCapture) Files.write(output.resolve("$label-target-$target-input.json"), buildJsonObject {
                    put("scope", "actual Kotlin failure-only producer; not TS failure renderer qualification")
                    put("native_api_units", false)
                    put("semantic_result_source", "own completed existing TS semantic session")
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic))
                    put("oracle_request", oracleRequest)
                    put("native_api_plan", nativePlan(builder.plan(request)))
                }.toString().encodeToByteArray())
                val oracleResponse = oracle(oraclePath, oracleRequest)
                if (writeCapture) Files.write(output.resolve("$label-target-$target-oracle-response.json"),
                    oracleResponse.toString().encodeToByteArray())
                val results = oracleResponse.getValue("results").jsonArray.map { it.jsonObject }
                assertEquals(5, results.size)
                assertTrue("Owning Rust rejected actual synthetic failure-only input", results.all { it.getValue("ok").jsonPrimitive.boolean })
                assertArrayEquals("Empty TS semantics must match own Rust bytes", semantic, resultBytes(results[1]))
                assertEquals("{\"next_batch_index\":1,\"days_accepted\":0,\"facts_accepted\":0,\"final_batch\":true}",
                    TypeScriptDailyShadowTestSupport.strictUtf8(resultBytes(results[3])))
                val planBytes = resultBytes(results.last())
                val plan = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(planBytes)).jsonObject
                val items = plan.getValue("items").jsonArray.map { it.jsonObject }
                assertEquals("Zero semantic days must not manufacture a local JSON helper", 1, items.size)
                val native = builder.plan(request)
                val diagnostic = buildJsonObject {
                    put("schema", "healthmd.migration_api_failure_only_characterization")
                    put("schema_version", 1); put("case_id", label); put("max_encoded_bytes", target.toString())
                    put("native_api_units", false); put("successful_capture_count", 0)
                    put("clock", clock.toString()); put("calendar_time_zone", "UTC")
                    put("semantic_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(configuration))
                    put("semantic_batches_utf8", JsonArray(batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("semantic_result_source", "own completed existing TS semantic session, native length/SHA verified")
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic))
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configuration))
                    put("render_batches_utf8", JsonArray(render.batches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("oracle_request", oracleRequest)
                    put("full_rust_artifact_plan_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(planBytes))
                    put("native_api_plan", nativePlan(native)); put("comparison_status", "pending_assertions")
                }
                if (writeCapture) Files.write(output.resolve("$label-target-$target-diagnostic.json"), diagnostic.toString().encodeToByteArray())
                compareApiOnly(plan, items.single(), native)
                assertEquals(native.totalByteCount, plan.text("total_byte_count").toULong())
                if (target == 1uL) assertTrue(native.items.single().byteCount > target)
                val envelope = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(native.items.single().content)).jsonObject
                assertEquals("0", envelope.text("record_count")); assertTrue(envelope.getValue("records").jsonArray.isEmpty())
                val emitted = envelope.getValue("failed_date_details").jsonArray.single().jsonObject
                assertEquals(timestamp, emitted.text("date")); assertEquals(reason, emitted.text("reason"))
                if (details == null || details.isBlank()) assertTrue("errorDetails" !in emitted)
                else assertEquals(details, emitted.text("errorDetails"))
                val passed = JsonObject(diagnostic + ("comparison_status" to JsonPrimitive("passed")))
                assertEquals("Frozen actual producer corpus must remain exact", frozenCases.single {
                    it.text("case_id") == label && it.text("max_encoded_bytes") == target.toString()
                }, passed)
                if (writeCapture) Files.write(output.resolve("$label-target-$target-passed.json"),
                    passed.toString().encodeToByteArray())
            }
        }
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
