package com.healthmd.data.export

import android.content.Context
import android.util.Log
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray
import org.json.JSONObject

internal class RawArtifactPreviewWindow(
    private val byteCount: Long,
    private val maximumBytes: Int,
    private val headBytes: Int,
    private val tailBytes: Int,
    private val head: ByteArray,
    private val tail: ByteArray?,
) {
    fun control(): JSONArray? {
        if (maximumBytes > MAXIMUM_BYTES || head.size.toLong() + (tail?.size ?: 0) > maximumBytes) return null
        return JSONArray().put("android-raw-preview-window-v1").put(byteCount).put(maximumBytes)
            .put(headBytes).put(tailBytes).put(head.size).put(tail?.size ?: JSONObject.NULL)
    }

    fun chunk(): String = Base64.getEncoder().encodeToString(if (tail == null) head else head + tail)

    fun decodeReply(response: String): RawArtifactPreview? = previewReply(response)?.let(::decode)

    fun decode(result: JsonArray): RawArtifactPreview? {
        if (result.size != 3) return null
        val headResult = decodeWindow(result[0] as? JsonPrimitive, head.size) ?: return null
        val tailResult = decodeWindow(result[1] as? JsonPrimitive, tail?.size ?: 0) ?: return null
        val omitted = omittedBytes(headResult.second.toLong() + tailResult.second)
        if (result[2] != JsonPrimitive(omitted)) return null
        return RawArtifactPreview(headResult.first, tailResult.first, omitted)
    }

    fun renderNative(): RawArtifactPreview {
        val head = decodeNativeWindow(head)
        val tail = tail?.let(::decodeNativeWindow) ?: return RawArtifactPreview(head, omittedByteCount = 0)
        return RawArtifactPreview(head, tail, omittedBytes(head.encodeToByteArray().size.toLong() + tail.encodeToByteArray().size))
    }

    private fun omittedBytes(retainedBytes: Long): Int = if (tail == null) 0 else
        (byteCount - retainedBytes).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()

    private fun decodeWindow(value: JsonPrimitive?, limit: Int): Pair<String, Int>? {
        val encoded = value?.takeIf { it.isString }?.content ?: return null
        if (encoded.length > (limit.toLong() * 4 + 2) / 3) return null
        return try {
            val bytes = Base64.getUrlDecoder().decode(encoded)
            if (bytes.size > limit || Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) != encoded) return null
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString() to bytes.size
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun decodeNativeWindow(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.IGNORE)
        .onUnmappableCharacter(CodingErrorAction.IGNORE)
        .decode(ByteBuffer.wrap(bytes))
        .toString()

    companion object {
        const val MAXIMUM_BYTES = 60 * 1024
    }
}

/** Only repositories supplied by the isolated fixture can send raw bytes to this host. */
internal fun selectRawPreviewWindow(host: RawPreviewHost, window: RawArtifactPreviewWindow): RawArtifactPreview? {
    val result = window.control()?.let { control ->
        host.exchange(control, window.chunk(), window::decode)
    }
    Log.d("ComposerDraftShadow", if (result == null) "raw-preview-bytes:fallback" else "raw-preview-bytes:selected")
    return result
}

private fun previewReply(response: String): JsonArray? {
    val reply = try {
        Json.parseToJsonElement(response) as? JsonObject ?: return null
    } catch (_: IllegalArgumentException) {
        return null
    }
    return if (reply["ok"] == JsonPrimitive(true)) reply["result"] as? JsonArray else null
}

/** One lazy Hermes host per authorized preview. Callers exchange sequentially on a worker. */
internal class RawPreviewHost(context: Context) : Closeable {
    private val delegate = lazy {
        HealthMdDailyShadowHost.forComposerDraftComparison(context).also {
            Log.d("ComposerDraftShadow", "raw-preview-host:opened")
        }
    }
    private var closed = false

    fun <T> exchange(control: JSONArray, chunk: String = "", decode: (JsonArray) -> T?): T? {
        if (closed) return null
        return try {
            previewReply(delegate.value.execute(control.toString(), chunk))?.let(decode)
        } catch (cancelled: CancellationException) {
            close()
            throw cancelled
        } catch (failure: Exception) {
            val hostCancelled = (failure as? HealthMdDailyShadowHost.HostException)?.code == "host_cancelled"
            if (hostCancelled || Thread.currentThread().isInterrupted) {
                close()
                throw CancellationException("Raw preview interrupted", failure)
            }
            null
        } catch (_: LinkageError) {
            null
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        if (delegate.isInitialized()) {
            delegate.value.close()
            Log.d("ComposerDraftShadow", "raw-preview-host:closed")
        }
    }
}
