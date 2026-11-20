package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.typescripthost.DailyShadowResponseValidator
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.*

/** Explicit construction only; no default export route, destination, SDK or persisted engine pin. */
fun nativeTypeScriptDailyShadowHostFactory(context: Context): TypeScriptDailyShadowHostFactory {
    val applicationContext = context.applicationContext
    return TypeScriptDailyShadowHostFactory {
        val host = HealthMdDailyShadowHost(applicationContext)
        object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String = host.execute(controlJSON, chunkBase64)
            override fun cancel() = host.cancel()
            override fun close() = host.close()
        }
    }
}

/** Candidate only: one already-captured frozen-v4 owner day, explicit native clock/registry authority. */
class NativeTypeScriptDailyShadowPlanner(
    private val registryProvider: TypeScriptDailyShadowRegistryProvider,
    private val hostFactory: TypeScriptDailyShadowHostFactory,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
) : DailyAggregateTypeScriptCandidatePlanner {
    override suspend fun plan(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan =
        planOperation(request, ShadowOperation.OVERWRITE)

    /** Explicit APPEND observation only; this plan never writes or merges a destination. */
    internal suspend fun planAppend(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan =
        planOperation(request, ShadowOperation.APPEND)

    /** Direct protocol UPDATE only; folder/cloud Bases policies are independent. */
    internal suspend fun planDirectUpdate(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan =
        planOperation(request, ShadowOperation.DIRECT_UPDATE)

    /** One optional already-rendered native weight entry; no re-export or YAML interpretation. */
    internal suspend fun planWeightEntry(request: FrozenDailyAggregateExportRequest, entry: NativeWeightEntryShadow?): ExportArtifactPlan =
        planOperation(request, ShadowOperation.WEIGHT_ENTRY, entry)

    private enum class ShadowOperation(val controllerName: String, val configurationWriteMode: String) {
        OVERWRITE("android_frozen_v4_daily_overwrite_shadow", "overwrite"),
        APPEND("android_frozen_v4_daily_append_shadow", "append"),
        DIRECT_UPDATE("android_frozen_v4_daily_direct_update_shadow", "update"),
        WEIGHT_ENTRY("android_frozen_v4_weight_entry_overwrite_shadow", "overwrite");

        fun artifactMode(format: ExportFormat): ExportArtifactWriteMode = when (this) {
            OVERWRITE, WEIGHT_ENTRY -> ExportArtifactWriteMode.overwrite
            APPEND -> ExportArtifactWriteMode.append
            DIRECT_UPDATE -> if (format == ExportFormat.MARKDOWN) ExportArtifactWriteMode.markdown_merge
                else ExportArtifactWriteMode.overwrite
        }
    }

    private suspend fun planOperation(
        request: FrozenDailyAggregateExportRequest,
        operation: ShadowOperation,
        entry: NativeWeightEntryShadow? = null,
    ): ExportArtifactPlan =
        runInterruptible(dispatcher) {
            if (operation != ShadowOperation.OVERWRITE && request.mode != ExportEngineMode.shadow) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
            admit(request, operation)
            if (operation == ShadowOperation.WEIGHT_ENTRY) admitWeightEntry(request, entry)
            var client: TypeScriptDailyShadowHostClient? = null
            var completed = false
            try {
                val registry = registryProvider.snapshot(request)
                authority(registry)
                val zone = request.captureContext!!.zoneId.id
                val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
                    sessionId = request.ids.sessionId,
                    profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    selection = request.metricSelection, registry = registry,
                    calendarTimeZone = zone, retainPlatformExtensions = false, captureContext = request.captureContext,
                )
                val batches = HealthMdSemanticInputAdapter.boundedBatches(
                    sessionId = request.ids.sessionId,
                    profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    healthData = listOf(request.data), registry = registry,
                    converter = request.customization.unitConverter, calendarTimeZone = zone,
                    timeFormat = request.customization.timeFormat,
                    includeLegacyAndroidAliases = request.customization.includeLegacyAndroidAliases,
                    includeAndroidNativeFields = request.customization.includeAndroidNativeFields,
                    captureContext = request.captureContext,
                ).map { it.bytes }
                client = hostFactory.create()
                val transport = Transport(client)
                val opened = transport.call("open", "operation" to JsonPrimitive(operation.controllerName)).obj("interfaceVersion")
                exactNumber(opened.getValue("interfaceVersion"), 1)
                transport.upload("semantic_configuration", 0, configuration).mustBeNull()
                var lastDescriptor: Descriptor? = null
                batches.forEachIndexed { index, bytes ->
                    val progress = transport.upload("semantic_batch", index, bytes).obj("state", "nextBatchIndex", "result")
                    if (progress.text("state") != if (index == batches.lastIndex) "completed" else "processing") invalid()
                    exactNumber(progress.getValue("nextBatchIndex"), index + 1)
                    lastDescriptor = descriptor(progress.getValue("result"), SEMANTIC_BYTES)
                }
                val semanticDescriptor = descriptor(transport.call("semanticDescriptor"), SEMANTIC_BYTES)
                if (lastDescriptor == null || lastDescriptor != semanticDescriptor) invalid()
                val semantic = transport.read(semanticDescriptor)
                val semanticText = strictText(semantic)
                try { DailyShadowResponseValidator.validateJson(semanticText, SEMANTIC_BYTES) }
                catch (_: DailyShadowResponseValidator.Failure) { invalid() }
                val semanticRoot = Json.parseToJsonElement(semanticText) as? JsonObject ?: invalid()
                if (semanticRoot.text("schema") != "healthmd.semantic_result" || semanticRoot.text("state") != "completed" ||
                    semanticRoot.text("profile") != request.profile.name || semanticRoot.text("session_id") != request.ids.sessionId ||
                    semanticRoot.text("registry_sha256") != registry.registrySha256) invalid()
                exactNumber(semanticRoot.getValue("core_api_version"), 3)
                exactNumber(semanticRoot.getValue("canonical_model_version"), 1)
                exactNumber(semanticRoot.getValue("semantic_input_version"), 1)
                exactNumber(semanticRoot.getValue("profile_revision"), 1)
                exactNumber(semanticRoot.getValue("next_batch_index"), batches.size)
                val days = semanticRoot["days"] as? JsonArray ?: invalid()
                if (days.size != 1 || (days.single() as? JsonObject)?.text("owner_date") != request.data.date.toString()) invalid()
                // The handoff is this session's own verified TS result, never an external fixture/result.
                authority(registry)
                val render = renderInput(request, registry, zone, semantic, operation.configurationWriteMode, entry)
                transport.upload("render_configuration", 0, render.configuration).mustBeNull()
                render.batches.forEachIndexed { index, bytes ->
                    val accepted = transport.upload("render_batch", index, bytes).obj("nextBatchIndex", "finalBatchAccepted")
                    exactNumber(accepted.getValue("nextBatchIndex"), index + 1)
                    if (accepted.boolean("finalBatchAccepted") != (index == render.batches.lastIndex)) invalid()
                }
                val header = transport.call("finishPlan").metadata(2048,"schema", "artifactPlanVersion", "requestId", "sessionId", "profile", "artifactCount", "totalByteCountDecimal")
                if (header.text("schema") != ExportArtifactPlan.SCHEMA || header.text("requestId") != request.ids.requestId ||
                    header.text("sessionId") != request.ids.sessionId || header.text("profile") != request.profile.name) invalidPlan()
                exactNumber(header.getValue("artifactPlanVersion"), 1)
                val expectedFormats = request.formats + if (entry == null) emptyList() else listOf(ExportFormat.MARKDOWN)
                exactNumber(header.getValue("artifactCount"), expectedFormats.size)
                val total = decimal(header.text("totalByteCountDecimal"), TOTAL_ARTIFACT_BYTES)
                val items = expectedFormats.mapIndexed { index, format ->
                    val metadata = transport.call("artifactDescriptor", "index" to JsonPrimitive(index)).metadata(9216,
                        "artifactId", "relativePath", "mediaType", "writeMode", "byteCountDecimal", "sha256",
                    )
                    val isEntry = entry != null && index == request.formats.size
                    val path = if (isEntry) requireNotNull(entry).relativePath else request.relativePath(format)
                    val media = mediaType(format)
                    val writeMode = operation.artifactMode(format)
                    if (metadata.text("relativePath") != path || metadata.text("mediaType") != media || metadata.text("writeMode") != writeMode.name) invalidPlan()
                    val descriptor = Descriptor(decimal(metadata.text("byteCountDecimal"), ARTIFACT_BYTES), digest(metadata.text("sha256")))
                    val content = transport.read(descriptor, index)
                    strictText(content)
                    if (isEntry && !content.contentEquals(requireNotNull(entry).content)) invalidPlan()
                    ExportArtifactPlanItem(
                        artifactId = metadata.text("artifactId"), relativePath = path, mediaType = media,
                        writeMode = writeMode, content = content,
                        byteCount = descriptor.count.toULong(), sha256 = descriptor.sha256,
                    )
                }
                val plan = ExportArtifactPlan(
                    schema = ExportArtifactPlan.SCHEMA, artifactPlanVersion = 1u,
                    requestId = request.ids.requestId, sessionId = request.ids.sessionId,
                    profile = request.profile, items = items, totalByteCount = total.toULong(),
                )
                transport.call("disposeSession").mustBeNull()
                completed = true
                plan
            } catch (error: Exception) {
                preserveInterruption(error)
                when (error) {
                    is TypeScriptDailyShadowException -> throw error
                    is ExportArtifactPlanValidationException -> invalidPlan()
                    else -> failure(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                }
            } finally {
                val owned = client
                if (owned != null) {
                    if (!completed) try { owned.cancel() } catch (_: Exception) { /* fixed failure retained */ }
                    try { owned.close() } catch (_: Exception) { /* no payload or provider diagnostics */ }
                }
            }
        }

    internal class Transport(private val client: TypeScriptDailyShadowHostClient) {
        fun call(op: String, vararg fields: Pair<String, JsonElement>, chunk: String = ""): JsonElement {
            val control = JsonObject(linkedMapOf("version" to JsonPrimitive(1), "op" to JsonPrimitive(op), *fields)).toString()
            if (strictBytes(control).size > 1024) failure(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
            val response = try { client.execute(control, chunk) }
            catch (error: Exception) {
                preserveInterruption(error)
                failure(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
            }
            try { DailyShadowResponseValidator.validate(response) }
            catch (_: DailyShadowResponseValidator.Failure) { invalid() }
            val envelope = Json.parseToJsonElement(response).jsonObject
            if (!envelope.boolean("ok")) {
                val error = envelope.getValue("error").obj("stage", "code", "message")
                if (error.text("stage") == "host" && error.text("code") == "host_scope_unsupported") {
                    failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
                }
                if (error.text("stage") == "host" && error.text("code") in setOf("host_unavailable", "host_disposed")) {
                    failure(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                }
                if (error.text("stage") == "host" && error.text("code") == "host_output_invalid") invalid()
                failure(TypeScriptDailyShadowFailureReason.DOMAIN_REJECTED)
            }
            return envelope.getValue("result")
        }
        fun upload(kind: String, ordinal: Int, bytes: ByteArray): JsonElement {
            val maximum = when (kind) { "semantic_configuration", "render_configuration" -> 262144; "semantic_batch" -> 1048576; else -> 2097152 }
            if (bytes.size > maximum) failure(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
            val begun = call("beginInput", "kind" to JsonPrimitive(kind), "ordinalDecimal" to JsonPrimitive(ordinal.toString()),
                "byteCountDecimal" to JsonPrimitive(bytes.size.toString()), "sha256" to JsonPrimitive(sha256Hex(bytes))).obj("upload", "acceptedOffsetDecimal")
            val upload = begun.text("upload")
            if (!Regex("[a-f0-9]{64}").matches(upload) || begun.text("acceptedOffsetDecimal") != "0") invalid()
            var offset = 0
            while (offset < bytes.size) {
                val count = minOf(CHUNK_BYTES, bytes.size - offset)
                val appended = call("appendInput", "upload" to JsonPrimitive(upload), "offsetDecimal" to JsonPrimitive(offset.toString()),
                    chunk = Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, offset + count))).obj("acceptedOffsetDecimal")
                offset += count
                if (appended.text("acceptedOffsetDecimal") != offset.toString()) invalid()
            }
            return call("commitInput", "upload" to JsonPrimitive(upload))
        }
        fun read(descriptor: Descriptor, artifact: Int? = null): ByteArray {
            val bytes = ByteArray(descriptor.count)
            var offset = 0
            while (offset < bytes.size) {
                val count = minOf(CHUNK_BYTES, bytes.size - offset)
                val fields = mutableListOf("offsetDecimal" to JsonPrimitive(offset.toString()), "maximumBytes" to JsonPrimitive(count))
                if (artifact != null) fields += "index" to JsonPrimitive(artifact)
                val response = call(if (artifact == null) "readSemanticResult" else "readArtifact", *fields.toTypedArray()).obj("offsetDecimal", "chunkBase64")
                if (response.text("offsetDecimal") != offset.toString()) invalid()
                val chunk = decodeChunk(response.text("chunkBase64"))
                if (chunk.size != count) invalid()
                chunk.copyInto(bytes, offset); offset += count
            }
            if (sha256Hex(bytes) != descriptor.sha256) invalid()
            return bytes
        }
    }

    private fun renderInput(request: FrozenDailyAggregateExportRequest, registry: CoreMetricRegistrySnapshot, zone: String, semantic: ByteArray, configurationWriteMode: String, entry: NativeWeightEntryShadow? = null): HealthMdRenderInputAdapter.EncodedInput {
        val markdown = request.customization.markdownTemplate
        val frontmatter = request.customization.frontmatterConfig
        return HealthMdRenderInputAdapter.encode(
            semanticResult = semantic, registry = registry, calendarTimeZone = zone,
            options = HealthMdRenderInputAdapter.Options(
                requestId = request.ids.requestId, formats = request.formats.map(::wireFormat), renderProfileRevision = 2u,
                unitSystem = if (request.customization.unitPreference == UnitPreference.METRIC) "metric" else "imperial",
                includeMetadata = request.includeMetadata, groupByCategory = request.groupByCategory,
                includePlatformExtensions = false, includeGranularData = request.includeGranularData, detail = request.detail,
                rawCaptureStatus = "not_requested", writeMode = configurationWriteMode,
                useEmoji = markdown.useEmoji, sectionHeaderLevel = markdown.sectionHeaderLevel, bullet = markdown.bulletStyle.symbol,
                includeSummary = markdown.includeSummary,
                customTemplate = markdown.customTemplate.takeIf { markdown.style == MarkdownTemplateStyle.CUSTOM },
                includeDate = frontmatter.includeDate, dateKey = frontmatter.customDateKey,
                includeType = frontmatter.includeType, typeKey = frontmatter.customTypeKey, typeValue = frontmatter.customTypeValue,
                customFrontmatter = frontmatter.customFields, placeholderFrontmatter = frontmatter.placeholderFields,
                baseDirectory = request.aggregateSubfolder.orEmpty(), filenameTemplate = request.baseName,
            ),
            presentationByOwnerDate = mapOf(request.data.date.toString() to request.data),
            presentationCustomization = request.customization, captureContext = request.captureContext,
            individualEntriesByOwnerDate = if (entry == null) emptyMap() else mapOf(request.data.date.toString() to listOf(
                buildJsonObject {
                    put("entry_id", "native-weight-" + request.data.date.toString())
                    put("output_keys", JsonArray(listOf(JsonPrimitive("weight_kg"))))
                    put("relative_path", entry.relativePath); put("title", "Weight")
                    put("frontmatter", buildJsonObject { }); put("body_lines", JsonArray(emptyList()))
                    put("ordinal", 0)
                    val document = strictText(entry.content)
                    val trailing = document.endsWith('\n')
                    val lines = (if (trailing) document.dropLast(1) else document).split('\n')
                    put("document", buildJsonObject {
                        put("lines", JsonArray(lines.map(::JsonPrimitive))); put("trailing_newline", trailing)
                    })
                }
            )),
        )
    }

    companion object {
        private const val CHUNK_BYTES = 65536
        private const val SEMANTIC_BYTES = 33554432
        private const val ARTIFACT_BYTES = 8388608
        private const val TOTAL_ARTIFACT_BYTES = 33554432
        internal data class Descriptor(val count: Int, val sha256: String)
        // runInterruptible must see the interruption even when a native wrapper converted it
        // to its fixed HostException while retaining the worker thread's interrupted flag.
        private fun preserveInterruption(error: Exception) {
            if (error is CancellationException || error is InterruptedException) throw error
            if (Thread.currentThread().isInterrupted) throw InterruptedException("shadow operation interrupted")
        }
        private fun failure(reason: TypeScriptDailyShadowFailureReason): Nothing = throw TypeScriptDailyShadowException(reason)
        private fun invalid(): Nothing = failure(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
        private fun invalidPlan(): Nothing = failure(TypeScriptDailyShadowFailureReason.INVALID_PLAN)
        internal fun admitsLocalOverwriteDetail(request: FrozenDailyAggregateExportRequest): Boolean =
            isSummaryOnly(request) || admitsLegacyLocalDetail(request)

        private fun isSummaryOnly(request: FrozenDailyAggregateExportRequest): Boolean =
            !request.includeGranularData && !request.detail.any &&
                !request.detail.sleepSessionList && !request.detail.analyticalExpansion

        private val groupedDetailFormats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)

        /** Historical uniform detail rendered from native presentation for these local formats. */
        private fun admitsLegacyLocalDetail(request: FrozenDailyAggregateExportRequest): Boolean {
            if (request.detail.analyticalExpansion) return false
            val zone = request.captureContext?.zoneId?.id
            if (zone == "Europe/Berlin") return admitsBerlinSleepDetail(request)
            if (request.groupedGranularFormatSubsetForegroundCandidate) {
                val formats = request.formats
                val usesDefaultSettings = request.usesDefaultFlatGroupedGranular ||
                    (!request.includeMetadata && request.usesDefaultFlatGroupedGranularBasesWithoutMetadata &&
                        formats.singleOrNull() == ExportFormat.OBSIDIAN_BASES) ||
                    (!request.includeMetadata && request.usesDefaultFlatGroupedGranularSubsetWithoutMetadata &&
                        QualifiedForegroundTypeScriptShadow.admitsAdditionalMetadataOffGroupedGranularFormats(formats))
                return zone == "UTC" && usesDefaultSettings &&
                    formats.isNotEmpty() && formats.size < groupedDetailFormats.size &&
                    formats == groupedDetailFormats.filter(formats::contains) &&
                    request.includeGranularData && request.detail == ExportDetailSelection.UNIFORM_DETAILED
            }
            val data = request.data
            if (request.formats != groupedDetailFormats) return admitsLegacyStepSampleDetail(
                data, request.formats, request.detail, request.includeGranularData, zone,
                request.metricSelection.isEnabled("steps"),
            )
            if (zone != "UTC" || !request.includeGranularData || !request.detail.isUniformDetailed ||
                request.detail.sleepSessionList) return false
            return data.workouts.isNotEmpty() || data.sleep.stages.isNotEmpty() ||
                data.heart.samples.isNotEmpty() ||
                data.heart.hrvSamples.isNotEmpty() || data.vitals.bloodOxygenSamples.isNotEmpty() ||
                data.vitals.bloodGlucoseSamples.isNotEmpty() || data.vitals.respiratoryRateSamples.isNotEmpty()
        }

        /** One plain step sample in the historical UTC JSON presentation. */
        internal fun admitsLegacyStepSampleDetail(
            data: HealthData,
            formats: Collection<ExportFormat>,
            detail: ExportDetailSelection,
            includeGranularData: Boolean,
            timeZone: String?,
            includesSteps: Boolean,
        ): Boolean {
            if (timeZone != "UTC" || !includeGranularData || !detail.isUniformDetailed ||
                detail.sleepSessionList || detail.analyticalExpansion ||
                formats.singleOrNull() != ExportFormat.JSON || !includesSteps) return false
            val steps = data.activity.steps ?: return false
            val sample = data.activity.stepSamples.singleOrNull() ?: return false
            if (steps < 0 || sample.value < 0 || sample.value != sample.value.toInt().toDouble() ||
                sample.time.toLocalDate() != data.date || sample != TimestampedSample(sample.time, sample.value)) return false
            return data == HealthData(data.date, activity = ActivityData(steps = steps, stepSamples = listOf(sample)))
        }

        private fun admitsBerlinSleepDetail(request: FrozenDailyAggregateExportRequest): Boolean {
            if (request.data.sleep.sessions.isEmpty()) return false
            val formats = when (request.detail) {
                ExportDetailSelection(sleepSessions = true, sleepStages = true, sleepSessionList = true) ->
                    groupedDetailFormats
                ExportDetailSelection.UNIFORM_DETAILED.copy(heart = false) -> listOf(ExportFormat.JSON, ExportFormat.CSV)
                ExportDetailSelection(sleepSessions = true, sleepSessionList = true) ->
                    listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES)
                ExportDetailSelection.UNIFORM_DETAILED -> listOf(ExportFormat.JSON)
                else -> return false
            }
            return request.formats == formats
        }

        private fun admit(request: FrozenDailyAggregateExportRequest, operation: ShadowOperation) {
            val context = request.captureContext
            val supportedDetail = when (operation) {
                ShadowOperation.OVERWRITE -> admitsLocalOverwriteDetail(request)
                ShadowOperation.APPEND -> isSummaryOnly(request) || admitsLegacyStepSampleDetail(
                    request.data, request.formats, request.detail, request.includeGranularData, context?.zoneId?.id,
                    request.metricSelection.isEnabled("steps"),
                )
                else -> isSummaryOnly(request)
            }
            if (request.profile != AndroidExportProfile.android_frozen_v4 || request.suppliedPin != null || context == null ||
                context.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || context.exportProfileID != request.profile.publicProfileId ||
                !supportedDetail ||
                request.formats.isEmpty() || request.formats != request.formats.distinct().sortedBy(ExportFormat::ordinal)) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
        }
        private fun admitWeightEntry(request: FrozenDailyAggregateExportRequest, entry: NativeWeightEntryShadow?) {
            if (request.captureContext?.zoneId?.id != "UTC" || request.formats != listOf(ExportFormat.JSON) ||
                request.customization.compatibilitySchemaProfile != com.healthmd.domain.model.CompatibilitySchemaProfile.IOS_V4_FROZEN ||
                request.customization.unitPreference != UnitPreference.METRIC || (entry != null) != (request.data.body.weight != null)) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
            if (entry != null) {
                if (entry.relativePath != "entries/body/weight-${request.data.date}-00-00.md" || entry.content.size > ARTIFACT_BYTES) {
                    failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
                }
                val text = strictText(entry.content)
                if (!text.endsWith('\n') || '\r' in text) failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
        }
        private fun authority(registry: CoreMetricRegistrySnapshot) {
            if (registry.profileId != "android_frozen_v4" || registry.publicProfileId != "android-frozen-v4" ||
                registry.publicSchema != ExportEnginePin.PUBLIC_SCHEMA || registry.publicSchemaVersion != 4u ||
                registry.profileRevision != 1u || registry.registryVersion != 1u || registry.registrySha256 != HEALTHMD_CORE_REGISTRY_SHA256) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
        }
        private fun JsonElement.obj(vararg keys: String): JsonObject {
            val value = this as? JsonObject ?: invalid()
            if (value.keys != keys.toSet()) invalid()
            return value
        }
        private fun JsonElement.metadata(maximum: Int, vararg keys: String): JsonObject {
            val value = obj(*keys)
            if (strictBytes(value.toString()).size > maximum) invalid()
            return value
        }
        private fun JsonElement.mustBeNull() { if (this !== JsonNull) invalid() }
        private fun JsonObject.text(key: String): String {
            val value = get(key) as? JsonPrimitive ?: invalid()
            if (!value.isString) invalid()
            return value.content
        }
        private fun JsonObject.boolean(key: String): Boolean {
            val value = get(key) as? JsonPrimitive ?: invalid()
            if (value.isString) invalid()
            return value.booleanOrNull ?: invalid()
        }
        private fun exactNumber(value: JsonElement, expected: Int) {
            if (value !is JsonPrimitive || value.isString || value.content != expected.toString()) invalid()
        }
        private fun decimal(value: String, maximum: Int): Int {
            if (!Regex("0|[1-9][0-9]{0,19}").matches(value)) invalid()
            val parsed = value.toULongOrNull() ?: invalid()
            if (parsed > maximum.toULong()) invalid()
            return parsed.toInt()
        }
        private fun digest(value: String): String { if (!Regex("[a-f0-9]{64}").matches(value)) invalid(); return value }
        private fun descriptor(value: JsonElement, maximum: Int): Descriptor {
            val objectValue = value.metadata(8192, "byteCountDecimal", "sha256")
            return Descriptor(decimal(objectValue.text("byteCountDecimal"), maximum), digest(objectValue.text("sha256")))
        }
        private fun strictBytes(value: String): ByteArray = try {
            val encoded = StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value))
            ByteArray(encoded.remaining()).also { encoded.get(it) }
        } catch (_: Exception) { invalid() }
        private fun strictText(bytes: ByteArray): String = try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: Exception) { invalid() }
        private fun decodeChunk(value: String): ByteArray {
            if (value.length > 87384 || value.length % 4 != 0) invalid()
            val padding = if (value.endsWith("==")) 2 else if (value.endsWith("=")) 1 else 0
            value.forEachIndexed { index, character ->
                if (index >= value.length - padding) { if (character != '=') invalid() }
                else if (character !in 'A'..'Z' && character !in 'a'..'z' && character !in '0'..'9' && character != '+' && character != '/') invalid()
            }
            if (value.length / 4 * 3 - padding > CHUNK_BYTES) invalid()
            val bytes = try { Base64.getDecoder().decode(value) } catch (_: IllegalArgumentException) { invalid() }
            if (Base64.getEncoder().encodeToString(bytes) != value) invalid()
            return bytes
        }
        private fun wireFormat(format: ExportFormat): String = when (format) {
            ExportFormat.MARKDOWN -> "markdown"; ExportFormat.OBSIDIAN_BASES -> "obsidian_bases"; ExportFormat.JSON -> "json"; ExportFormat.CSV -> "csv"
        }
        private fun mediaType(format: ExportFormat): String = when (format) {
            ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES -> "text/markdown; charset=utf-8"
            ExportFormat.JSON -> "application/json"; ExportFormat.CSV -> "text/csv; charset=utf-8"
        }
    }
}
