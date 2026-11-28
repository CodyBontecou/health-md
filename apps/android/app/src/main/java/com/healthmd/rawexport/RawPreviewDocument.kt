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

private const val DOCUMENT_CHAR_LIMIT = 32_768

/** Holds canonical pieces only while the synthetic result can be chosen before the first write. */
internal class RawPreviewDocument(private val write: (String) -> Unit) {
    private val pieces = mutableListOf<String>()
    private var remaining = DOCUMENT_CHAR_LIMIT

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
        if (candidate.length != DOCUMENT_CHAR_LIMIT - remaining) return null
        var offset = 0
        for (piece in pieces) {
            if (!candidate.startsWith(piece, offset)) return null
            offset += piece.length
        }
        return candidate
    }

    suspend fun publish(host: RawPreviewHost, frame: RawSnapshotIntegrityFrame, format: RawExportFormat,
        header: String, manifest: String,
    ) {
        val chunk = if (isBuffered) frame.chunk(header, manifest) else null
        if (chunk == null) {
            flush()
            Log.d("ComposerDraftShadow", "raw-preview-document:bounded")
            return
        }
        val control = JSONArray().put("android-raw-document-v1")
            .put(if (format == RawExportFormat.JSON) "json" else "ndjson")
        val selected = runInterruptible(Dispatchers.IO) { host.exchange(control, chunk, ::decode) }
        currentCoroutineContext().ensureActive()
        if (selected == null) flush() else write(selected)
        Log.d("ComposerDraftShadow", if (selected == null) "raw-preview-document:fallback" else "raw-preview-document:selected")
    }
}
