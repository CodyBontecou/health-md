package com.healthmd.data.export

import android.util.Log
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import org.json.JSONArray

internal enum class RawPreviewRequestDecision(val wireName: String) {
    READY("ready"),
    INVALID_DATE_RANGE("invalid-date-range"),
    SELECTION_REQUIRED("selection-required"),
}

internal fun rawPreviewRequestDecision(start: LocalDate, end: LocalDate, selectionRequired: Boolean) = when {
    end.isBefore(start) -> RawPreviewRequestDecision.INVALID_DATE_RANGE
    selectionRequired -> RawPreviewRequestDecision.SELECTION_REQUIRED
    else -> RawPreviewRequestDecision.READY
}

internal data class RawPreviewRequestPlan(
    val decision: RawPreviewRequestDecision,
    val dateCount: Int,
    val endExclusive: LocalDate?,
)

/** Validate the proposal against the original dates and selection before opening a provider. */
internal fun decodeRawPreviewRequest(
    reply: JsonArray,
    start: LocalDate,
    end: LocalDate,
    selectionRequired: Boolean,
    dateCount: Int,
): RawPreviewRequestPlan? {
    if (reply.size != 3) return null
    val count = (reply[1] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
    if (count != dateCount) return null
    val decision = RawPreviewRequestDecision.entries.firstOrNull { reply[0] == JsonPrimitive(it.wireName) } ?: return null
    if (decision != rawPreviewRequestDecision(start, end, selectionRequired)) return null
    if (decision != RawPreviewRequestDecision.READY) {
        return if (reply[2] == JsonNull) RawPreviewRequestPlan(decision, count, null) else null
    }
    if (end == LocalDate.MAX) return null
    val dates = reply[2] as? JsonArray ?: return null
    if (dates.size != 2 || dates[0] != JsonPrimitive(start.toEpochDay())) return null
    val exclusive = (dates[1] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: return null
    if (exclusive != end.toEpochDay() + 1) return null
    return RawPreviewRequestPlan(decision, count, LocalDate.ofEpochDay(exclusive))
}

internal suspend fun selectSyntheticRawPreviewRequest(
    host: RawPreviewHost,
    start: LocalDate,
    end: LocalDate,
    selectionRequired: Boolean,
    dateCount: Int,
): RawPreviewRequestPlan? = runInterruptible(Dispatchers.IO) {
    val control = JSONArray().put("android-raw-preview-request").put(start.toEpochDay()).put(end.toEpochDay())
        .put(selectionRequired)
    val selected = host.exchange(control) { decodeRawPreviewRequest(it, start, end, selectionRequired, dateCount) }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-preview-request:fallback" else "raw-preview-request:selected")
    selected
}
