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
}

/** Compares composition only. The observer has no destination or publication capability. */
internal object ForegroundV5DestinationComparison {
    private const val MAX_FILE_BYTES = 32_768
    private const val MAX_FRAME_BYTES = 65_536
    enum class Result { MATCH, MISMATCH, FAILED }

    fun productionObserver(context: Context): V5DestinationObserver? =
        if (NativeTypeScriptSparseV5FramedPlanner.isEnabled()) observer(QualifiedAnalyticalV7FolderShadow.hostFactory(context))
        else null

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
