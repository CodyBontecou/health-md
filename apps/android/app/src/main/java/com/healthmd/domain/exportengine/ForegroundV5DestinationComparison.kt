package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.WriteMode
import java.util.Base64
import kotlin.time.TimeSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

data class V5DestinationFile(
    val format: ExportFormat,
    val payload: String,
    val baseline: String?,
    val nativeContent: String,
)

enum class V5DestinationObservation { DETACHED_PREVIEW, FOLDER_PREVIEW, WRITE }

fun interface V5DestinationObserver {
    suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>)

    suspend fun observe(
        request: FrozenDailyAggregateExportRequest,
        mode: WriteMode,
        files: List<V5DestinationFile>,
        observation: V5DestinationObservation,
    ) = observe(mode, files)
}

/** A closed local event with no payloads, paths, identifiers, counts or exact timings. */
internal data class V5DestinationEvidence(
    val observation: V5DestinationObservation,
    val mode: WriteMode,
    val generation: ForegroundV5DestinationComparison.Result,
    val composition: ForegroundV5DestinationComparison.Result,
    val latency: Latency,
) {
    enum class Latency {
        UNDER_100_MS, UNDER_500_MS, UNDER_2_S, AT_LEAST_2_S;

        companion object {
            fun fromMilliseconds(elapsed: Long): Latency = when {
                elapsed < 100 -> UNDER_100_MS
                elapsed < 500 -> UNDER_500_MS
                elapsed < 2_000 -> UNDER_2_S
                else -> AT_LEAST_2_S
            }
        }
    }
}

/** Compares generated payloads and composed bytes without a destination or publication capability. */
internal object ForegroundV5DestinationComparison {
    private const val MAX_FILE_BYTES = 262_144
    private const val MAX_PAYLOAD_BYTES = 32_768
    private const val MAX_FRAME_BYTES = 65_536
    enum class Result { MATCH, MISMATCH, FAILED, SKIPPED }

    fun productionObserver(context: Context, evidence: (V5DestinationEvidence) -> Unit): V5DestinationObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return capturedRecordingObserver(
            QualifiedAnalyticalV7FolderShadow.hostFactory(context),
            evidence,
            CapturedV5PreviewCandidate(context)::plan,
        )
    }

    fun capturedRecordingObserver(
        factory: TypeScriptDailyShadowHostFactory,
        evidence: (V5DestinationEvidence) -> Unit,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest) -> ExportArtifactPlan,
    ): V5DestinationObserver = record(factory, evidence) { scope, request, _ -> candidate(scope, request) }

    fun recordingObserver(
        factory: TypeScriptDailyShadowHostFactory,
        rustPlanner: DailyAggregateRustPlanner,
        evidence: (V5DestinationEvidence) -> Unit,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5DestinationObserver = record(factory, evidence, retainedCandidate(rustPlanner, candidate))

    private fun record(
        factory: TypeScriptDailyShadowHostFactory,
        evidence: (V5DestinationEvidence) -> Unit,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportArtifactPlan) -> ExportArtifactPlan?,
    ): V5DestinationObserver = object : V5DestinationObserver {
        override suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>) {
            compareSafely(factory, mode, files)
        }

        override suspend fun observe(
            request: FrozenDailyAggregateExportRequest, mode: WriteMode, files: List<V5DestinationFile>,
            observation: V5DestinationObservation,
        ) {
            val start = TimeSource.Monotonic.markNow()
            val generated = generate(request, mode, files, candidate)
            val composition = compareSafely(factory, mode, generated.files ?: files)
            evidence(V5DestinationEvidence(observation, mode, generated.result, composition,
                V5DestinationEvidence.Latency.fromMilliseconds(start.elapsedNow().inWholeMilliseconds)))
        }
    }

    fun generatedObserver(
        composition: V5DestinationObserver,
        rustPlanner: DailyAggregateRustPlanner,
        generationEvidence: (Result) -> Unit = {},
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5DestinationObserver = object : V5DestinationObserver {
        private val plan = retainedCandidate(rustPlanner, candidate)

        override suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>) = composition.observe(mode, files)

        override suspend fun observe(
            request: FrozenDailyAggregateExportRequest, mode: WriteMode, files: List<V5DestinationFile>,
            observation: V5DestinationObservation,
        ) {
            val generated = generate(request, mode, files, plan)
            if (generated.result != Result.SKIPPED) generationEvidence(generated.result)
            composition.observe(mode, generated.files ?: files)
        }
    }

    private data class GeneratedPayload(val result: Result, val files: List<V5DestinationFile>? = null)

    private fun retainedCandidate(
        rustPlanner: DailyAggregateRustPlanner,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportArtifactPlan) -> ExportArtifactPlan? =
        plan@{ scope, request, incumbent ->
            val rust = rustPlanner.plan(request)
            val input = QualifiedForegroundV5BoundShadow.matchedRetainedInput(
                scope, request, incumbent, rust, ExportArtifactPlanComparator().compare(incumbent, rust.plan),
            )
            if (input?.v5CapturedSemanticInput == null) return@plan null
            candidate(scope, request, input)
        }

    private suspend fun generate(
        request: FrozenDailyAggregateExportRequest,
        mode: WriteMode,
        files: List<V5DestinationFile>,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportArtifactPlan) -> ExportArtifactPlan?,
    ): GeneratedPayload {
        val generated = try {
            QualifiedForegroundV5BoundShadow.withDestinationPayload(request, mode) { scope ->
                check(files.map { it.format } == request.formats)
                val incumbent = dailyAggregatePlanFromContents(request, files.map {
                    it.payload.encodeToByteArray(throwOnInvalidSequence = true)
                })
                val plan = candidate(scope, request, incumbent)
                    ?: return@withDestinationPayload GeneratedPayload(Result.FAILED)
                validatePlanShape(plan, request)
                if (!ExportArtifactPlanComparator().compare(incumbent, plan).matches) {
                    return@withDestinationPayload GeneratedPayload(Result.MISMATCH)
                }
                GeneratedPayload(Result.MATCH, files.zip(plan.items) { file, item ->
                    file.copy(payload = item.content.decodeToString(throwOnInvalidSequence = true))
                })
            } ?: GeneratedPayload(Result.SKIPPED)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            currentCoroutineContext().ensureActive()
            GeneratedPayload(Result.FAILED)
        }
        currentCoroutineContext().ensureActive()
        return generated
    }

    fun observer(factory: TypeScriptDailyShadowHostFactory, evidence: (Result) -> Unit = {}): V5DestinationObserver =
        V5DestinationObserver { mode, files -> evidence(compareSafely(factory, mode, files)) }

    private suspend fun compareSafely(
        factory: TypeScriptDailyShadowHostFactory, mode: WriteMode, files: List<V5DestinationFile>,
    ): Result {
        val result = try {
            compare(factory, mode, files)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            currentCoroutineContext().ensureActive()
            Result.FAILED
        }
        currentCoroutineContext().ensureActive()
        return result
    }

    private suspend fun compare(
        factory: TypeScriptDailyShadowHostFactory, mode: WriteMode, files: List<V5DestinationFile>,
    ): Result = runInterruptible(Dispatchers.Default) {
        require(mode != WriteMode.OVERWRITE && files.size in 1..4)
        val encoder = Base64.getEncoder()
        require(files.all {
            it.nativeContent.length in 1..MAX_FILE_BYTES && it.payload.length in 1..MAX_PAYLOAD_BYTES &&
                (it.baseline?.length ?: 0) <= MAX_FILE_BYTES
        })
        val host = factory.create()
        val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
        var completed = false
        try {
            var matches = true
            for (file in files) {
                val expected = file.nativeContent.encodeToByteArray(throwOnInvalidSequence = true)
                val payload = file.payload.encodeToByteArray(throwOnInvalidSequence = true)
                val baseline = file.baseline?.encodeToByteArray(throwOnInvalidSequence = true)
                require(expected.size in 1..MAX_FILE_BYTES && payload.size in 1..MAX_PAYLOAD_BYTES &&
                    (baseline?.size ?: 0) <= MAX_FILE_BYTES)
                val format = when (file.format) {
                    ExportFormat.MARKDOWN -> "markdown"
                    ExportFormat.OBSIDIAN_BASES -> "bases"
                    ExportFormat.JSON -> "json"
                    ExportFormat.CSV -> "csv"
                }
                val compact = compactRequest(mode, file, format, baseline?.size, payload.size)
                if (compact != null) {
                    val response = transport.call("composeV5FolderDestination", chunk = encoder.encodeToString(compact))
                    matches = decodeChunk(response, MAX_PAYLOAD_BYTES).contentEquals(expected) && matches
                    continue
                }
                check(transport.call("beginV5FolderComposition",
                    "mode" to JsonPrimitive(mode.name), "format" to JsonPrimitive(format),
                    "baselineBytes" to (baseline?.size?.let(::JsonPrimitive) ?: JsonNull),
                    "payloadBytes" to JsonPrimitive(payload.size)) === JsonNull)
                val input = if (baseline == null || baseline.isEmpty()) payload else baseline + payload
                for (offset in input.indices step MAX_FRAME_BYTES) {
                    val end = minOf(offset + MAX_FRAME_BYTES, input.size)
                    check(transport.call("acceptV5FolderCompositionPart", "offset" to JsonPrimitive(offset),
                        chunk = encoder.encodeToString(input.copyOfRange(offset, end))) === JsonNull)
                }
                val result = transport.call("finishV5FolderComposition") as? JsonObject
                check(result != null && result.size == 1)
                val length = result["bytes"] as? JsonPrimitive
                check(length != null && !length.isString)
                val size = checkNotNull(length.intOrNull)
                check(size in 1..MAX_FILE_BYTES)
                var fileMatches = size == expected.size
                for (offset in 0 until size step MAX_FRAME_BYTES) {
                    val count = minOf(MAX_FRAME_BYTES, size - offset)
                    val chunk = transport.call("readV5FolderCompositionPart", "offset" to JsonPrimitive(offset))
                    val actual = decodeChunk(chunk, count)
                    check(actual.size == count)
                    if (fileMatches) fileMatches = actual.indices.all { actual[it] == expected[offset + it] }
                }
                matches = fileMatches && matches
            }
            check(transport.call("disposeSession") === JsonNull)
            completed = true
            if (matches) Result.MATCH else Result.MISMATCH
        } finally {
            if (!completed) try { host.cancel() } catch (_: Exception) { /* Retain comparison failure. */ }
            try { host.close() } catch (_: Exception) { /* The host owns teardown. */ }
        }
    }

    private fun compactRequest(
        mode: WriteMode,
        file: V5DestinationFile,
        format: String,
        baselineBytes: Int?,
        payloadBytes: Int,
    ): ByteArray? {
        if ((baselineBytes ?: 0) > MAX_PAYLOAD_BYTES) return null
        if (baselineBytes != null && mode == WriteMode.APPEND &&
            baselineBytes + 1 + payloadBytes > MAX_PAYLOAD_BYTES) return null
        // A Markdown merge can add separators beyond the input byte counts.
        if (mode == WriteMode.UPDATE && (baselineBytes ?: 0) > 0 &&
            (file.format == ExportFormat.MARKDOWN || file.format == ExportFormat.OBSIDIAN_BASES)) return null
        val request = buildJsonObject {
            put("mode", mode.name)
            put("format", format)
            put("baseline", file.baseline?.let(::JsonPrimitive) ?: JsonNull)
            put("payload", file.payload)
        }.toString().encodeToByteArray()
        return request.takeIf { it.size <= MAX_FRAME_BYTES }
    }

    private fun decodeChunk(value: JsonElement, maximumBytes: Int): ByteArray {
        val chunk = value as? JsonPrimitive
        check(chunk != null && chunk.isString && chunk.content.length <= ((maximumBytes + 2) / 3) * 4)
        val actual = Base64.getDecoder().decode(chunk.content)
        check(actual.size in 1..maximumBytes && Base64.getEncoder().encodeToString(actual) == chunk.content)
        return actual
    }
}
