package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import java.math.BigDecimal
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** A compatibility spelling for one qualified retained v5 comparison. */
internal object V5ShadowRenderDecimalCompatibility {
    private class Owner(
        val data: HealthData,
        val customization: FormatCustomization,
        val metricSelection: MetricSelectionState,
    ) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(data: HealthData, saved: ExportSettings, block: suspend () -> T): T {
        if (!NativeTypeScriptSparseV5FramedPlanner.acceptsSettings(saved) || !supportsStepsAndBodyCapture(data)) return block()
        return withContext(Owner(data, saved.formatCustomization.frozenCopy(), saved.metricSelection)) { block() }
    }

    internal fun supportsStepsAndBodyCapture(data: HealthData): Boolean {
        val steps = data.activity.steps ?: return false
        val weight = data.body.weight ?: return false
        val height = data.body.height ?: return false
        val bmi = data.body.bmi ?: return false
        return data.date.year in 1..9998 && steps > 0 && listOf(weight, height, bmi).all { it.isFinite() && it > 0 } &&
            data == HealthData(data.date, activity = ActivityData(steps = steps),
                body = BodyData(weight = weight, height = height, bmi = bmi))
    }

    suspend fun equivalentInput(request: FrozenDailyAggregateExportRequest, input: ExportRenderInput): ExportRenderInput? {
        val owner = currentCoroutineContext()[Owner] ?: return null
        val capture = request.captureContext ?: return null
        val date = owner.data.date.toString()
        if (request.data != owner.data || request.profile != AndroidExportProfile.android_analytical_v5 ||
            request.mode != ExportEngineMode.shadow || request.suppliedPin != null ||
            capture.zoneId.id != "UTC" || capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            (capture.exportProfileID != null && capture.exportProfileID != request.profile.publicProfileId) ||
            request.formats.singleOrNull() != ExportFormat.JSON || request.detail.any ||
            !request.includeMetadata || !request.groupByCategory || request.includeGranularData ||
            request.customization != owner.customization || request.metricSelection != owner.metricSelection ||
            input.pin.renderProfileRevision != 2u || input.pin.registrySha256 != NativeTypeScriptSparseV5FramedPlanner.REGISTRY ||
            request.relativePath(ExportFormat.JSON) != "health/$date.json") return null

        val semanticBytes = input.semanticResultBytes()
        val day = oneDay(Json.parseToJsonElement(semanticBytes.decodeToString()) as? JsonObject, date) ?: return null
        val facts = day["values"] as? JsonArray ?: return null
        val height = heightEntry(facts) ?: return null
        if (text(height, "semantic_id") != "height" || text(height, "aggregation") != "pass_through") return null
        val value = height["value"] as? JsonObject ?: return null
        val number = value["number"] as? JsonObject ?: return null
        if (text(value, "value_type") != "number" || text(number, "representation") != "binary64") return null
        val bits = text(number, "bits")?.takeIf { it.length == 16 }?.toULongOrNull(16)?.toLong() ?: return null

        val original = input.renderBatches().singleOrNull()?.decodeToString() ?: return null
        val batch = Json.parseToJsonElement(original) as? JsonObject ?: return null
        // Re-encoding this application-owned batch must preserve its existing byte representation.
        if (batch.toString() != original) return null
        val renderDay = oneDay(batch, date) ?: return null
        val metrics = renderDay["metrics"] as? JsonArray ?: return null
        val metric = heightEntry(metrics) ?: return null
        val primitive = (metric["public_value"] as? JsonPrimitive)?.takeUnless { it.isString } ?: return null
        val decimal = alternateDecimal(primitive.content, bits) ?: return null

        val newMetric = JsonObject(metric + ("public_value" to Json.parseToJsonElement(decimal)))
        val newMetrics = JsonArray(metrics.map { if (it === metric) newMetric else it })
        val newDay = JsonObject(renderDay + ("metrics" to newMetrics))
        val equivalent = JsonObject(batch + ("days" to JsonArray(listOf(newDay)))).toString().encodeToByteArray()
        return ExportRenderInput(
            input.pin, input.requestId, input.sessionId, input.configurationBytes(), semanticBytes, listOf(equivalent),
        )
    }

    private fun oneDay(obj: JsonObject?, date: String): JsonObject? =
        ((obj?.get("days") as? JsonArray)?.singleOrNull() as? JsonObject)
            ?.takeIf { text(it, "owner_date") == date }

    private fun heightEntry(items: JsonArray): JsonObject? =
        items.filterIsInstance<JsonObject>().singleOrNull { text(it, "output_key") == "height_m" }

    private fun text(obj: JsonObject, name: String): String? =
        (obj[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    internal fun alternateDecimal(original: String, bits: Long): String? {
        val value = Double.fromBits(bits)
        // Never repair a token that would change the value under correct binary64 rounding.
        if (!value.isFinite() || value <= 0 || original != value.toString() ||
            original.toDoubleOrNull()?.toRawBits() != bits) return null
        val nearest = BigDecimal.valueOf(value)
        val exact = BigDecimal(value)
        val unit = nearest.ulp()
        return listOf(nearest.add(unit), nearest.subtract(unit))
            .map { it.toPlainString() }
            .filter { it.toDoubleOrNull()?.toRawBits() == bits }
            .minByOrNull { BigDecimal(it).subtract(exact).abs() }
    }
}
