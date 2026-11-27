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
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.SleepDayAttribution
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.file.Files
import java.nio.file.Path
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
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

/** Only synthetic test fixture models are decoded; no SDK, destination or persistent store exists. */
internal object TypeScriptDailyShadowTestSupport {
    fun root(): Path {
        var path = Path.of(System.getProperty("user.dir")).toAbsolutePath()
        while (!Files.isDirectory(path.resolve("packages/contracts"))) {
            path = path.parent ?: error("Synthetic repository root unavailable")
        }
        return path
    }

    fun cases(root: Path = root()): List<TypeScriptDailyShadowCapturedCase> {
        val path = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-native-capture-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals("Frozen synthetic capture fixture changed", 40022, bytes.size)
        assertEquals("43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92", sha256Hex(bytes))
        return Json.parseToJsonElement(strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray.map {
            TypeScriptDailyShadowCapturedCase(it.jsonObject)
        }.also { assertEquals(2, it.size) }
    }

    fun registry(host: TypeScriptDailyShadowProcessHost, root: Path = root(), profileId: String = "android_frozen_v4",
        version: String = "1", registrySha256: String = HEALTHMD_CORE_REGISTRY_SHA256): CoreMetricRegistrySnapshot {
        val bytes = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/registry-oracle-v1.json"))
        assertEquals("9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217", sha256Hex(bytes))
        val fixture = Json.parseToJsonElement(strictUtf8(bytes)).jsonObject
        val matching = fixture.getValue("cases").jsonArray.map { it.jsonObject }.single { item ->
            val request = Json.parseToJsonElement(item.string("request_utf8")).jsonObject
            request.string("profile_id") == profileId && request.string("registry_version") == version &&
                request.string("registry_sha256") == registrySha256
        }
        val raw = host.registry(matching.string("request_utf8"))
        val responseBytes = raw.encodeToByteArray()
        // Raw byte hash and length are checked BEFORE any snapshot field is decoded or trusted.
        assertEquals(matching.getValue("response_length").jsonPrimitive.long, responseBytes.size.toLong())
        assertEquals(matching.string("response_sha256"), sha256Hex(responseBytes))
        val response = Json.parseToJsonElement(raw).jsonObject
        assertTrue(response.boolean("ok"))
        return registrySnapshot(response.getValue("snapshot").jsonObject)
    }

    fun nativePlanner() = ProductionDailyAggregateNativePlanBuilder(
        MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())

    fun assertPlan(expected: JsonObject, actual: ExportArtifactPlan, artifactCount: Int = 4) {
        assertEquals(expected.string("schema"), actual.schema)
        assertEquals(expected.string("artifact_plan_version").toUInt(), actual.artifactPlanVersion)
        assertEquals(expected.string("request_id"), actual.requestId)
        assertEquals(expected.string("session_id"), actual.sessionId)
        assertEquals(AndroidExportProfile.android_frozen_v4, actual.profile)
        assertEquals(expected.string("total_byte_count").toULong(), actual.totalByteCount)
        val items = expected.getValue("items").jsonArray
        assertEquals(artifactCount, items.size)
        assertEquals(items.size, actual.items.size)
        items.zip(actual.items).forEach { (element, item) ->
            val original = element.jsonObject
            assertEquals(original.string("artifact_id"), item.artifactId)
            assertEquals(original.string("relative_path"), item.relativePath)
            assertEquals(original.string("media_type"), item.mediaType)
            assertEquals(original.string("write_mode"), item.writeMode.name)
            assertEquals(original.string("byte_count").toULong(), item.byteCount)
            assertEquals(original.string("sha256"), item.sha256)
            assertArrayEquals("Synthetic artifact bytes differ", Base64.getDecoder().decode(original.string("content_base64")), item.content)
        }
    }

    /** Copied test-only complete DTO decoder; never loads UniFFI or invents registry metadata. */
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

    fun strictUtf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()

    fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.uint(key: String) = string(key).toUInt()
    private fun JsonObject.boolean(key: String) = getValue(key).jsonPrimitive.boolean
    private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
}

internal class TypeScriptDailyShadowCapturedCase(private val value: JsonObject) {
    val id: String get() = value.getValue("id").jsonPrimitive.content
    fun text(key: String) = value.getValue(key).jsonPrimitive.content
    fun texts(key: String) = value.getValue(key).jsonArray.map { it.jsonPrimitive.content }
    fun data(): HealthData = Json.decodeFromString(HealthData.serializer(), text("capture_utf8"))
    fun settings(): ExportSettings = Json.decodeFromString(ExportSettings.serializer(), text("settings_utf8")).copy(
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS,
            AndroidExportProfile.android_frozen_v4.publicProfileId),
        executionSleepCaptureAuthorityIsFrozen = true,
    )
    fun ids(): DailyAggregateExportIds {
        val config = Json.parseToJsonElement(text("render_configuration_utf8")).jsonObject
        return DailyAggregateExportIds(config.getValue("request_id").jsonPrimitive.content,
            config.getValue("session_id").jsonPrimitive.content)
    }
    fun request(data: HealthData = this.data()): FrozenDailyAggregateExportRequest = FrozenDailyAggregateExportRequest.capture(
        data, settings(), AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids())
    fun plan(): JsonObject = Json.parseToJsonElement(text("artifact_plan_utf8")).jsonObject
}

/** Persistent isolated Node test authority. Never shells out, prints data or accesses native SDKs. */
internal class TypeScriptDailyShadowProcessHost(
    root: Path = TypeScriptDailyShadowTestSupport.root(),
    boundScope: V5BoundComparison? = null,
    captured: Boolean = false,
    v7Folder: Boolean = false,
) : TypeScriptDailyShadowHostClient {
    private val process = ProcessBuilder(System.getenv("HEALTHMD_NODE_BINARY") ?: "node",
        root.resolve("packages/healthmd-typescript/tests/helpers/native-shadow-stdio.mjs").toString())
        .apply {
            if (v7Folder) command().add("v7-folder") else if (captured) command().add("v5-captured") else when (boundScope) {
                V5BoundComparison.RICH_PAIR -> command().add("v5-rich-pair")
                V5BoundComparison.RICH_JSON -> command().add("v5-rich-json")
                V5BoundComparison.RICH_CSV -> command().add("v5-rich-csv")
                null -> Unit
                else -> error("This stdio test host requires captured semantics")
            }
        }
        .directory(root.toFile()).start()
    private val output = BufferedInputStream(process.inputStream)
    private val readers = Executors.newFixedThreadPool(2) { work -> Thread(work, "synthetic-shadow-pipe").apply { isDaemon = true } }
    private val closed = AtomicBoolean(false)
    private val busy = AtomicBoolean(false)
    private val diagnostics = AtomicLong(0)
    private val stderr = readers.submit<Unit> {
        val buffer = ByteArray(4096)
        while (true) {
            val count = process.errorStream.read(buffer)
            if (count < 0) break
            diagnostics.updateAndGet { minOf(2_097_153L, it + count) }
        }
    }
    val uploads = mutableListOf<Pair<String, ByteArray>>()
    /** Closed diagnostics only; no host message, input text, path or content is retained. */
    var lastFailure: Pair<String, String>? = null
        private set
    val semanticReads = mutableListOf<Pair<Int, ByteArray>>()
    val diagnosticBytes: Long get() = diagnostics.get()
    val isProcessAlive: Boolean get() = process.isAlive
    private var uploadKind: String? = null
    private var uploadId: String? = null
    private var uploadBytes: ByteArrayOutputStream? = null
    var cancelCalls = 0
        private set
    var closeCalls = 0
        private set

    override fun execute(controlJSON: String, chunkBase64: String): String {
        val response = exchange(buildJsonObject {
            put("kind", "execute"); put("controlJSON", controlJSON); put("chunkBase64", chunkBase64)
        }, 98_304)
        recordVerifiedUpload(controlJSON, chunkBase64, response)
        return response
    }

    fun registry(requestJSON: String): String = exchange(buildJsonObject {
        put("kind", "registry"); put("requestJSON", requestJSON)
    }, 2_097_152)

    fun sharedSetupCandidate(source: JsonObject, request: JsonObject): JsonObject =
        Json.parseToJsonElement(exchange(buildJsonObject {
            put("kind", "sharedSetupCandidate")
            put("sourceJSON", source.toString())
            put("requestJSON", request.toString())
        }, 98_304)).jsonObject

    private fun exchange(frame: JsonObject, maximum: Int): String {
        check(!closed.get() && busy.compareAndSet(false, true)) { "Synthetic shadow host unavailable" }
        val encoded = frame.toString().encodeToByteArray()
        check(encoded.size <= 111_616) { "Synthetic shadow input exceeded bound" }
        val operation = readers.submit<ByteArray> {
            process.outputStream.write(encoded); process.outputStream.write(10); process.outputStream.flush()
            boundedLine(maximum)
        }
        try {
            val bytes = operation.get(30, TimeUnit.SECONDS)
            check(diagnostics.get() == 0L) { "Synthetic shadow emitted diagnostics" }
            return TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
        } catch (error: Throwable) {
            operation.cancel(true)
            close()
            throw IllegalStateException("Synthetic shadow exchange failed")
        } finally { busy.set(false) }
    }

    private fun boundedLine(maximum: Int): ByteArray {
        val buffer = ByteArrayOutputStream()
        while (buffer.size() <= maximum) {
            val byte = output.read()
            check(byte >= 0) { "Synthetic shadow output ended" }
            if (byte == 10) return buffer.toByteArray()
            buffer.write(byte)
        }
        error("Synthetic shadow output exceeded bound")
    }

    /** Recording only accepted uploads proves production adapters, rather than replayed body inputs. */
    private fun recordVerifiedUpload(controlJSON: String, chunkBase64: String, responseJSON: String) {
        val control = Json.parseToJsonElement(controlJSON).jsonObject
        val response = Json.parseToJsonElement(responseJSON).jsonObject
        if (!response.getValue("ok").jsonPrimitive.boolean) {
            val error = response.getValue("error").jsonObject
            val stage = error.getValue("stage").jsonPrimitive.content
            val code = error.getValue("code").jsonPrimitive.content
            val known = setOf("render_presentation_mismatch", "invalid_render_config", "invalid_render_batch",
                "render_sequence_invalid", "render_limit_exceeded", "host_scope_unsupported", "host_sequence_invalid",
                "host_unavailable", "host_output_invalid", "invalid_semantic_config", "invalid_semantic_batch")
            lastFailure = (stage.takeIf { it in setOf("host", "semantic", "render") } ?: "unknown") to
                (code.takeIf { it in known } ?: "unknown")
            return
        }
        when (control.getValue("op").jsonPrimitive.content) {
            "beginInput" -> {
                uploadKind = control.getValue("kind").jsonPrimitive.content
                uploadId = response.getValue("result").jsonObject.getValue("upload").jsonPrimitive.content
                uploadBytes = ByteArrayOutputStream()
            }
            "appendInput" -> {
                check(control.getValue("upload").jsonPrimitive.content == uploadId) { "Synthetic upload identity mismatch" }
                val bytes = Base64.getDecoder().decode(chunkBase64)
                check(bytes.size <= 65_536 && uploadBytes!!.size() + bytes.size <= 2_097_152) { "Synthetic upload exceeded bound" }
                uploadBytes!!.write(bytes)
            }
            "commitInput" -> {
                uploads += checkNotNull(uploadKind) to checkNotNull(uploadBytes).toByteArray()
                uploadKind = null; uploadId = null; uploadBytes = null
            }
            "abortInput" -> { uploadKind = null; uploadId = null; uploadBytes = null }
            "readSemanticResult" -> {
                val result = response.getValue("result").jsonObject
                val offset = result.getValue("offsetDecimal").jsonPrimitive.content.toInt()
                val bytes = Base64.getDecoder().decode(result.getValue("chunkBase64").jsonPrimitive.content)
                check(bytes.size <= 65_536 && offset >= 0 && offset + bytes.size <= 33_554_432) { "Synthetic read exceeded bound" }
                semanticReads += offset to bytes
            }
        }
    }

    override fun cancel() { cancelCalls++; close() }
    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        closeCalls++
        try {
            if (!busy.get() && process.isAlive) {
                val shutdown = readers.submit<Unit> {
                    val frame = "{\"kind\":\"shutdown\"}\n".encodeToByteArray()
                    process.outputStream.write(frame); process.outputStream.flush()
                    val response = boundedLine(98_304)
                    check(TypeScriptDailyShadowTestSupport.strictUtf8(response) == "{\"ok\":true,\"result\":null}")
                }
                runCatching { shutdown.get(2, TimeUnit.SECONDS) }
            }
        } finally {
            process.destroyForcibly()
            runCatching { process.waitFor(2, TimeUnit.SECONDS) }
            runCatching { process.outputStream.close() }
            runCatching { output.close() }
            runCatching { process.errorStream.close() }
            readers.shutdownNow()
        }
    }
}
