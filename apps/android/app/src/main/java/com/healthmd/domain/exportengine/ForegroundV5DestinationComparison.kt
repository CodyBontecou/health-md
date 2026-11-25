package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.WriteMode
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class V5DestinationFile(
    val format: ExportFormat,
    val payload: String,
    val baseline: String?,
    val nativeContent: String,
)

fun interface V5DestinationObserver {
    suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>)

    suspend fun observe(request: FrozenDailyAggregateExportRequest, mode: WriteMode, files: List<V5DestinationFile>) =
        observe(mode, files)
}

/** Compares generated payloads and composed bytes without a destination or publication capability. */
internal object ForegroundV5DestinationComparison {
    private const val MAX_FILE_BYTES = 32_768
    private const val MAX_FRAME_BYTES = 65_536
    enum class Result { MATCH, MISMATCH, FAILED }

    fun productionObserver(context: Context): V5DestinationObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return generatedObserver(
            observer(QualifiedAnalyticalV7FolderShadow.hostFactory(context)),
            HealthMdRustDailyAggregatePlanner(),
        ) { scope, request, input ->
            val host = nativeTypeScriptV5BoundHostFactory(context, scope, captured = true)
            NativeTypeScriptV5BoundPlanner(scope, host).plan(request, input)
        }
    }

    fun generatedObserver(
        composition: V5DestinationObserver,
        rustPlanner: DailyAggregateRustPlanner,
        generationEvidence: (Result) -> Unit = {},
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5DestinationObserver = object : V5DestinationObserver {
        override suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>) = composition.observe(mode, files)

        override suspend fun observe(
            request: FrozenDailyAggregateExportRequest, mode: WriteMode, files: List<V5DestinationFile>,
        ) {
            val generated = try {
                QualifiedForegroundV5BoundShadow.withDestinationPayload(request, mode) { scope ->
                    check(files.map { it.format } == request.formats)
                    val incumbent = dailyAggregatePlanFromContents(request, files.map {
                        it.payload.encodeToByteArray(throwOnInvalidSequence = true)
                    })
                    val comparator = ExportArtifactPlanComparator()
                    val rust = rustPlanner.plan(request)
                    val input = QualifiedForegroundV5BoundShadow.matchedRetainedInput(
                        scope, request, incumbent, rust, comparator.compare(incumbent, rust.plan),
                    )
                    if (input?.v5CapturedSemanticInput == null) {
                        generationEvidence(Result.FAILED)
                        return@withDestinationPayload null
                    }
                    val plan = candidate(scope, request, input)
                    validatePlanShape(plan, request)
                    if (!comparator.compare(incumbent, plan).matches) {
                        generationEvidence(Result.MISMATCH)
                        return@withDestinationPayload null
                    }
                    generationEvidence(Result.MATCH)
                    files.zip(plan.items) { file, item ->
                        file.copy(payload = item.content.decodeToString(throwOnInvalidSequence = true))
                    }
                }
            } catch (error: Throwable) {
                if (error.isFatalExportEngineFailure()) throw error
                currentCoroutineContext().ensureActive()
                generationEvidence(Result.FAILED)
                null
            }
            currentCoroutineContext().ensureActive()
            composition.observe(mode, generated ?: files)
        }
    }

    fun observer(factory: TypeScriptDailyShadowHostFactory, evidence: (Result) -> Unit = {}): V5DestinationObserver =
        V5DestinationObserver { mode, files ->
            val result = try {
                compare(factory, mode, files)
            } catch (error: Throwable) {
                if (error.isFatalExportEngineFailure()) throw error
                currentCoroutineContext().ensureActive()
                Result.FAILED
            }
            currentCoroutineContext().ensureActive()
            evidence(result)
        }

    private suspend fun compare(
        factory: TypeScriptDailyShadowHostFactory, mode: WriteMode, files: List<V5DestinationFile>,
    ): Result = runInterruptible(Dispatchers.Default) {
        require(mode != WriteMode.OVERWRITE && files.size in 1..4)
        val encoder = Base64.getEncoder()
        val decoder = Base64.getDecoder()
        val requests = files.map { file ->
            val expected = file.nativeContent.encodeToByteArray(throwOnInvalidSequence = true)
            require(expected.size in 1..MAX_FILE_BYTES &&
                file.payload.encodeToByteArray(throwOnInvalidSequence = true).size in 1..MAX_FILE_BYTES &&
                (file.baseline?.encodeToByteArray(throwOnInvalidSequence = true)?.size ?: 0) <= MAX_FILE_BYTES)
            val request = buildJsonObject {
                put("mode", mode.name)
                put("format", when (file.format) {
                    ExportFormat.MARKDOWN -> "markdown"
                    ExportFormat.OBSIDIAN_BASES -> "bases"
                    ExportFormat.JSON -> "json"
                    ExportFormat.CSV -> "csv"
                })
                put("baseline", file.baseline?.let(::JsonPrimitive) ?: JsonNull)
                put("payload", file.payload)
            }.toString().encodeToByteArray()
            require(request.size <= MAX_FRAME_BYTES)
            encoder.encodeToString(request) to expected
        }
        val host = factory.create()
        val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
        var completed = false
        try {
            var matches = true
            for ((request, expected) in requests) {
                val chunk = transport.call("composeV5FolderDestination", chunk = request) as? JsonPrimitive
                check(chunk != null && chunk.isString && chunk.content.length <= ((MAX_FILE_BYTES + 2) / 3) * 4)
                val actual = decoder.decode(chunk.content)
                check(actual.size in 1..MAX_FILE_BYTES && encoder.encodeToString(actual) == chunk.content)
                matches = actual.contentEquals(expected) && matches
            }
            check(transport.call("disposeSession") === JsonNull)
            completed = true
            if (matches) Result.MATCH else Result.MISMATCH
        } finally {
            if (!completed) try { host.cancel() } catch (_: Exception) { /* Retain comparison failure. */ }
            try { host.close() } catch (_: Exception) { /* The host owns teardown. */ }
        }
    }
}
