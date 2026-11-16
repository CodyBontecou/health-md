package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.CoreRegistryCategory
import com.healthmd.core.CoreRegistryMetric
import com.healthmd.core.CoreRegistryOutput
import com.healthmd.core.CoreRegistryUnavailableMetric
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.rawexport.ExportMode
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.time.LocalDate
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
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Opt-in, synthetic JVM producer characterization. No Health Connect, application, native bridge,
 * secure store or destination is opened. The two Rust examples expose only their bounded public
 * registry/semantic/render APIs over stdin/stdout. Captured output is staging evidence, not a golden.
 */
class TypeScriptMigrationCaptureFixtureTest {
    @Test
    fun actualFrozenCaptureProducesAllFourFormatsThroughIncumbentOracle() {
        assumeTrue("Explicit migration producer characterization only",
            System.getenv("HEALTHMD_CAPTURE_MIGRATION_FIXTURE") == "1")
        val root = repositoryRoot()
        val registryResponse = oracle(root, "migration_registry_oracle", buildJsonObject {
            put("profile_id", "android_frozen_v4")
            put("registry_version", 1)
            put("registry_sha256", HEALTHMD_CORE_REGISTRY_SHA256)
        })
        assertTrue("Incumbent registry oracle rejected retained authority", registryResponse.boolean("ok"))
        val registry = registrySnapshot(registryResponse.getValue("snapshot").jsonObject)
        val staged = listOf("steps-only", "steps-body-bmi").map { case -> captureCase(root, registry, case) }
        val directory = root.resolve(".pi/rn-migration/M2/native-capture")
        Files.createDirectories(directory)
        val fixture = buildJsonObject {
            put("schema", "healthmd.migration_android_native_capture")
            put("schema_version", 1)
            put("profile", "android_frozen_v4")
            put("source", "FrozenDailyAggregateExportRequest/production Kotlin adapters/public Rust APIs")
            put("registry_sha256", registry.registrySha256)
            put("cases", JsonArray(staged))
        }.toString().encodeToByteArray()
        Files.write(directory.resolve("android-frozen-v4-captured-candidate-v1.json"), fixture)
        // Preserve the candidate even on a mismatch; never rewrite canonical fixtures to pass.
        for (case in staged) {
            assertTrue("Actual native capture/Rust artifact parity failed; inspect health-free hashes",
                case.boolean("all_incumbent_artifact_bytes_match"))
        }
    }

    @Test
    fun existingShadowFailureReturnsSingleIncumbentPlanWithoutRecapturing() = runTest {
        var captures = 0
        val captured = run { captures++; syntheticDay(withBody = false) }
        val native = productionNativePlanner()
        var incumbentCalls = 0
        var shadowCalls = 0
        var authoritative: ExportArtifactPlan? = null
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                incumbentCalls++
                assertSame(captured, request.data)
                native.plan(request).also { authoritative = it }
            },
            policyResolver = LocalExportEnginePolicyResolver { profile ->
                ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile,
                    ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                shadowCalls++
                assertSame(captured, request.data)
                error("synthetic shadow failure")
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = DailyAggregateExportIdSource { ids("shadow-failure") },
        )
        val result = planner.plan(captured, settings())
        assertTrue(result is LocalDailyAggregatePlanningResult.Planned)
        result as LocalDailyAggregatePlanningResult.Planned
        assertSame(authoritative, result.plan)
        assertEquals(4, result.plan.items.size)
        assertEquals(1, captures)
        assertEquals(1, incumbentCalls)
        assertEquals(1, shadowCalls)
        assertEquals(1, diagnostics.size)
        assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
        // This destination-neutral seam proves returned authority, not destination-write success.
    }

    private fun captureCase(root: Path, registry: CoreMetricRegistrySnapshot, case: String): JsonObject {
        var captures = 0
        val captured = run { captures++; syntheticDay(withBody = case == "steps-body-bmi") }
        val settings = settings()
        val request = FrozenDailyAggregateExportRequest.capture(captured, settings,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids(case))
        assertSame(captured, request.data)
        assertTrue(AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings))
        val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
            sessionId = request.ids.sessionId,
            profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
            selection = request.metricSelection,
            registry = registry,
            calendarTimeZone = "UTC",
            retainPlatformExtensions = false,
            captureContext = request.captureContext,
        )
        val batches = HealthMdSemanticInputAdapter.boundedBatches(
            sessionId = request.ids.sessionId,
            profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
            healthData = listOf(request.data),
            registry = registry,
            converter = request.customization.unitConverter,
            calendarTimeZone = "UTC",
            timeFormat = request.customization.timeFormat,
            includeLegacyAndroidAliases = request.customization.includeLegacyAndroidAliases,
            includeAndroidNativeFields = request.customization.includeAndroidNativeFields,
            captureContext = request.captureContext,
        ).map { it.bytes }
        val semanticSteps = listOf(step("semantic_open", configuration)) + batches.map { step("semantic_batch", it) }
        val first = dailyOracle(root, semanticSteps)
        val semanticResult = resultBytes(first.last().jsonObject)
        val semantic = Json.parseToJsonElement(semanticResult.decodeToString()).jsonObject
        assertEquals("completed", semantic.string("state"))
        val markdown = request.customization.markdownTemplate
        val frontmatter = request.customization.frontmatterConfig
        val render = HealthMdRenderInputAdapter.encode(
            semanticResult = semanticResult,
            registry = registry,
            calendarTimeZone = "UTC",
            options = HealthMdRenderInputAdapter.Options(
                requestId = request.ids.requestId,
                formats = listOf("markdown", "obsidian_bases", "json", "csv"),
                renderProfileRevision = 2u,
                includeMetadata = request.includeMetadata,
                groupByCategory = request.groupByCategory,
                includePlatformExtensions = false,
                includeGranularData = request.includeGranularData,
                detail = request.detail,
                useEmoji = markdown.useEmoji,
                sectionHeaderLevel = markdown.sectionHeaderLevel,
                bullet = markdown.bulletStyle.symbol,
                includeSummary = markdown.includeSummary,
                includeDate = frontmatter.includeDate,
                dateKey = frontmatter.customDateKey,
                includeType = frontmatter.includeType,
                typeKey = frontmatter.customTypeKey,
                typeValue = frontmatter.customTypeValue,
                customFrontmatter = frontmatter.customFields,
                placeholderFrontmatter = frontmatter.placeholderFields,
                baseDirectory = request.aggregateSubfolder.orEmpty(),
                filenameTemplate = request.baseName,
            ),
            presentationByOwnerDate = mapOf(captured.date.toString() to request.data),
            presentationCustomization = request.customization,
            captureContext = request.captureContext,
        )
        // Replay semantic input so render_open receives its own production session result.
        // No external/constructed semantic_result is accepted by this oracle.
        val allSteps = semanticSteps + step("render_open", render.configuration) +
            render.batches.map { step("render_batch", it) } + buildJsonObject { put("op", "render_finish") }
        val completed = dailyOracle(root, allSteps)
        assertTrue("Semantic replay changed exact bytes",
            semanticResult.contentEquals(resultBytes(completed[semanticSteps.lastIndex].jsonObject)))
        val planBytes = resultBytes(completed.last().jsonObject)
        val plan = Json.parseToJsonElement(planBytes.decodeToString()).jsonObject
        val incumbent = productionNativePlanner().plan(request)
        val items = plan.getValue("items").jsonArray
        assertEquals(request.formats.size, items.size)
        assertEquals(1, captures)
        val comparisons = items.zip(incumbent.items).map { (element, native) ->
            val item = element.jsonObject
            val bytes = Base64.getDecoder().decode(item.string("content_base64"))
            val matches = item.string("relative_path") == native.relativePath &&
                item.string("media_type") == native.mediaType && item.string("write_mode") == "overwrite" &&
                item.string("artifact_id") == native.artifactId &&
                item.string("sha256") == native.sha256 && item.getValue("byte_count").jsonPrimitive.long == native.byteCount.toLong() &&
                bytes.contentEquals(native.content)
            buildJsonObject {
                put("matches", matches)
                put("incumbent_content_base64", Base64.getEncoder().encodeToString(native.content))
                put("incumbent_byte_count", native.byteCount.toLong())
                put("incumbent_sha256", native.sha256)
            }
        }
        return buildJsonObject {
            put("id", case)
            put("capture_count", captures)
            put("capture_utf8", Json.encodeToString(HealthData.serializer(), captured))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("semantic_configuration_utf8", configuration.decodeToString())
            put("semantic_batches_utf8", JsonArray(batches.map { JsonPrimitive(it.decodeToString()) }))
            put("semantic_result_utf8", semanticResult.decodeToString())
            put("render_configuration_utf8", render.configuration.decodeToString())
            put("render_batches_utf8", JsonArray(render.batches.map { JsonPrimitive(it.decodeToString()) }))
            put("oracle_request", buildJsonObject { put("steps", JsonArray(allSteps)) })
            put("artifact_plan_utf8", planBytes.decodeToString())
            put("incumbent_comparisons", JsonArray(comparisons))
            put("all_incumbent_artifact_bytes_match", comparisons.all { it.boolean("matches") })
        }
    }

    private fun settings() = ExportSettings(
        exportMode = ExportMode.COMPATIBILITY,
        exportTarget = ExportTarget.DEVICE_FOLDER,
        exportFormats = ExportFormat.entries.toSet(),
        writeMode = WriteMode.OVERWRITE,
        includeGranularData = false,
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS,
            "android-frozen-v4"),
        executionSleepCaptureAuthorityIsFrozen = true,
    )

    private fun syntheticDay(withBody: Boolean) = HealthData(
        date = LocalDate.of(2026, 3, 15),
        activity = ActivityData(steps = 1234),
        // The capture model includes the same native BMI calculation as HealthConnectManager;
        // no SDK is called, and this does not substitute a fabricated semantic_result.
        body = if (withBody) BodyData(weight = 81.0, height = 1.8, bmi = 81.0 / (1.8 * 1.8)) else BodyData(),
    )

    private fun ids(case: String) = DailyAggregateExportIds("migration-$case-request", "migration-$case-session")
    private fun productionNativePlanner() = ProductionDailyAggregateNativePlanBuilder(
        MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())

    private fun dailyOracle(root: Path, steps: List<JsonObject>): JsonArray =
        oracle(root, "migration_daily_shadow_oracle", buildJsonObject { put("steps", JsonArray(steps)) })
            .getValue("results").jsonArray.also { results ->
                assertEquals(steps.size, results.size)
                assertTrue("Incumbent daily oracle rejected captured input", results.all { it.jsonObject.boolean("ok") })
            }

    private fun step(operation: String, bytes: ByteArray) = buildJsonObject {
        put("op", operation)
        put("json", bytes.decodeToString())
    }

    private fun resultBytes(result: JsonObject): ByteArray {
        assertTrue(result.boolean("ok"))
        val bytes = Base64.getDecoder().decode(result.string("bytes_base64"))
        assertEquals(result.getValue("byte_count").jsonPrimitive.long, bytes.size.toLong())
        assertEquals(result.string("sha256"), sha256Hex(bytes))
        return bytes
    }

    private fun oracle(root: Path, executable: String, request: JsonObject): JsonObject {
        // Closed test-only executable names and source-checkout paths, never product/user paths.
        check(executable in setOf("migration_registry_oracle", "migration_daily_shadow_oracle"))
        val binary = root.resolve("packages/healthmd-core-rust/target/debug/examples/$executable")
        check(Files.isRegularFile(binary) && Files.isExecutable(binary)) { "Build the public migration oracle first" }
        val input = request.toString().encodeToByteArray()
        check(input.size <= MAX_ORACLE_BYTES) { "Synthetic oracle request exceeded its bound" }
        val process = ProcessBuilder(binary.toString()).start()
        val readers = Executors.newFixedThreadPool(2) { work ->
            Thread(work, "synthetic-oracle-read").apply { isDaemon = true }
        }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        fun remainingNanos() = (deadline - System.nanoTime()).coerceAtLeast(1L)
        try {
            val response = readers.submit<ByteArray> { boundedOracleRead(process.inputStream) }
            // Drain diagnostics concurrently without ever retaining or printing their text.
            val diagnostics = readers.submit<Long> {
                val buffer = ByteArray(4096)
                var bytesSeen = 0L
                while (true) {
                    val count = process.errorStream.read(buffer)
                    if (count < 0) break
                    bytesSeen = minOf(MAX_ORACLE_BYTES + 1L, bytesSeen + count)
                }
                bytesSeen
            }
            process.outputStream.use { it.write(input) }
            val bytes = response.get(remainingNanos(), TimeUnit.NANOSECONDS)
            check(bytes.size <= MAX_ORACLE_BYTES) { "Synthetic oracle response exceeded its bound" }
            check(diagnostics.get(remainingNanos(), TimeUnit.NANOSECONDS) == 0L) { "Synthetic oracle emitted diagnostics" }
            check(process.waitFor(remainingNanos(), TimeUnit.NANOSECONDS) && process.exitValue() == 0) { "Synthetic oracle failed" }
            return Json.parseToJsonElement(bytes.decodeToString()).jsonObject
        } finally {
            process.destroyForcibly()
            runCatching { process.outputStream.close() }
            runCatching { process.inputStream.close() }
            runCatching { process.errorStream.close() }
            readers.shutdownNow()
        }
    }

    private fun boundedOracleRead(input: InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (output.size() <= MAX_ORACLE_BYTES) {
            val count = input.read(buffer, 0, minOf(buffer.size, MAX_ORACLE_BYTES + 1 - output.size()))
            if (count < 0) break
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }

    /** Decode every public Rust snapshot field without loading Android UniFFI or inventing metadata. */
    private fun registrySnapshot(root: JsonObject) = CoreMetricRegistrySnapshot(
        registryVersion = root.uint("registry_version"), registrySha256 = root.string("registry_sha256"),
        profileId = root.string("profile_id"), publicProfileId = root.string("public_profile_id"),
        publicSchema = root.string("public_schema"), publicSchemaVersion = root.uint("public_schema_version"),
        profileRevision = root.uint("profile_revision"),
        categories = root.getValue("categories").jsonArray.map { value -> value.jsonObject.let {
            CoreRegistryCategory(it.string("category_id"), it.string("label_key"), it.uint("ordinal"))
        } },
        metrics = root.getValue("metrics").jsonArray.map { value -> value.jsonObject.let {
            CoreRegistryMetric(it.string("semantic_id"), it.string("selection_id"), it.string("label_key"),
                it.string("reference_name"), it.string("category_id"), it.string("unit"), it.string("kind"),
                it.string("source_aggregation"), it.boolean("default_enabled"), it.boolean("archive_only"),
                it.string("availability_key"), it.string("authorization_key"), it.string("capability_id"),
                it.string("source_selector"), it.strings("related_semantic_ids"), it.uint("ordinal"))
        } },
        unavailableMetrics = root.getValue("unavailable_metrics").jsonArray.map { value -> value.jsonObject.let {
            CoreRegistryUnavailableMetric(it.string("selection_id"), it.string("category_id"), it.string("label_key"), it.string("reason_key"))
        } },
        outputs = root.getValue("outputs").jsonArray.map { value -> value.jsonObject.let {
            CoreRegistryOutput(it.strings("selection_ids"), it.string("surface"), it.string("key"), it.string("unit"),
                it.string("daily_aggregation"), it.string("rollup"), it.string("alias_kind"), it.boolean("platform_native"),
                it.string("condition"), it.boolean("enabled_by_default"), it.uint("ordinal"))
        } },
    )

    private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.uint(key: String) = string(key).toUInt()
    private fun JsonObject.boolean(key: String) = getValue(key).jsonPrimitive.boolean
    private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
    private fun repositoryRoot(): Path {
        var candidate = Path.of(System.getProperty("user.dir")).toAbsolutePath()
        while (!Files.isDirectory(candidate.resolve("packages/contracts"))) {
            candidate = candidate.parent ?: error("Repository root unavailable")
        }
        return candidate
    }

    companion object { private const val MAX_ORACLE_BYTES = 8 * 1024 * 1024 }
}
