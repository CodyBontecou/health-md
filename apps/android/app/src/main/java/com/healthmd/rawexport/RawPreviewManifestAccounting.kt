package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.data.export.exchangeSyntheticRawPreview
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.json.JSONArray
import org.json.JSONObject

internal data class RawAccountingRecord(val wire: String, val endpoint: String?, val medicalCandidate: String?)

internal const val RAW_PREVIEW_ACCOUNTING_MAXIMUM_ROWS = 128
private const val ABSENT_RANK = -1

internal data class RawAccountingRecordRanks(val wire: Int, val endpoint: Int?, val medicalCandidate: Int?)

internal class RawAccountingFrame(
    private val medical: Int,
    private val declarations: List<Int>,
    private val records: List<RawAccountingRecordRanks>,
    private val issues: List<Int?>,
    val ranks: RawAccountingRanks,
) {
    fun legacyControl(): JSONArray {
        fun optional(value: Int?): Any = value ?: JSONObject.NULL
        val rows = JSONArray(records.map {
            JSONArray().put(it.wire).put(optional(it.endpoint)).put(optional(it.medicalCandidate))
        })
        return JSONArray().put("android-raw-manifest-accounting").put(medical)
            .put(JSONArray(declarations)).put(rows).put(JSONArray(issues.map(::optional)))
    }

    fun rankChunk(): String {
        // Unsigned row counts followed by little-endian ranks. Null occupies the reserved 0xffff word.
        val frame = ByteBuffer.allocate(5 + (declarations.size + records.size * 3 + issues.size) * 2)
            .order(ByteOrder.LITTLE_ENDIAN)
            .put(declarations.size.toByte()).put(records.size.toByte()).put(issues.size.toByte())
            .putShort(medical.toShort())
        declarations.forEach { frame.putShort(it.toShort()) }
        records.forEach {
            frame.putShort(it.wire.toShort()).putShort((it.endpoint ?: ABSENT_RANK).toShort())
                .putShort((it.medicalCandidate ?: ABSENT_RANK).toShort())
        }
        issues.forEach { frame.putShort((it ?: ABSENT_RANK).toShort()) }
        return Base64.getEncoder().encodeToString(frame.array())
    }
}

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
    if (definitions.size > RAW_PREVIEW_ACCOUNTING_MAXIMUM_ROWS ||
        records.size > RAW_PREVIEW_ACCOUNTING_MAXIMUM_ROWS || issues.size > RAW_PREVIEW_ACCOUNTING_MAXIMUM_ROWS
    ) return null
    val medical = "medical_resource"
    val keys = (definitions + medical + records.flatMap { listOfNotNull(it.wire, it.endpoint, it.medicalCandidate) } +
        issues.filterNotNull()).sortedWith(RawJson.codePointComparator)
    val ranks = keys.withIndex().associate { it.value to it.index }
    return RawAccountingFrame(
        ranks.getValue(medical),
        definitions.map(ranks::getValue),
        records.map { RawAccountingRecordRanks(
            ranks.getValue(it.wire), it.endpoint?.let(ranks::getValue), it.medicalCandidate?.let(ranks::getValue),
        ) },
        issues.map { it?.let(ranks::getValue) },
        RawAccountingRanks(
            keys, records.map { it.wire }.distinct().sortedWith(RawJson.codePointComparator),
            definitions.sortedWith(RawJson.codePointComparator),
        ),
    )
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
    val control = JSONArray().put("android-raw-manifest-accounting-ranks-v1")
    val selected = exchangeSyntheticRawPreview(context, control, frame.rankChunk()) {
        decodeRawPreviewManifestAccounting(it, frame.ranks, recordCount, issueCount)
    }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-manifest-accounting:fallback" else "raw-manifest-accounting:selected")
    selected
}
