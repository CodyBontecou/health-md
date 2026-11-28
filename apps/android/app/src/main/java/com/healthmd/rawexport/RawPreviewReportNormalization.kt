package com.healthmd.rawexport

import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.json.JSONArray
import org.json.JSONObject

internal const val RAW_PREVIEW_SUPPLIED_REPORT_LIMIT = 256

internal data class RawReportControl(val control: JSONArray, val rankByType: Map<String, Int>) {
    fun report(row: RawTypeReport) = JSONArray().put(rankByType.getValue(row.typeKey)).put(row.status.name)
    fun issue(code: String, type: String?) = JSONArray().put(code).put(type?.let(rankByType::getValue) ?: JSONObject.NULL)
}

internal fun rawReportControl(
    providerStatus: RawSnapshotStatus,
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
    supplied: List<RawTypeReport>,
    providerIssueTypes: List<String>,
    selectMetadata: Boolean = false,
): RawReportControl? {
    if (definitions.isEmpty() || definitions.size > 128 || supplied.size > RAW_PREVIEW_SUPPLIED_REPORT_LIMIT ||
        request.selectedMetricIds.size > 256 || definitions.sumOf { it.metricIds.size.toLong() } > 1024
    ) return null
    val types = (definitions.map { it.typeKey } + supplied.map { it.typeKey }).distinct()
        .withIndex().associate { it.value to it.index }
    val metrics = (request.selectedMetricIds + definitions.flatMap { it.metricIds })
        .withIndex().associate { it.value to it.index }
    if (types.size > 256 || metrics.size > 256) return null
    val inventory = JSONArray(definitions.map { definition ->
        JSONArray().put(types.getValue(definition.typeKey)).put(JSONArray(definition.metricIds.map(metrics::getValue)))
    })
    val control = JSONArray().put(if (selectMetadata) "android-raw-report-selection-v1" else "android-raw-report-issues")
        .put(providerStatus.name)
        .put(request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES)
        .put(JSONArray(request.selectedMetricIds.map(metrics::getValue))).put(inventory)
        .put(JSONArray(supplied.map { JSONArray().put(types.getValue(it.typeKey)).put(it.status.name) }))
        .put(JSONArray(providerIssueTypes.map(types::getValue)))
    return RawReportControl(control, types)
}

internal data class RawPreviewReportSelection(
    val finalStatus: RawSnapshotStatus,
    val statuses: List<RawTypeStatus>,
    val issues: List<RawIssue>,
    val winners: List<RawTypeReport?>,
)

private val reportIssues = mapOf(
    "type_report_missing" to "The provider did not emit the required type report.",
    "invalid_type_status" to "The provider marked a scope-selected type as not selected.",
    "type_status_issue_missing" to "A non-exported type status did not include its required structured issue.",
)

internal fun decodeRawPreviewReports(
    reply: JsonArray,
    expectedEffectiveStatus: RawSnapshotStatus,
    definitions: List<RawProviderTypeDefinition>,
    supplied: List<RawTypeReport>,
    duplicateCount: Int,
    unknownCount: Int,
    explicitPartial: Boolean,
): RawPreviewReportSelection? {
    if (reply.size != 5 || reply[0] != JsonPrimitive(expectedEffectiveStatus.name)) return null
    val finalStatus = decodeRawPreviewManifestStatus(JsonArray(listOf(reply[2])), expectedEffectiveStatus) ?: return null
    val reports = reply[1] as? JsonArray ?: return null
    if (reports.size != definitions.size) return null
    val statuses = reports.mapIndexed { rank, row ->
        val fields = row as? JsonArray ?: return null
        if (fields.size != 2 || fields[0] != JsonPrimitive(rank)) return null
        RawTypeStatus.entries.firstOrNull { fields[1] == JsonPrimitive(it.name) } ?: return null
    }
    val issues = reply[3] as? JsonArray ?: return null
    val indexes = reply[4] as? JsonArray ?: return null
    if (indexes.size != definitions.size) return null
    val suppliedKeys = supplied.mapTo(mutableSetOf()) { it.typeKey }
    val winners = indexes.mapIndexed { rank, value ->
        val key = definitions[rank].typeKey
        if (value == JsonNull) {
            if (key in suppliedKeys) return null
            null
        } else {
            val index = (value as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
            supplied.getOrNull(index)?.takeIf { it.typeKey == key } ?: return null
        }
    }
    if (issues.size > 512 || duplicateCount > issues.size) return null
    val duplicate = JsonArray(listOf(JsonPrimitive("duplicate_type_report"), JsonNull))
    if (issues.take(duplicateCount).any { it != duplicate }) return null
    var remainingUnknown = unknownCount
    var remainingPartial = explicitPartial
    val seenTyped = mutableSetOf<Pair<String, Int>>()
    val rendered = issues.drop(duplicateCount).map { row ->
        val fields = row as? JsonArray ?: return null
        if (fields.size != 2) return null
        val code = (fields[0] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        when (code) {
            "unknown_type_report" -> {
                if (fields[1] != JsonNull || remainingUnknown-- <= 0) return null
                RawIssue(code, "The provider emitted a report outside its declared capability inventory.", RawIssueSeverity.ERROR)
            }
            "provider_partial_status" -> {
                if (fields[1] != JsonNull || !remainingPartial) return null
                remainingPartial = false
                RawIssue(code, "The provider completed with an explicit partial status.", RawIssueSeverity.ERROR)
            }
            else -> {
                val rank = (fields[1] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
                val type = definitions.getOrNull(rank)?.typeKey ?: return null
                val message = reportIssues[code] ?: return null
                if (!seenTyped.add(code to rank) || statuses[rank] == RawTypeStatus.EXPORTED ||
                    statuses[rank] == RawTypeStatus.NOT_SELECTED
                ) return null
                RawIssue(code, message, RawIssueSeverity.ERROR, recordType = type)
            }
        }
    }
    if (remainingUnknown != 0 || remainingPartial) return null
    for ((rank, winner) in winners.withIndex()) {
        val statusBeforeRepair = winner?.status
        val status = statuses[rank]
        val missing = ("type_report_missing" to rank) in seenTyped
        val invalid = ("invalid_type_status" to rank) in seenTyped
        when {
            statusBeforeRepair == null -> if (invalid || status != (if (missing) RawTypeStatus.READ_ERROR else RawTypeStatus.NOT_SELECTED)) return null
            statusBeforeRepair == RawTypeStatus.NOT_SELECTED && invalid -> if (missing || status != RawTypeStatus.READ_ERROR) return null
            missing || invalid || status != statusBeforeRepair -> return null
        }
    }
    return RawPreviewReportSelection(finalStatus, statuses, rendered, winners)
}

internal suspend fun selectRawPreviewReports(
    host: RawPreviewHost,
    providerStatus: RawSnapshotStatus,
    expectedEffectiveStatus: RawSnapshotStatus,
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
    supplied: List<RawTypeReport>,
    providerIssueTypes: List<String>,
    duplicateCount: Int,
    unknownCount: Int,
): RawPreviewReportSelection? = runInterruptible(Dispatchers.IO) {
    val frame = rawReportControl(providerStatus, request, definitions, supplied, providerIssueTypes, selectMetadata = true)
        ?: return@runInterruptible null
    val selected = exchangeRawPreviewReportFrame(host, frame.control) {
        decodeRawPreviewReports(it, expectedEffectiveStatus, definitions, supplied, duplicateCount, unknownCount,
            providerStatus == RawSnapshotStatus.PARTIAL)
    }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-report-normalization:fallback" else "raw-report-normalization:selected")
    selected
}
