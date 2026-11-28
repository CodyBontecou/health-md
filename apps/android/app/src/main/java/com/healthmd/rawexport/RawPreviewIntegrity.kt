package com.healthmd.rawexport

import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray

internal fun decodeRawPreviewIntegrity(
    reply: JsonArray,
    logical: String,
    manifest: String,
    records: List<String>,
): String? {
    if (reply.size != 3 || reply[0] != JsonPrimitive(logical) || reply[1] != JsonPrimitive(manifest) ||
        reply[2] != JsonArray(records.map(::JsonPrimitive))) return null
    return (reply[1] as JsonPrimitive).content
}

internal suspend fun RawSnapshotIntegrityFrame.selectPreviewManifestHash(
    host: RawPreviewHost,
    header: String,
    manifest: RawSnapshotManifest,
    nativeHash: String,
): String? = runInterruptible(Dispatchers.IO) {
    val manifestJson = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawSnapshotManifest.serializer(), manifest))
    val chunk = if (reserveTail(header, manifestJson)) chunk(header, manifestJson) else null
    if (chunk == null) {
        Log.d("ComposerDraftShadow", "raw-preview-integrity:bounded")
        return@runInterruptible null
    }
    val selected = host.exchange(JSONArray().put("android-raw-integrity-v1"), chunk) { reply ->
        decodeRawPreviewIntegrity(reply, manifest.logicalChecksumSha256, nativeHash, recordHashes)
    }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-preview-integrity:fallback" else "raw-preview-integrity:selected")
    selected
}
