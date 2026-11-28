package com.healthmd.rawexport

import android.util.Log
import com.healthmd.data.export.RawPreviewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.json.JSONArray

internal data class RawPreviewMetricRanks(val selected: List<Int>, val inventory: List<List<Int>>)

internal fun rawPreviewMetricRanks(
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
): RawPreviewMetricRanks? {
    if (definitions.size !in 1..128 || request.selectedMetricIds.size > 256 ||
        definitions.sumOf { it.metricIds.size.toLong() } > 1024) return null
    val metrics = (request.selectedMetricIds + definitions.flatMap { it.metricIds })
        .withIndex().associate { it.value to it.index }
    if (metrics.size > 256) return null
    return RawPreviewMetricRanks(request.selectedMetricIds.map(metrics::getValue),
        definitions.map { it.metricIds.map(metrics::getValue) })
}

internal fun decodeRawPreviewTypeScope(reply: JsonArray, expected: Set<Int>): Set<Int>? {
    val values = reply.singleOrNull() as? JsonArray ?: return null
    if (values.size != expected.size) return null
    val ranks = LinkedHashSet<Int>()
    for (value in values) {
        val rank = (value as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: return null
        if (rank !in expected || !ranks.add(rank)) return null
    }
    return ranks
}

internal suspend fun selectSyntheticRawTypeScope(
    host: RawPreviewHost,
    request: RawSnapshotRequest,
    definitions: List<RawProviderTypeDefinition>,
): Set<Int> = runInterruptible(Dispatchers.IO) {
    val expected = definitions.indices.filterTo(linkedSetOf()) { RawExportTypeCatalog.isSelected(definitions[it], request) }
    val ranks = rawPreviewMetricRanks(request, definitions) ?: return@runInterruptible expected
    val inventory = JSONArray(ranks.inventory.mapIndexed { rank, metrics -> JSONArray().put(rank).put(JSONArray(metrics)) })
    val frame = JSONArray().put("android-raw-type-scope-v1")
        .put(request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES).put(JSONArray(ranks.selected)).put(inventory)
    val selected = exchangeRawPreviewReportFrame(host, frame) { decodeRawPreviewTypeScope(it, expected) }
    Log.d("ComposerDraftShadow", if (selected == null) "raw-type-scope:fallback" else "raw-type-scope:selected")
    selected ?: expected
}
