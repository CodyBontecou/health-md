package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import com.healthmd.data.scheduler.ScheduledProfileRefreshShadow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray
import org.json.JSONObject

internal fun RawRecord.isInHalfOpenRange(
    request: RawSnapshotRequest,
    behavior: RawRangeBehavior,
    observationContext: Context? = null,
): Boolean = when (behavior) {
    RawRangeBehavior.UNBOUNDED_NON_TEMPORAL -> true
    RawRangeBehavior.INSTANT -> {
        val time = requireNotNull(startTime) { "Instant record has no startTime" }
        require(endTime == null) { "Instant record unexpectedly has endTime" }
        time >= request.startTime && time < request.endTime
    }
    RawRangeBehavior.OVERLAP -> {
        val start = requireNotNull(startTime) { "Interval record has no startTime" }
        val end = requireNotNull(endTime) { "Interval record has no endTime" }
        start < request.endTime && end > request.startTime
    }
}.also { included ->
    if (observationContext != null && ScheduledProfileRefreshShadow.isEnabled) ScheduledProfileRefreshShadow.observeRawRangeAdmission(
        observationContext, request, behavior, startTime, endTime, included,
    )
}

private operator fun RawInstant.compareTo(other: RawInstant): Int =
    compareValuesBy(this, other, RawInstant::epochSecond, RawInstant::nano)

internal fun rawRangeAdmissionFrame(
    request: RawSnapshotRequest,
    behavior: RawRangeBehavior,
    start: RawInstant?,
    end: RawInstant?,
): JSONArray {
    fun instant(value: RawInstant?): Any =
        value?.let { JSONArray().put(it.epochSecondExact).put(it.nano) } ?: JSONObject.NULL
    return JSONArray().put("android-raw-range-admission").put(behavior.name)
        .put(instant(request.startTime)).put(instant(request.endTime)).put(instant(start)).put(instant(end))
}

internal fun decodeRawRangeAdmission(reply: JsonArray): Boolean? = when (reply.singleOrNull()) {
    JsonPrimitive(true) -> true
    JsonPrimitive(false) -> false
    else -> null
}

/** Only the authorized synthetic preview can use the TypeScript range result. */
internal suspend fun RawRecord.isInSyntheticPreviewRange(
    host: RawPreviewHost,
    request: RawSnapshotRequest,
    behavior: RawRangeBehavior,
): Boolean = runInterruptible(Dispatchers.IO) {
    val frame = rawRangeAdmissionFrame(request, behavior, startTime, endTime)
    val included = host.exchange(frame, decode = ::decodeRawRangeAdmission)
    Log.d("ComposerDraftShadow", if (included == null) "raw-range-admission:fallback" else "raw-range-admission:selected")
    included ?: isInHalfOpenRange(request, behavior)
}
