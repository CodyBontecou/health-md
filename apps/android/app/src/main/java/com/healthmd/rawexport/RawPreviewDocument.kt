package com.healthmd.rawexport

import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray

internal const val RAW_PREVIEW_DOCUMENT_LIMIT = 32_768

/** Holds canonical pieces only while the synthetic result can be chosen before the first write. */
internal class RawPreviewDocument(private val write: (String) -> Unit) {
    data class Selected(val content: String, val byteCount: Int)

    private val pieces = mutableListOf<String>()
    private var remaining = RAW_PREVIEW_DOCUMENT_LIMIT

    val isBuffered: Boolean get() = remaining >= 0

    fun append(piece: String) {
        if (piece.length > remaining) {
            flush()
            write(piece)
        } else {
            pieces += piece
            remaining -= piece.length
        }
    }

    fun flush() {
        pieces.forEach(write)
        pieces.clear()
        remaining = -1
    }

    fun decode(reply: JsonArray): String? {
        if (!isBuffered) return null
        val candidate = (reply.singleOrNull() as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (candidate.length != RAW_PREVIEW_DOCUMENT_LIMIT - remaining) return null
        var offset = 0
        for (piece in pieces) {
            if (!candidate.startsWith(piece, offset)) return null
            offset += piece.length
        }
        return candidate
    }

    suspend fun select(host: RawPreviewHost, frame: RawSnapshotIntegrityFrame, format: RawExportFormat,
        header: String, manifest: String,
    ): Selected? {
        val chunk = if (isBuffered) frame.chunk(header, manifest) else null
        if (chunk == null) {
            Log.d("ComposerDraftShadow", "raw-preview-document:bounded")
            return null
        }
        val control = JSONArray().put("android-raw-document-v1")
            .put(if (format == RawExportFormat.JSON) "json" else "ndjson")
        val selected = runInterruptible(Dispatchers.IO) {
            host.exchange(control, chunk) { reply ->
                decode(reply)?.let { content ->
                    val byteCount = content.encodeToByteArray().size
                    Selected(content, byteCount).takeIf { byteCount <= RAW_PREVIEW_DOCUMENT_LIMIT }
                }
            }
        }
        currentCoroutineContext().ensureActive()
        Log.d("ComposerDraftShadow", if (selected == null) "raw-preview-document:fallback" else "raw-preview-document:selected")
        return selected
    }
}

internal sealed interface RawPreviewArtifact {
    val snapshotId: String
    val format: RawExportFormat
    val status: RawSnapshotStatus
    val byteCount: Long

    data class Stored(val result: RawExportResult) : RawPreviewArtifact {
        override val snapshotId get() = result.snapshotId
        override val format get() = result.format
        override val status get() = result.manifest.status
        override val byteCount get() = result.bytesWritten
    }

    data class InMemory(
        override val snapshotId: String,
        override val format: RawExportFormat,
        override val status: RawSnapshotStatus,
        val content: String,
        override val byteCount: Long,
    ) : RawPreviewArtifact
}
