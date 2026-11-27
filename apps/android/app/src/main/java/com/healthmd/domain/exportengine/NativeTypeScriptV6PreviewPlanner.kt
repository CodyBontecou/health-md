package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.core.HealthMdCoreReadiness
import com.healthmd.data.export.WakeDateJsonDocument
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.registry.WakeDateSummaryUnits
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.typescripthost.DailyShadowMemoryStore
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimeFormatPreference
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Bounded, read-only wake-date preview projection from the captured owner facts. */
internal class NativeTypeScriptV6PreviewPlanner(private val factory: TypeScriptDailyShadowHostFactory) {
    suspend fun plan(
        data: HealthData,
        context: AndroidCaptureContext,
        ids: DailyAggregateExportIds,
        readiness: HealthMdCoreReadiness,
        registry: CoreMetricRegistrySnapshot,
        formats: List<ExportFormat> = listOf(ExportFormat.JSON),
        includeMetadata: Boolean = false,
        timeFormat: TimeFormatPreference = TimeFormatPreference.HOUR_24,
        layout: WakeDateV6PreviewLayout? = null,
    ): ExportArtifactPlan {
        val profile = AndroidExportProfile.android_sleep_v6
        val build = readiness.buildInfo
        check(readiness.isReady && readiness.selfTest.passed && readiness.selfTest.buildInfo == build &&
            build.coreApiVersion == CORE_API_VERSION && build.renderProfileRevision == RENDER_PROFILE_REVISION) {
            "Incompatible wake-date v6 readiness"
        }
        check(registry.profileId == profile.name && registry.publicProfileId == profile.publicProfileId &&
            registry.publicSchema == PUBLIC_SCHEMA && registry.publicSchemaVersion == profile.publicSchemaVersion &&
            registry.registryVersion == profile.contractVersions.registry && registry.registrySha256 == HEALTHMD_SLEEP_REGISTRY_SHA256 &&
            registry.profileRevision == PROFILE_REVISION) { "Incompatible wake-date v6 registry" }
        val outputKeys = if (layout?.frontmatter != null) registry.outputs.map { it.key } else emptyList()
        return renderSummary(data, context, ids, formats, includeMetadata, timeFormat, layout, outputKeys)
    }

    /** The packaged renderer validates the frozen wire contract for this read-only preview. */
    suspend fun planFrozenPreview(
        request: FrozenDailyAggregateExportRequest,
        layout: WakeDateV6PreviewLayout?,
    ): ExportArtifactPlan {
        check(request.profile == AndroidExportProfile.android_sleep_v6 && request.suppliedPin == null)
        check(admitsFrozenPreview(request.data, request.metricSelection, request.detail))
        check(WakeDateSummaryUnits.registrySha256 == HEALTHMD_SLEEP_REGISTRY_SHA256)
        val plan = renderSummary(request.data, checkNotNull(request.captureContext), request.ids,
            request.formats, request.includeMetadata, request.customization.timeFormat, layout, WakeDateSummaryUnits.byOutputKey.keys)
        return if (request.detail.any) AndroidWakeDateSourceProjection.composeSleepPreview(request, plan) else plan
    }

    private suspend fun renderSummary(
        data: HealthData,
        context: AndroidCaptureContext,
        ids: DailyAggregateExportIds,
        formats: List<ExportFormat>,
        includeMetadata: Boolean,
        timeFormat: TimeFormatPreference,
        layout: WakeDateV6PreviewLayout?,
        outputKeys: Collection<String>,
    ): ExportArtifactPlan = runInterruptible(Dispatchers.Default) {
        check(formats.isNotEmpty() && formats == orderedWakeDateSummaryFormats(formats))
        // Native ignores custom template syntax when Markdown is absent. Do not stage unused bytes.
        val template = layout?.markdown?.takeIf { it.style == MarkdownTemplateStyle.CUSTOM && ExportFormat.MARKDOWN in formats }
            ?.customTemplate?.encodeToByteArray(throwOnInvalidSequence = true)
        check(template == null || template.size <= 65536) { "Wake-date v6 template exceeds bound" }
        val jsonOnly = layout == null && !hasExactWakeDateFacts(data) &&
            context.zoneId.id == LEGACY_WAKE_DATE_ZONE && !includeMetadata &&
            formats == listOf(ExportFormat.JSON)
        val operation = when {
            layout != null -> "planWakeDateV6ConfiguredFormats"
            jsonOnly -> "planWakeDateV6Preview"
            else -> "planWakeDateV6SummaryFormats"
        }
        val planControl = """{"version":1,"op":"$operation"}"""
        val maximumResponseBytes = when {
            layout?.frontmatter != null || template != null -> 98304
            layout != null -> 49152
            jsonOnly -> 3072
            else -> 12288
        }
        val request = typedInput(data, context, ids, outputKeys, formats, jsonOnly, includeMetadata, timeFormat, layout, template)
        val host = factory.create()
        var completed = false
        try {
            val bounded = object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val response = host.execute(controlJSON, chunkBase64)
                    if (controlJSON == planControl) {
                        check(response.length <= maximumResponseBytes &&
                            response.encodeToByteArray().size <= maximumResponseBytes) {
                            "Wake-date v6 response exceeds bound"
                        }
                    }
                    return response
                }
            }
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(bounded)
            if (template != null) {
                check(transport.call("stageWakeDateV6MarkdownTemplate", chunk = Base64.getEncoder().encodeToString(template)) === JsonNull) {
                    "Invalid wake-date v6 template staging response"
                }
            }
            val result = transport.call(operation, chunk = Base64.getEncoder().encodeToString(request))
            val plan = readPlan(result, ids, data.date, formats, jsonOnly, layout, transport.takeIf { template != null })
            check(transport.call("disposeSession") === JsonNull) { "Invalid wake-date v6 disposal" }
            completed = true
            plan
        } finally {
            try {
                if (!completed) host.cancel()
            } finally {
                host.close()
            }
        }
    }

    suspend fun planAggregate(
        input: ExportRenderInput,
        request: FrozenDailyAggregateExportRequest,
    ): ExportArtifactPlan = runInterruptible(Dispatchers.Default) {
        check(input.pin.profile == AndroidExportProfile.android_sleep_v6 &&
            input.requestId == request.ids.requestId && input.sessionId == request.ids.sessionId &&
            input.batchCount == 1 && request.formats.isNotEmpty() &&
            request.formats == orderedWakeDateSummaryFormats(request.formats))
        val configuration = input.configurationBytes()
        val batch = input.renderBatches().single()
        check(configuration.size in 1..262_144 && batch.size in 1..65_536) { "Wake-date v6 aggregate exceeds bound" }
        val semanticCapture = input.v6CapturedSemanticInput
        val semanticConfiguration = semanticCapture?.configurationBytes()
        val semanticBatch = semanticCapture?.batchBytes()
        val nativeSemantic = semanticCapture?.let { input.semanticResultBytes() }
        if (semanticConfiguration != null) {
            check(semanticConfiguration.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_CONFIGURATION_BYTES &&
                checkNotNull(semanticBatch).size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES &&
                checkNotNull(nativeSemantic).size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES
            ) { "Wake-date v6 semantic input exceeds bound" }
        }
        val operation = if (semanticCapture == null) "android_v6_aggregate_preview_shadow"
            else "android_v6_aggregate_semantic_preview_shadow"
        renderAggregate(request, operation) { transport ->
            if (semanticConfiguration != null) {
                val descriptor = uploadAggregateSemantic(transport, semanticConfiguration, checkNotNull(semanticBatch))
                val expected = checkNotNull(nativeSemantic)
                if (descriptor.count != expected.size || descriptor.sha256 != sha256Hex(expected)) {
                    throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
                }
            }
            HealthMdRenderInputAdapter.EncodedInput(configuration, listOf(batch))
        }
    }

    /** The candidate's render adapter receives only the same session's verified semantic bytes. */
    suspend fun planCapturedAggregate(
        request: FrozenDailyAggregateExportRequest,
        capture: CapturedSemanticInput,
        prepareRender: (ByteArray) -> HealthMdRenderInputAdapter.EncodedInput,
    ): ExportArtifactPlan {
        check(request.profile == AndroidExportProfile.android_sleep_v6 && request.suppliedPin == null && request.captureContext != null)
        val (plan, semantic) = runInterruptible(Dispatchers.Default) {
            val configuration = capture.configurationBytes()
            val batch = capture.batchBytes()
            check(configuration.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_CONFIGURATION_BYTES &&
                batch.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES) { "Wake-date v6 semantic input exceeds bound" }
            lateinit var result: ByteArray
            val plan = renderAggregate(request, "android_v6_aggregate_preview_candidate") { transport ->
                result = transport.read(uploadAggregateSemantic(transport, configuration, batch))
                prepareRender(result.copyOf())
            }
            plan to result
        }
        return AndroidWakeDateSourceProjection.compose(request, plan, semantic).also { validatePlanShape(it, request) }
    }

    private fun uploadAggregateSemantic(transport: NativeTypeScriptDailyShadowPlanner.Transport,
        configuration: ByteArray, batch: ByteArray): NativeTypeScriptDailyShadowPlanner.Companion.Descriptor {
        check(transport.upload("semantic_configuration", 0, configuration) === JsonNull)
        val descriptor = transport.upload("semantic_batch", 0, batch).closed("byteCountDecimal", "sha256")
        val count = descriptor.text("byteCountDecimal").toIntOrNull()
        val sha = descriptor.text("sha256")
        if (count == null || count !in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES ||
            descriptor.text("byteCountDecimal") != count.toString() || !Regex("[a-f0-9]{64}").matches(sha)) {
            throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
        }
        return NativeTypeScriptDailyShadowPlanner.Companion.Descriptor(count, sha)
    }

    private fun renderAggregate(request: FrozenDailyAggregateExportRequest, operation: String,
        prepare: (NativeTypeScriptDailyShadowPlanner.Transport) -> HealthMdRenderInputAdapter.EncodedInput): ExportArtifactPlan {
        check(request.formats.isNotEmpty() && request.formats == orderedWakeDateSummaryFormats(request.formats))
        val host = factory.create()
        var completed = false
        try {
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
            val opened = transport.call("open", "operation" to JsonPrimitive(operation))
            check(opened.closed("interfaceVersion").count("interfaceVersion") == 1)
            val frames = prepare(transport)
            val batch = frames.batches.single()
            check(frames.configuration.size in 1..262_144 && batch.size in 1..65_536) { "Wake-date v6 aggregate exceeds bound" }
            check(transport.upload("render_configuration", 0, frames.configuration) === JsonNull)
            check(transport.upload("render_batch", 0, batch) === JsonNull)
            val result = transport.call("finishWakeDateV6Aggregate")
            val plan = readPlan(result, request.ids, request.data.date, request.formats,
                jsonOnly = false, layout = wakeDateV6ConfiguredLayout(request), artifactTransport = transport)
            validatePlanShape(plan, request)
            check(transport.call("disposeSession") === JsonNull)
            completed = true
            return plan
        } finally {
            try {
                if (!completed) host.cancel()
            } finally {
                host.close()
            }
        }
    }

    private fun typedInput(
        data: HealthData,
        context: AndroidCaptureContext,
        ids: DailyAggregateExportIds,
        outputKeys: Collection<String>,
        formats: List<ExportFormat>,
        jsonOnly: Boolean,
        includeMetadata: Boolean,
        timeFormat: TimeFormatPreference,
        layout: WakeDateV6PreviewLayout?,
        template: ByteArray?,
    ): ByteArray {
        val profile = AndroidExportProfile.android_sleep_v6
        val contract = profile.contractVersions
        check(isRegisteredWakeDateZone(context.zoneId) && context.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
            context.exportProfileID == profile.publicProfileId && data.date.year in 1..9998) { "Invalid wake-date v6 clock" }
        requireId(ids.requestId)
        requireId(ids.sessionId)
        check(admitsFacts(data)) { "Unsupported wake-date v6 facts" }
        val steps = data.activity.steps
        val sleep = data.sleep
        val exactFacts = hasExactWakeDateFacts(data)
        val useNanoseconds = exactFacts || layout != null
        val clocks = if (exactFacts) WakeDateJsonDocument(context).sleepClocks(data) else null
        val namedTimezone = context.zoneId.id != LEGACY_WAKE_DATE_ZONE
        val legacy = jsonOnly && steps != null && steps > 0 && sleep.totalDuration > Duration.ZERO &&
            sleep.lightSleep > Duration.ZERO && sleep.lightSleep <= sleep.totalDuration &&
            sleep.deepSleep == Duration.ZERO && sleep.remSleep == Duration.ZERO &&
            sleep.awakeTime == Duration.ZERO && sleep.inBedTime == Duration.ZERO

        // Native context owns the zone and date. The remaining literals are the frozen v6 rendering rules.
        val typed = buildJsonObject {
            put("schema", if (jsonOnly) "healthmd.android_v6_wake_date_summary_json_preview"
                else "healthmd.android_v6_wake_date_summary_format_preview")
            put("interface_version", when {
                template != null -> 9
                layout?.frontmatter != null -> 8
                layout != null -> 7
                legacy -> 1
                jsonOnly -> 2
                exactFacts -> 6
                namedTimezone -> 5
                includeMetadata -> 4
                else -> 3
            })
            put("profile", profile.name)
            put("public_schema", PUBLIC_SCHEMA)
            put("public_profile", profile.publicProfileId)
            put("public_schema_version", profile.publicSchemaVersion.toLong())
            put("core_api_version", CORE_API_VERSION.toLong())
            put("semantic_input_version", contract.semanticInput.toLong())
            put("canonical_model_version", contract.canonicalModel.toLong())
            put("render_input_version", contract.renderInput.toLong())
            put("artifact_plan_version", contract.artifactPlan.toLong())
            put("registry_version", contract.registry.toLong())
            put("registry_sha256", HEALTHMD_SLEEP_REGISTRY_SHA256)
            put("profile_revision", PROFILE_REVISION.toLong())
            put("render_profile_revision", RENDER_PROFILE_REVISION.toLong())
            put("calendar_timezone", context.zoneId.id)
            put("timestamp_timezone", "UTC")
            put("sleep_day_attribution", "morning_ends")
            put("sleep_owner_day_rule", "session_end_date")
            put("sleep_interval_clipping", "none")
            put("unit_system", "metric")
            put("request_id", ids.requestId)
            put("session_id", ids.sessionId)
            put("owner_date", data.date.toString())
            val durationUnit = if (useNanoseconds) "nanoseconds" else "seconds"
            put("total_sleep_$durationUnit", sleep.totalDuration.presentAmount(useNanoseconds))
            put("light_sleep_$durationUnit", sleep.lightSleep.presentAmount(useNanoseconds))
            put("steps", steps)
            if (!legacy) {
                put("deep_sleep_$durationUnit", sleep.deepSleep.presentAmount(useNanoseconds))
                put("rem_sleep_$durationUnit", sleep.remSleep.presentAmount(useNanoseconds))
                put("awake_$durationUnit", sleep.awakeTime.presentAmount(useNanoseconds))
                put("in_bed_$durationUnit", sleep.inBedTime.presentAmount(useNanoseconds))
            }
            if (!jsonOnly) put("formats", JsonArray(formats.map { JsonPrimitive(it.renderWireValue()) }))
            if (useNanoseconds || namedTimezone || includeMetadata) put("include_metadata", includeMetadata)
            if (useNanoseconds) {
                put("bedtime", encodeClock(clocks?.first, context, timeFormat))
                put("wake_time", encodeClock(clocks?.second, context, timeFormat))
            }
            if (layout != null) put("layout", buildJsonObject {
                put("directory", layout.directory)
                put("basename", layout.basename)
                put("group_by_category", layout.groupByCategory)
                put("include_summary", layout.markdown.includeSummary)
                put("use_emoji", layout.markdown.useEmoji)
                put("section_header_level", layout.markdown.sectionHeaderLevel)
                put("bullet", layout.markdown.bulletStyle.symbol)
            })
            val frontmatter = layout?.frontmatter
            if (frontmatter != null) put("frontmatter", encodeFrontmatter(frontmatter, outputKeys))
            else if (template != null) put("frontmatter", JsonNull)
            if (template != null) {
                put("markdown_template_bytes", template.size)
                put("markdown_template_sha256", sha256Hex(template))
            }
        }.toString().encodeToByteArray()
        val maximumRequestBytes = when {
            layout?.frontmatter != null || template != null -> 32768
            layout != null -> 10240
            else -> MAXIMUM_BYTES
        }
        check(typed.size <= maximumRequestBytes) { "Wake-date v6 frame exceeds bound" }
        return typed
    }

    private fun encodeFrontmatter(config: FrontmatterConfiguration, outputKeys: Collection<String>): JsonObject {
        return buildJsonObject {
            put("date_key", config.customDateKey.takeIf { config.includeDate })
            put("type_key", config.customTypeKey.takeIf { config.includeType })
            put("type_value", config.customTypeValue)
            put("custom", buildJsonObject { config.customFields.forEach { (key, value) -> put(key, value) } })
            put("placeholders", JsonArray(config.placeholderFields.sorted().map(::JsonPrimitive)))
            put("metric_keys", buildJsonObject {
                for (key in WAKE_DATE_FRONTMATTER_METRICS) {
                    val resolved = config.outputKey(key)
                    put(key, resolved?.takeUnless { it in outputKeys && config.outputKey(it) == null })
                }
            })
        }
    }

    private fun encodeClock(instant: Instant?, context: AndroidCaptureContext, timeFormat: TimeFormatPreference): JsonElement {
        if (instant == null) return JsonNull
        val local = instant.atZone(context.zoneId)
        return buildJsonObject {
            put("local_minute", local.hour * 60 + local.minute)
            put("instant", instant.toString())
            put("display", timeFormat.format(local.toLocalDateTime()))
        }
    }

    private fun requireId(value: String) {
        check(value.isNotEmpty() && value.length <= 128 &&
            value.none { it.isISOControl() || it in "/\\{}" }) { "Invalid wake-date v6 identity" }
        val encoder = StandardCharsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
        check(encoder.encode(CharBuffer.wrap(value)).remaining() <= 128) { "Wake-date v6 identity exceeds bound" }
    }

    private fun readPlan(
        result: JsonElement,
        ids: DailyAggregateExportIds,
        date: LocalDate,
        formats: List<ExportFormat>,
        jsonOnly: Boolean,
        layout: WakeDateV6PreviewLayout?,
        artifactTransport: NativeTypeScriptDailyShadowPlanner.Transport?,
    ): ExportArtifactPlan {
        val response = if (artifactTransport != null) result.closed("plan")
            else result.closed("plan", if (jsonOnly) "chunkBase64" else "chunksBase64")
        val plan = response.getValue("plan").closed(
            "schema", "artifact_plan_version", "request_id", "session_id", "profile", "items", "total_byte_count",
        )
        val profile = AndroidExportProfile.android_sleep_v6
        check(plan.text("schema") == ExportArtifactPlan.SCHEMA && plan.count("artifact_plan_version") == 2 &&
            plan.text("request_id") == ids.requestId && plan.text("session_id") == ids.sessionId &&
            plan.text("profile") == profile.name) { "Invalid wake-date v6 plan identity" }
        val items = plan.getValue("items") as? JsonArray ?: error("Invalid wake-date v6 items")
        val chunks = if (artifactTransport != null) null else if (jsonOnly) listOf(response.text("chunkBase64")) else {
            val data = response.getValue("chunksBase64") as? JsonArray ?: error("Invalid wake-date v6 chunks")
            data.map {
                check(it is JsonPrimitive && it.isString) { "Invalid wake-date v6 chunk" }
                it.content
            }
        }
        check(items.size == formats.size && (chunks == null || chunks.size == formats.size)) { "Invalid wake-date v6 artifact count" }
        val maximumArtifactBytes = when {
            artifactTransport != null -> DailyShadowMemoryStore.MAX_ARTIFACT_BYTES.toInt()
            layout?.frontmatter != null -> 16384
            else -> MAXIMUM_BYTES
        }
        val artifacts = formats.mapIndexed { index, format ->
            val path = wakeDateSummaryPreviewPath(date, formats, format, layout)
            val media = format.artifactMediaType()
            val item = items[index].closed("artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256")
            check(item.text("relative_path") == path && item.text("media_type") == media &&
                item.text("write_mode") == "overwrite") { "Invalid wake-date v6 artifact metadata" }
            val byteCount = item.count("byte_count")
            val sha256 = item.text("sha256")
            check(byteCount in 1..maximumArtifactBytes) { "Invalid wake-date v6 artifact bound" }
            val content = if (artifactTransport != null) {
                artifactTransport.read(NativeTypeScriptDailyShadowPlanner.Companion.Descriptor(byteCount, sha256), index)
            } else {
                val chunk = checkNotNull(chunks)[index]
                check(chunk.length == (byteCount + 2) / 3 * 4) { "Invalid wake-date v6 artifact bound" }
                Base64.getDecoder().decode(chunk).also {
                    check(it.size == byteCount && Base64.getEncoder().encodeToString(it) == chunk) {
                        "Invalid wake-date v6 artifact encoding"
                    }
                }
            }
            ExportArtifactPlanItem(item.text("artifact_id"), path, media,
                ExportArtifactWriteMode.overwrite, content, sha256 = sha256)
        }
        val total = plan.count("total_byte_count")
        check(total in 1..(maximumArtifactBytes * formats.size)) { "Invalid wake-date v6 total" }
        return ExportArtifactPlan(ExportArtifactPlan.SCHEMA, 2u, ids.requestId, ids.sessionId, profile,
            artifacts, total.toULong())
    }

    private fun JsonElement.closed(vararg keys: String): JsonObject {
        val value = this as? JsonObject ?: error("Invalid wake-date v6 object")
        check(value.keys == keys.toSet()) { "Invalid wake-date v6 fields" }
        return value
    }

    private fun JsonObject.text(key: String): String {
        val value = getValue(key) as? JsonPrimitive ?: error("Invalid wake-date v6 string")
        check(value.isString) { "Invalid wake-date v6 string" }
        return value.content
    }

    private fun JsonObject.count(key: String): Int {
        val value = getValue(key) as? JsonPrimitive ?: error("Invalid wake-date v6 count")
        val count = value.content.toIntOrNull()
        check(!value.isString && count != null && value.content == count.toString()) { "Invalid wake-date v6 count" }
        return count
    }

    companion object {
        private const val PUBLIC_SCHEMA = "healthmd.health_data"
        private const val CORE_API_VERSION = 4u
        private const val PROFILE_REVISION = 1u
        private const val RENDER_PROFILE_REVISION = 2u

        fun admitsFrozenPreview(data: HealthData, selection: MetricSelectionState, detail: ExportDetailSelection): Boolean {
            if (!hasExactWakeDateFacts(data)) return !detail.any
            val sleep = data.sleep
            // The frozen registry binds both clocks to Sleep Total and In Bed.
            if (sleep.sessions.size != 1 || sleep.sessionStart == null || sleep.sessionEnd == null ||
                !(selection.isEnabled("sleep_total") || selection.isEnabled("sleep_in_bed"))) return false
            if (!detail.any) return sleep.stages.isEmpty()
            if (!detail.sleepSessions || detail.copy(sleepSessions = false, sleepStages = false, sleepSessionList = false) !=
                ExportDetailSelection.SUMMARY || (!detail.sleepStages && sleep.stages.isNotEmpty()) ||
                sleep.stages.size > MAXIMUM_PREVIEW_SLEEP_STAGES) return false
            val identities = HealthMdSemanticInputAdapter.sleepStageSourceIdentities(sleep.stages, distinguishChildren = true)
            return identities.size == identities.toSet().size
        }

        fun admitsFacts(data: HealthData): Boolean {
            val steps = data.activity.steps
            val sleep = data.sleep
            val durations = wakeDateDurations(data)
            val exactIntervals = sleep.stages.isNotEmpty() || sleep.sessions.isNotEmpty()
            return (steps == null || steps >= 0) &&
                (steps != null || durations.any { it > Duration.ZERO } || exactIntervals) &&
                durations.all { it in Duration.ZERO..(48 * 3600L).seconds } &&
                (exactIntervals || (sleep.sessionStart == null && sleep.sessionEnd == null)) &&
                data == HealthData(data.date, sleep = sleep, activity = ActivityData(steps = steps))
        }

        private fun Duration.presentAmount(exact: Boolean): Long? = when {
            this == Duration.ZERO -> null
            exact -> inWholeNanoseconds
            else -> inWholeSeconds
        }


        private const val MAXIMUM_BYTES = 2048
        private const val MAXIMUM_PREVIEW_SLEEP_STAGES = 4096
    }
}

internal const val WAKE_DATE_V6_AGGREGATE_SEMANTIC_CONFIGURATION_BYTES = 4_096
internal const val WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES = 65_536
private const val LEGACY_WAKE_DATE_ZONE = "America/Los_Angeles"
private val WAKE_DATE_FRONTMATTER_METRICS = listOf("sleep_total_hours", "sleep_deep_hours", "sleep_rem_hours",
    "sleep_light_hours", "sleep_awake_hours", "sleep_in_bed_hours", "sleep_bedtime", "sleep_wake", "steps")

internal fun hasExactWakeDateFacts(data: HealthData): Boolean =
    data.sleep.sessions.isNotEmpty() || data.sleep.stages.isNotEmpty() ||
        wakeDateDurations(data).any { it != it.inWholeSeconds.seconds }

private fun wakeDateDurations(data: HealthData): List<Duration> = with(data.sleep) {
    listOf(totalDuration, deepSleep, remSleep, lightSleep, awakeTime, inBedTime)
}

internal fun isRegisteredWakeDateZone(zone: ZoneId): Boolean =
    zone.id.length <= 64 && zone.id in ZoneId.getAvailableZoneIds()

internal fun orderedWakeDateSummaryFormats(formats: Collection<ExportFormat>): List<ExportFormat> =
    ExportFormat.entries.filter { it in formats }

internal data class WakeDateV6PreviewLayout(
    val directory: String,
    val basename: String,
    val groupByCategory: Boolean,
    val markdown: MarkdownTemplateConfig,
    val frontmatter: FrontmatterConfiguration?,
)

internal fun wakeDateV6ConfiguredLayout(request: FrozenDailyAggregateExportRequest): WakeDateV6PreviewLayout? {
    val markdown = request.customization.markdownTemplate
    val frontmatter = request.customization.frontmatterConfig.takeUnless { it == FrontmatterConfiguration() }
    if (request.aggregateSubfolder == "health" && request.baseName == request.data.date.toString() &&
        request.groupByCategory && markdown == MarkdownTemplateConfig() && frontmatter == null) return null
    return WakeDateV6PreviewLayout(request.aggregateSubfolder.orEmpty(), request.baseName, request.groupByCategory,
        markdown, frontmatter)
}

internal fun wakeDateSummaryPreviewPath(
    date: LocalDate, formats: List<ExportFormat>, format: ExportFormat, layout: WakeDateV6PreviewLayout? = null,
): String {
    val basesSuffix = if (format == ExportFormat.OBSIDIAN_BASES && ExportFormat.MARKDOWN in formats) "-bases" else ""
    val directory = layout?.directory ?: "health"
    val filename = "${layout?.basename ?: date}$basesSuffix.${format.fileExtension}"
    return if (directory.isEmpty()) filename else "$directory/$filename"
}
