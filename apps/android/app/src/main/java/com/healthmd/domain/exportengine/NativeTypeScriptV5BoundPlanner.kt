package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.util.Base64
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val v5FormatOrder = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
private val metricSelectionWidths = listOf(
    Triple(1211, 50_934, 50_931), Triple(1217, 42_996, 42_994), Triple(1228, 50_934, 50_931),
    Triple(1207, 72_422, 72_419), Triple(1218, 77_580, 77_576), Triple(1224, 72_422, 72_419),
    Triple(1235, 77_580, 77_576), Triple(1206, 62_946, 62_943), Triple(1217, 68_104, 68_100),
    Triple(1223, 62_946, 62_943), Triple(1234, 68_104, 68_100), Triple(1213, 89_592, 89_588),
    Triple(1224, 94_750, 94_745), Triple(1230, 89_592, 89_588), Triple(1241, 94_750, 94_745),
)

internal enum class V5BoundComparison(
    val formats: List<ExportFormat>,
    val upload: String,
    val finish: String,
    private val measuredSelection: Triple<Int, Int, Int>? = null,
) {
    FOUR_FORMATS(
        listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV),
        "acceptBoundV5FourFormatsPart", "planBoundV5FourFormats",
    ),
    MARKDOWN_BASES(
        listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES),
        "acceptBoundV5MarkdownBasesPart", "planBoundV5MarkdownBases",
    ),
    RICH_PAIR(listOf(ExportFormat.JSON, ExportFormat.CSV), "acceptBoundV5RichPairPart", "planBoundV5RichPair"),
    RICH_JSON(listOf(ExportFormat.JSON), "acceptBoundV5RichJsonPart", "planBoundV5RichJson"),
    RICH_CSV(listOf(ExportFormat.CSV), "acceptBoundV5RichCsvPart", "planBoundV5RichCsv"),
    MARKDOWN(1, 1213, 51_065, 51_062),
    BASES(2, 1219, 43_130, 43_128),
    MARKDOWN_JSON(5, 1220, 77_711, 77_707),
    BASES_JSON(6, 1226, 72_556, 72_553),
    MARKDOWN_BASES_JSON(7, 1237, 77_711, 77_707),
    MARKDOWN_CSV(9, 1219, 68_242, 68_238),
    BASES_CSV(10, 1225, 63_087, 63_084),
    MARKDOWN_BASES_CSV(11, 1236, 68_242, 68_238),
    MARKDOWN_JSON_CSV(13, 1226, 94_888, 94_883),
    BASES_JSON_CSV(14, 1232, 89_733, 89_729);

    private constructor(mask: Int, configuration: Int, original: Int, following: Int) : this(
        v5FormatOrder.filterIndexed { index, _ -> (mask and (1 shl index)) != 0 },
        "acceptBoundV5Selection${mask}Part", "planBoundV5Selection$mask", Triple(configuration, original, following),
    )

    val requiresCapture: Boolean get() = measuredSelection != null || this == MARKDOWN_BASES
    val formatMask: Int get() = formats.sumOf { 1 shl v5FormatOrder.indexOf(it) }
    fun uploadFor(units: UnitPreference): String =
        if (units == UnitPreference.METRIC) "acceptBoundV5MetricSelection${formatMask}Part" else upload

    fun finishFor(units: UnitPreference): String =
        if (units == UnitPreference.METRIC) "planBoundV5MetricSelection$formatMask" else finish

    fun admitsMetric(configuration: Int, batch: Int, semantic: Int): Boolean {
        val (config, original, following) = metricSelectionWidths[formatMask - 1]
        return configuration == config &&
            ((batch == original && semantic == 41_564) || (batch == following && semantic == 41_563))
    }

    fun admits(configuration: Int, batch: Int, semantic: Int): Boolean = when (this) {
        FOUR_FORMATS -> configuration == 1243 &&
            ((batch == 94_888 && semantic == 41_564) || (batch == 94_883 && semantic == 41_563))
        MARKDOWN_BASES -> configuration == 1230 &&
            ((batch == 51_065 && semantic == 41_564) || (batch == 51_062 && semantic == 41_563))
        RICH_PAIR -> configuration == 1215 &&
            ((batch == 89_733 && semantic == 41_564) || (batch == 89_729 && semantic == 41_563))
        RICH_JSON -> configuration == 1209 &&
            ((batch == 72_556 && semantic == 41_564) || (batch == 72_553 && semantic == 41_563))
        RICH_CSV -> configuration == 1208 &&
            ((batch == 63_087 && semantic == 41_564) || (batch == 63_084 && semantic == 41_563))
        else -> requireNotNull(measuredSelection).let { (config, original, following) ->
            configuration == config &&
                ((batch == original && semantic == 41_564) || (batch == following && semantic == 41_563))
        }
    }
}

internal fun nativeTypeScriptV5BoundHostFactory(
    context: Context,
    scope: V5BoundComparison,
    captured: Boolean = false,
): TypeScriptDailyShadowHostFactory =
    TypeScriptDailyShadowHostFactory {
        val host = if (captured) HealthMdDailyShadowHost.forV5CapturedComparison(context) else when (scope) {
            V5BoundComparison.FOUR_FORMATS -> HealthMdDailyShadowHost.forV5FourFormatComparison(context)
            V5BoundComparison.RICH_PAIR -> HealthMdDailyShadowHost.forV5RichPairComparison(context)
            V5BoundComparison.RICH_JSON -> HealthMdDailyShadowHost.forV5RichJsonComparison(context)
            V5BoundComparison.RICH_CSV -> HealthMdDailyShadowHost.forV5RichCsvComparison(context)
            else -> error("Format selection comparison requires native capture")
        }
        object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String = host.execute(controlJSON, chunkBase64)
            override fun cancel() = host.cancel()
            override fun close() = host.close()
        }
    }

internal class CapturedV5PreviewCandidate(
    private val registryProvider: suspend () -> CoreMetricRegistrySnapshot,
    private val hosts: (V5BoundComparison) -> TypeScriptDailyShadowHostFactory,
) {
    constructor(context: Context) : this({ AnalyticalV5PreviewRegistry.read(context) },
        { scope -> nativeTypeScriptV5BoundHostFactory(context, scope, captured = true) })

    suspend fun plan(scope: V5BoundComparison, request: FrozenDailyAggregateExportRequest): ExportArtifactPlan {
        val clock = checkNotNull(request.captureContext)
        val registry = registryProvider()
        val source = withContext(Dispatchers.Default) {
            val (configuration, batches) = dailyAggregateSemanticFrames(request, registry, clock.zoneId.id)
            V5CapturedSemanticInput(configuration, batches.single())
        }
        val factory = hosts(scope)
        val semantic = readV5PreviewSemantics(factory, source, clock.zoneId)
        val frames = withContext(Dispatchers.Default) {
            dailyAggregateRenderFrames(request, registry, clock.zoneId.id, semantic, renderProfileRevision = 2u)
        }
        return NativeTypeScriptV5BoundPlanner(scope, factory).planPreview(request, frames, semantic, source)
    }
}

/** Read one canonical result from the packaged v5 capture host before preparing render frames. */
internal suspend fun readV5PreviewSemantics(
    factory: TypeScriptDailyShadowHostFactory,
    capture: V5CapturedSemanticInput,
    zone: ZoneId,
): ByteArray = runInterruptible(Dispatchers.Default) {
    val configuration = capture.configurationBytes()
    val batch = capture.batchBytes()
    require(configuration.size in 1..4_096 && batch.size in 1..131_072)
    fun identity(bytes: ByteArray) = buildJsonObject {
        put("byteLength", bytes.size)
        put("sha256", sha256Hex(bytes))
    }
    val descriptor = buildJsonObject {
        put("zone", zone.id)
        put("configuration", identity(configuration))
        put("batch", identity(batch))
    }.toString().encodeToByteArray()
    val frames = listOf(descriptor, configuration, batch.copyOfRange(0, minOf(batch.size, 65_536))) +
        if (batch.size > 65_536) listOf(batch.copyOfRange(65_536, batch.size)) else emptyList()
    val host = factory.create()
    var complete = false
    try {
        val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
        val encoder = Base64.getEncoder()
        frames.forEachIndexed { index, frame ->
            val result = transport.call("acceptV5PreviewSemanticPart", "index" to JsonPrimitive(index),
                chunk = encoder.encodeToString(frame))
            check(result == buildJsonObject { put("nextPart", index + 1) })
        }
        val result = transport.call("produceV5PreviewSemantic") as? JsonObject
        check(result != null && result.keys == setOf("byteLength", "sha256", "contentBase64"))
        val length = result.getValue("byteLength") as? JsonPrimitive
        val count = length?.content?.toIntOrNull()
        check(length != null && !length.isString && count != null && count in 1..65_536 && length.content == count.toString())
        val sha = result.getValue("sha256") as? JsonPrimitive
        val body = result.getValue("contentBase64") as? JsonPrimitive
        check(sha?.isString == true && body?.isString == true && body.content.length == (count + 2) / 3 * 4)
        val bytes = Base64.getDecoder().decode(body.content)
        check(bytes.size == count && encoder.encodeToString(bytes) == body.content && sha256Hex(bytes) == sha.content)
        check(transport.call("disposeSession") === JsonNull)
        complete = true
        bytes
    } finally {
        if (!complete) try { host.cancel() } catch (_: Exception) { /* Preserve the original failure. */ }
        try { host.close() } catch (_: Exception) { /* Host teardown is terminal. */ }
    }
}

/** The native renderer supplies its exact complete snapshots. This transport has no writer. */
internal class NativeTypeScriptV5BoundPlanner(
    private val scope: V5BoundComparison,
    private val hostFactory: TypeScriptDailyShadowHostFactory,
) {
    suspend fun plan(request: FrozenDailyAggregateExportRequest, input: ExportRenderInput): ExportArtifactPlan {
        if (request.ids.requestId != input.requestId || request.ids.sessionId != input.sessionId) {
            throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        return planFrames(request, input.configurationBytes(), input.renderBatches(), input.semanticResultBytes(),
            input.v5CapturedSemanticInput)
    }

    suspend fun planPreview(
        request: FrozenDailyAggregateExportRequest,
        frames: HealthMdRenderInputAdapter.EncodedInput,
        semantic: ByteArray,
        capture: V5CapturedSemanticInput,
    ): ExportArtifactPlan = planFrames(request, frames.configuration, frames.batches, semantic, capture)

    private suspend fun planFrames(
        request: FrozenDailyAggregateExportRequest,
        configuration: ByteArray,
        batches: List<ByteArray>,
        semantic: ByteArray,
        capture: V5CapturedSemanticInput?,
    ): ExportArtifactPlan =
        runInterruptible(Dispatchers.Default) {
            val batch = batches.singleOrNull()
            val units = request.customization.unitPreference
            val metric = units == UnitPreference.METRIC
            val calendarTimeZone = request.captureContext?.zoneId?.id ?: "UTC"
            val sourceConfiguration = capture?.configurationBytes()
            val sourceBatch = capture?.batchBytes()
            val firstMeasuredSourceBatch = if (metric) 77_733 else 77_736
            val measured = batch != null &&
                (if (metric) scope.admitsMetric(configuration.size, batch.size, semantic.size)
                else scope.admits(configuration.size, batch.size, semantic.size))
            val measuredCapture = sourceConfiguration?.size == 1954 &&
                ((sourceBatch?.size == firstMeasuredSourceBatch && semantic.size == 41_564) ||
                    (sourceBatch?.size == firstMeasuredSourceBatch - 1 && semantic.size == 41_563))
            val customDate = request.customization.dateFormat != DateFormatPreference.ISO8601
            val customPresentation = !request.includeMetadata || !request.groupByCategory || customDate ||
                request.customization.timeFormat != TimeFormatPreference.HOUR_24
            val customFrontmatter = request.customization.frontmatterConfig != FrontmatterConfiguration()
            val customMarkdown = request.customization.markdownTemplate != MarkdownTemplateConfig()
            val customMetrics = request.metricSelection != MetricSelectionState()
            val customPath = request.aggregateSubfolder != "health" || request.baseName != request.data.date.toString()
            val bounded = customPresentation || customFrontmatter || customMarkdown || customMetrics || customPath ||
                calendarTimeZone != "UTC" || !measured || (capture != null && !measuredCapture)
            if (request.formats != scope.formats || batch == null ||
                ((scope.requiresCapture || metric || bounded) && capture == null) ||
                (bounded && (configuration.size !in 1..4_096 || batch.size !in 1..131_072 || semantic.size !in 1..65_536))
            ) {
                throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
            val frames = linkedMapOf("renderConfiguration" to configuration, "renderBatch" to batch, "semanticResult" to semantic)
            val binding = buildJsonObject {
                put("requestId", request.ids.requestId)
                put("sessionId", request.ids.sessionId)
                put("ownerDate", request.data.date.toString())
                put("frameSha256", buildJsonObject { frames.forEach { (key, value) -> put(key, sha256Hex(value)) } })
                put("frameByteLength", buildJsonObject { frames.forEach { (key, value) -> put(key, value.size) } })
            }
            val bindingBytes = binding.toString().encodeToByteArray()
            if (!bounded && bindingBytes.size != 488) {
                throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
            fun parts(bytes: ByteArray): List<ByteArray> = if (bytes.size <= 65_536) listOf(bytes) else
                listOf(bytes.copyOfRange(0, 65_536), bytes.copyOfRange(65_536, bytes.size))

            val host = hostFactory.create()
            var complete = false
            try {
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
                val encoder = Base64.getEncoder()
                fun upload(operation: String, parts: List<ByteArray>) {
                    parts.forEachIndexed { index, chunk ->
                        val accepted = transport.call(operation, "index" to JsonPrimitive(index),
                            chunk = encoder.encodeToString(chunk)).record("nextPart")
                        if (accepted.number("nextPart", parts.size) != index + 1) invalidResponse()
                    }
                }
                val finish = if (bounded) {
                    val rawConfig = requireNotNull(sourceConfiguration)
                    val rawBatch = requireNotNull(sourceBatch)
                    fun identity(bytes: ByteArray) = buildJsonObject {
                        put("byteLength", bytes.size)
                        put("sha256", sha256Hex(bytes))
                    }
                    val descriptor = buildJsonObject {
                        put("units", if (metric) "metric" else "imperial")
                        put("formatMask", scope.formatMask)
                        put("calendarTimeZone", calendarTimeZone)
                        if (customPresentation) put("presentation", buildJsonObject {
                            put("includeMetadata", request.includeMetadata)
                            put("groupByCategory", request.groupByCategory)
                            if (customDate) put("displayDate", request.customization.dateFormat.format(request.data.date))
                        })
                        put("render", binding)
                        put("semanticConfiguration", identity(rawConfig))
                        put("semanticBatch", identity(rawBatch))
                    }.toString().encodeToByteArray()
                    upload("acceptBoundV5SizedPart", listOf(descriptor, rawConfig) + parts(rawBatch) +
                        configuration + parts(batch))
                    "planBoundV5Sized"
                } else {
                    if (sourceConfiguration != null && sourceBatch != null) {
                        val digests = buildJsonObject {
                            put("configuration", sha256Hex(sourceConfiguration))
                            put("batch", sha256Hex(sourceBatch))
                        }.toString().encodeToByteArray()
                        upload("acceptV5CapturedSemanticPart", listOf(digests, sourceConfiguration) + parts(sourceBatch))
                        if (transport.call("produceV5CapturedSemantic") !== JsonNull) invalidResponse()
                    }
                    val render = listOf(bindingBytes, configuration) + parts(batch)
                    upload(scope.uploadFor(units), if (capture == null) render + semantic else render)
                    scope.finishFor(units)
                }
                val result = readPlan(transport.call(finish), request)
                if (transport.call("disposeSession") !== JsonNull) invalidResponse()
                complete = true
                result
            } finally {
                if (!complete) try { host.cancel() } catch (_: Exception) { /* Preserve the original failure. */ }
                try { host.close() } catch (_: Exception) { /* Host teardown is terminal. */ }
            }
        }

    private fun readPlan(raw: JsonElement, request: FrozenDailyAggregateExportRequest): ExportArtifactPlan {
        val result = raw.record("plan", "chunksBase64")
        val plan = result.getValue("plan").record(
            "schema", "artifact_plan_version", "request_id", "session_id", "profile", "items", "total_byte_count",
        )
        if (plan.text("schema") != ExportArtifactPlan.SCHEMA || plan.number("artifact_plan_version", 1) != 1 ||
            plan.text("request_id") != request.ids.requestId || plan.text("session_id") != request.ids.sessionId ||
            plan.text("profile") != request.profile.name
        ) invalidResponse()
        val descriptions = plan["items"] as? JsonArray ?: invalidResponse()
        val payloads = result["chunksBase64"] as? JsonArray ?: invalidResponse()
        val count = scope.formats.size
        if (descriptions.size != count || payloads.size != count) invalidResponse()
        val items = descriptions.zip(payloads).map { (descriptor, payload) ->
            val item = descriptor.record("artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256")
            if (item.text("write_mode") != "overwrite") invalidResponse()
            val count = item.number("byte_count", 16_384)
            val text = (payload as? JsonPrimitive)?.takeIf { it.isString }?.content ?: invalidResponse()
            if (count < 1 || text.length != (count + 2) / 3 * 4) invalidResponse()
            val bytes = try { Base64.getDecoder().decode(text) } catch (_: IllegalArgumentException) { invalidResponse() }
            if (bytes.size != count || Base64.getEncoder().encodeToString(bytes) != text) invalidResponse()
            ExportArtifactPlanItem(item.text("artifact_id"), item.text("relative_path"), item.text("media_type"),
                ExportArtifactWriteMode.overwrite, bytes, sha256 = item.text("sha256"))
        }
        return ExportArtifactPlan(ExportArtifactPlan.SCHEMA, 1u, request.ids.requestId, request.ids.sessionId,
            request.profile, items, plan.number("total_byte_count", count * 16_384).toULong()).also {
            validatePlanShape(it, request)
        }
    }

    private fun JsonElement.record(vararg keys: String): JsonObject =
        (this as? JsonObject)?.takeIf { it.keys == keys.toSet() } ?: invalidResponse()

    private fun JsonObject.text(key: String): String =
        (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content ?: invalidResponse()

    private fun JsonObject.number(key: String, limit: Int): Int =
        (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toIntOrNull()
            ?.takeIf { it in 0..limit } ?: invalidResponse()

    private fun invalidResponse(): Nothing = throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
}
