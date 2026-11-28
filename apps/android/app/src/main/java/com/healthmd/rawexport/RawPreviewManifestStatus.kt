package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.data.export.exchangeSyntheticRawPreview
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.json.JSONArray

internal fun <T> exchangeRawPreviewReportFrame(
    context: Context,
    frame: JSONArray,
    decode: (JsonArray) -> T?,
): T? {
    val data = frame.toString().encodeToByteArray()
    if (data.size > 16 * 1024) return null
    val control = JSONArray().put("android-raw-report-chunk-v1")
    return exchangeSyntheticRawPreview(context, control, Base64.getEncoder().encodeToString(data), decode)
}

internal fun rawManifestStatusControl(
    providerStatus: RawSnapshotStatus,
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
    reports: Collection<RawTypeReport>,
): JSONArray? {
    if (definitions.isEmpty() || definitions.size > 128 || reports.size > 128 ||
        request.selectedMetricIds.size > 256 || definitions.sumOf { it.metricIds.size.toLong() } > 1024
    ) return null
    val types = (definitions.map { it.typeKey } + reports.map { it.typeKey }).distinct()
        .withIndex().associate { it.value to it.index }
    val metrics = (request.selectedMetricIds + definitions.flatMap { it.metricIds })
        .withIndex().associate { it.value to it.index }
    if (metrics.size > 256) return null
    val inventory = JSONArray()
    definitions.forEach { definition ->
        inventory.put(JSONArray().put(types.getValue(definition.typeKey))
            .put(JSONArray(definition.metricIds.map(metrics::getValue))))
    }
    val outcomes = JSONArray()
    reports.forEach { report ->
        outcomes.put(JSONArray().put(types.getValue(report.typeKey)).put(report.status.name))
    }
    return JSONArray().put("android-raw-manifest-status").put(providerStatus.name)
        .put(request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES)
        .put(JSONArray(request.selectedMetricIds.map(metrics::getValue))).put(inventory).put(outcomes)
}

internal fun decodeRawPreviewManifestStatus(
    reply: JsonArray,
    providerStatus: RawSnapshotStatus,
): RawSnapshotStatus? {
    val status = when (reply.singleOrNull()) {
        JsonPrimitive("COMPLETE") -> RawSnapshotStatus.COMPLETE
        JsonPrimitive("PARTIAL") -> RawSnapshotStatus.PARTIAL
        JsonPrimitive("FAILED") -> RawSnapshotStatus.FAILED
        else -> return null
    }
    return when (providerStatus) {
        RawSnapshotStatus.COMPLETE -> status.takeUnless { it == RawSnapshotStatus.FAILED }
        RawSnapshotStatus.PARTIAL, RawSnapshotStatus.FAILED -> status.takeIf { it == providerStatus }
        else -> null
    }
}

internal suspend fun selectRawPreviewManifestStatus(
    context: Context,
    providerStatus: RawSnapshotStatus,
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
    reports: Collection<RawTypeReport>,
): RawSnapshotStatus? = runInterruptible(Dispatchers.IO) {
    val control = rawManifestStatusControl(providerStatus, request, definitions, reports) ?: return@runInterruptible null
    val status = exchangeRawPreviewReportFrame(context, control) { decodeRawPreviewManifestStatus(it, providerStatus) }
    Log.d("ComposerDraftShadow", if (status == null) "raw-manifest-status:fallback" else "raw-manifest-status:selected")
    status
}
