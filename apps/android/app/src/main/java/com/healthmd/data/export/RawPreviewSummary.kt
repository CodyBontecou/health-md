package com.healthmd.data.export

import android.content.Context
import android.util.Log
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewDay
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.json.JSONArray
import org.json.JSONObject

internal fun rawPreviewSummaryControl(
    start: LocalDate,
    end: LocalDate,
    selectionRequired: Boolean,
    providerOutcomes: List<String>?,
): JSONArray? {
    if (providerOutcomes != null && providerOutcomes.size !in 1..64) return null
    return JSONArray().put("android-raw-preview-summary").put(start.toEpochDay()).put(end.toEpochDay())
        .put(selectionRequired).put(providerOutcomes?.let(::JSONArray) ?: JSONObject.NULL)
}

/** Bind the summary to the native capture before displaying any selected result. */
internal fun decodeRawPreviewSummary(
    result: JsonArray,
    day: ExportPreviewDay,
    requestedDateCount: Int,
): ExportPreview? {
    if (result.size != 6) return null
    val requested = (result[0] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
    val previewed = (result[1] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
    val range = JsonArray(listOf(
        JsonPrimitive(day.requestedDates.size),
        day.requestedDates.firstOrNull()?.toEpochDay()?.let(::JsonPrimitive) ?: JsonNull,
        day.requestedDates.lastOrNull()?.toEpochDay()?.let(::JsonPrimitive) ?: JsonNull,
    ))
    val issues = JsonArray(day.issues.map { JsonPrimitive(it.kind.name) })
    val failure = day.failureReason?.name?.let(::JsonPrimitive) ?: JsonNull
    if (requested != requestedDateCount || previewed != (if (day.files.isEmpty()) 0 else requested) ||
        result[2] != failure || result[3] != issues || result[4] != JsonPrimitive(day.files.size) ||
        result[5] != range
    ) return null
    return ExportPreview(requested, previewed, isTruncated = false, days = listOf(day), isRangeArtifact = true)
}

internal suspend fun selectSyntheticRawPreviewSummary(
    context: Context,
    start: LocalDate,
    end: LocalDate,
    selectionRequired: Boolean,
    providerOutcomes: List<String>?,
    day: ExportPreviewDay,
    requestedDateCount: Int,
): ExportPreview? = runInterruptible(Dispatchers.IO) {
    val control = rawPreviewSummaryControl(start, end, selectionRequired, providerOutcomes) ?: return@runInterruptible null
    val selected = exchangeSyntheticRawPreview(context, control) { reply ->
        decodeRawPreviewSummary(reply, day, requestedDateCount)
    }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-preview-summary:fallback" else "raw-preview-summary:selected")
    selected
}
