package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.data.export.exchangeSyntheticRawPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.json.JSONArray
import org.json.JSONObject

internal data class RawAccountingRecord(val wire: String, val endpoint: String?, val medicalCandidate: String?)

internal data class RawAccountingFrame(val control: JSONArray, val ranks: RawAccountingRanks)

internal data class RawAccountingRanks(
    val keys: List<String>,
    val wireTypes: List<String>,
    val reportTypes: List<String>,
)

internal fun rawAccountingFrame(
    definitions: Set<String>,
    records: List<RawAccountingRecord>,
    issues: List<String?>,
): RawAccountingFrame? {
    if (definitions.size > 128 || records.size > 128 || issues.size > 128) return null
    val medical = "medical_resource"
    val keys = (definitions + medical + records.flatMap { listOfNotNull(it.wire, it.endpoint, it.medicalCandidate) } +
        issues.filterNotNull()).sortedWith(RawJson.codePointComparator)
    val ranks = keys.withIndex().associate { it.value to it.index }
    fun optional(value: String?): Any = value?.let(ranks::getValue) ?: JSONObject.NULL
    val rows = JSONArray(records.map {
        JSONArray().put(ranks.getValue(it.wire)).put(optional(it.endpoint)).put(optional(it.medicalCandidate))
    })
    val control = JSONArray().put("android-raw-manifest-accounting").put(ranks.getValue(medical))
        .put(JSONArray(definitions.map(ranks::getValue))).put(rows).put(JSONArray(issues.map(::optional)))
    return RawAccountingFrame(control, RawAccountingRanks(
        keys, records.map { it.wire }.distinct().sortedWith(RawJson.codePointComparator),
        definitions.sortedWith(RawJson.codePointComparator),
    ))
}

internal data class RawPreviewManifestAccounting(
    val recordCount: Long,
    val issueCount: Long,
    val typeCounts: List<RawTypeCount>,
    val reportCounts: Map<String, Pair<Long, Long>>,
)

internal fun decodeRawPreviewManifestAccounting(
    reply: JsonArray,
    ranks: RawAccountingRanks,
    recordCount: Long,
    issueCount: Long,
): RawPreviewManifestAccounting? {
    if (reply.size != 4 || reply[0] != JsonPrimitive(recordCount) || reply[1] != JsonPrimitive(issueCount)) return null
    val wires = reply[2] as? JsonArray ?: return null
    val reports = reply[3] as? JsonArray ?: return null
    if (wires.size != ranks.wireTypes.size || reports.size != ranks.reportTypes.size) return null
    fun count(fields: JsonArray, index: Int, limit: Long): Long? =
        (fields[index] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull?.toLong()?.takeIf { it in 0..limit }
    fun key(fields: JsonArray): String? {
        val rank = (fields[0] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
        return ranks.keys.getOrNull(rank)
    }
    val typeCounts = wires.mapIndexed { index, row ->
        val fields = row as? JsonArray ?: return null
        val wire = ranks.wireTypes[index]
        if (fields.size != 2 || key(fields) != wire) return null
        val count = count(fields, 1, recordCount)?.takeIf { it > 0 } ?: return null
        RawTypeCount(wire, count)
    }
    val reportCounts = reports.mapIndexed { index, row ->
        val fields = row as? JsonArray ?: return null
        val type = ranks.reportTypes[index]
        if (fields.size != 3 || key(fields) != type) return null
        type to ((count(fields, 1, recordCount) ?: return null) to (count(fields, 2, issueCount) ?: return null))
    }.toMap()
    if (typeCounts.sumOf { it.count } != recordCount || reportCounts.values.sumOf { it.first } > recordCount ||
        reportCounts.values.sumOf { it.second } > issueCount
    ) return null
    return RawPreviewManifestAccounting(recordCount, issueCount, typeCounts, reportCounts)
}

internal suspend fun selectRawPreviewManifestAccounting(
    context: Context,
    definitions: Set<String>,
    records: List<RawAccountingRecord>,
    issues: List<String?>,
    recordCount: Long,
    issueCount: Long,
): RawPreviewManifestAccounting? = runInterruptible(Dispatchers.IO) {
    if (records.size.toLong() != recordCount || issues.size.toLong() != issueCount) return@runInterruptible null
    val frame = rawAccountingFrame(definitions, records, issues) ?: return@runInterruptible null
    val selected = exchangeSyntheticRawPreview(context, frame.control) {
        decodeRawPreviewManifestAccounting(it, frame.ranks, recordCount, issueCount)
    }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-manifest-accounting:fallback" else "raw-manifest-accounting:selected")
    selected
}
