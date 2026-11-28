package com.healthmd.rawexport

import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray

internal const val RAW_PROVIDER_TERMINATION_EVENT_LIMIT = 256

internal fun decodeRawPreviewProviderTerminal(
    reply: JsonArray,
    end: String,
    observedStatus: RawSnapshotStatus?,
): RawSnapshotStatus? {
    if (reply.size != 2 || reply[0] != JsonPrimitive("terminal")) return null
    val status = when (reply[1]) {
        JsonPrimitive("COMPLETE") -> RawSnapshotStatus.COMPLETE
        JsonPrimitive("PARTIAL") -> RawSnapshotStatus.PARTIAL
        JsonPrimitive("FAILED") -> RawSnapshotStatus.FAILED
        else -> return null
    }
    return status.takeIf {
        when (end) {
            "closed" -> it == observedStatus
            "failed" -> it == RawSnapshotStatus.FAILED
            else -> false
        }
    }
}

internal suspend fun selectRawPreviewProviderTerminal(
    host: RawPreviewHost,
    events: List<String>,
    end: String,
    observedStatus: RawSnapshotStatus?,
): RawSnapshotStatus? = runInterruptible(Dispatchers.IO) {
    if (events.size > RAW_PROVIDER_TERMINATION_EVENT_LIMIT) return@runInterruptible null
    val control = JSONArray().put("android-raw-provider-termination").put(JSONArray(events)).put(end)
    val status = host.exchange(control) { decodeRawPreviewProviderTerminal(it, end, observedStatus) }
    Log.d("ComposerDraftShadow", if (status == null) "raw-provider-termination:fallback" else "raw-provider-termination:selected")
    status
}
