package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.core.HealthMdCoreReadiness
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Base64
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Isolated test request. No product binding or engine pin can enter this client. */
internal class SyntheticV6PreviewClient(private val factory: TypeScriptDailyShadowHostFactory) {
    suspend fun plan(
        data: HealthData,
        context: AndroidCaptureContext,
        ids: DailyAggregateExportIds,
        readiness: HealthMdCoreReadiness,
        registry: CoreMetricRegistrySnapshot,
        verifyTypedBytes: (ByteArray) -> Unit,
    ): ExportArtifactPlan = runInterruptible(Dispatchers.Default) {
        val request = typedInput(data, context, ids, readiness, registry)
        verifyTypedBytes(request.copyOf())
        val host = factory.create()
        var completed = false
        try {
            val bounded = object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val response = host.execute(controlJSON, chunkBase64)
                    if (controlJSON == PLAN_CONTROL) {
                        check(response.length <= MAXIMUM_RESPONSE_BYTES &&
                            response.encodeToByteArray().size <= MAXIMUM_RESPONSE_BYTES) {
                            "Synthetic v6 response exceeds bound"
                        }
                    }
                    return response
                }
            }
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(bounded)
            val result = transport.call("planWakeDateV6Preview", chunk = Base64.getEncoder().encodeToString(request))
            val plan = readPlan(result, ids, "health/${data.date}.json")
            check(transport.call("disposeSession") === JsonNull) { "Invalid synthetic v6 disposal" }
            completed = true
            plan
        } finally {
            try {
                if (!completed) host.cancel()
            } finally {
                host.close()
            }
        }
    }

    private fun typedInput(
        data: HealthData,
        context: AndroidCaptureContext,
        ids: DailyAggregateExportIds,
        readiness: HealthMdCoreReadiness,
        registry: CoreMetricRegistrySnapshot,
    ): ByteArray {
        val profile = AndroidExportProfile.android_sleep_v6
        val contract = profile.contractVersions
        val build = readiness.buildInfo
        check(readiness.isReady && readiness.selfTest.passed && readiness.selfTest.buildInfo == build &&
            build.coreApiVersion == 4u && build.renderProfileRevision == 2u) { "Incompatible synthetic v6 readiness" }
        check(registry.profileId == profile.name && registry.publicProfileId == profile.publicProfileId &&
            registry.publicSchema == "healthmd.health_data" && registry.publicSchemaVersion == profile.publicSchemaVersion &&
            registry.registryVersion == contract.registry && registry.registrySha256 == HEALTHMD_SLEEP_REGISTRY_SHA256 &&
            registry.profileRevision == 1u) { "Incompatible synthetic v6 registry" }
        check(context.zoneId.id == "America/Los_Angeles" && context.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
            context.exportProfileID == profile.publicProfileId && data.date.year in 1..9998) { "Invalid synthetic v6 clock" }
        requireId(ids.requestId)
        requireId(ids.sessionId)
        val steps = checkNotNull(data.activity.steps) { "Synthetic v6 steps are required" }
        val total = wholeSeconds(data.sleep.totalDuration)
        val light = wholeSeconds(data.sleep.lightSleep)
        check(steps > 0 && light <= total && data == HealthData(data.date,
            sleep = SleepData(totalDuration = total.seconds, lightSleep = light.seconds),
            activity = ActivityData(steps = steps))) { "Unsupported synthetic v6 facts" }

        // Native context owns the zone and date. The remaining literals are the frozen v6 rendering rules.
        val typed = buildJsonObject {
            put("schema", "healthmd.android_v6_wake_date_summary_json_preview")
            put("interface_version", 1)
            put("profile", registry.profileId)
            put("public_schema", registry.publicSchema)
            put("public_profile", registry.publicProfileId)
            put("public_schema_version", registry.publicSchemaVersion.toLong())
            put("core_api_version", build.coreApiVersion.toLong())
            put("semantic_input_version", contract.semanticInput.toLong())
            put("canonical_model_version", contract.canonicalModel.toLong())
            put("render_input_version", contract.renderInput.toLong())
            put("artifact_plan_version", contract.artifactPlan.toLong())
            put("registry_version", registry.registryVersion.toLong())
            put("registry_sha256", registry.registrySha256)
            put("profile_revision", registry.profileRevision.toLong())
            put("render_profile_revision", build.renderProfileRevision.toLong())
            put("calendar_timezone", context.zoneId.id)
            put("timestamp_timezone", "UTC")
            put("sleep_day_attribution", "morning_ends")
            put("sleep_owner_day_rule", "session_end_date")
            put("sleep_interval_clipping", "none")
            put("unit_system", "metric")
            put("request_id", ids.requestId)
            put("session_id", ids.sessionId)
            put("owner_date", data.date.toString())
            put("total_sleep_seconds", total)
            put("light_sleep_seconds", light)
            put("steps", steps)
        }.toString().encodeToByteArray()
        check(typed.size <= MAXIMUM_BYTES) { "Synthetic v6 frame exceeds bound" }
        return typed
    }

    private fun wholeSeconds(duration: Duration): Long {
        val seconds = duration.inWholeSeconds
        check(seconds in 1..(48 * 3600L) && duration == seconds.seconds) { "Invalid synthetic v6 duration" }
        return seconds
    }

    private fun requireId(value: String) {
        check(value.isNotEmpty() && value.length <= 128 &&
            value.none { it.isISOControl() || it in "/\\{}" }) { "Invalid synthetic v6 identity" }
        val encoder = StandardCharsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
        check(encoder.encode(CharBuffer.wrap(value)).remaining() <= 128) { "Synthetic v6 identity exceeds bound" }
    }

    private fun readPlan(result: JsonElement, ids: DailyAggregateExportIds, path: String): ExportArtifactPlan {
        val response = result.closed("plan", "chunkBase64")
        val plan = response.getValue("plan").closed(
            "schema", "artifact_plan_version", "request_id", "session_id", "profile", "items", "total_byte_count",
        )
        val profile = AndroidExportProfile.android_sleep_v6
        check(plan.text("schema") == ExportArtifactPlan.SCHEMA && plan.count("artifact_plan_version") == 2 &&
            plan.text("request_id") == ids.requestId && plan.text("session_id") == ids.sessionId &&
            plan.text("profile") == profile.name) { "Invalid synthetic v6 plan identity" }
        val items = plan.getValue("items") as? JsonArray ?: error("Invalid synthetic v6 items")
        val item = items.single().closed("artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256")
        check(item.text("relative_path") == path && item.text("media_type") == "application/json" &&
            item.text("write_mode") == "overwrite") { "Invalid synthetic v6 artifact metadata" }
        val byteCount = item.count("byte_count")
        val chunk = response.text("chunkBase64")
        check(byteCount in 1..MAXIMUM_BYTES && byteCount == plan.count("total_byte_count") &&
            chunk.length == (byteCount + 2) / 3 * 4) { "Invalid synthetic v6 artifact bound" }
        val content = Base64.getDecoder().decode(chunk)
        check(content.size == byteCount && Base64.getEncoder().encodeToString(content) == chunk) {
            "Invalid synthetic v6 artifact encoding"
        }
        return ExportArtifactPlan(ExportArtifactPlan.SCHEMA, 2u, ids.requestId, ids.sessionId, profile,
            listOf(ExportArtifactPlanItem(item.text("artifact_id"), path, "application/json",
                ExportArtifactWriteMode.overwrite, content, sha256 = item.text("sha256"))), byteCount.toULong())
    }

    private fun JsonElement.closed(vararg keys: String): JsonObject {
        val value = this as? JsonObject ?: error("Invalid synthetic v6 object")
        check(value.keys == keys.toSet()) { "Invalid synthetic v6 fields" }
        return value
    }

    private fun JsonObject.text(key: String): String {
        val value = getValue(key) as? JsonPrimitive ?: error("Invalid synthetic v6 string")
        check(value.isString) { "Invalid synthetic v6 string" }
        return value.content
    }

    private fun JsonObject.count(key: String): Int {
        val value = getValue(key) as? JsonPrimitive ?: error("Invalid synthetic v6 count")
        val count = value.content.toIntOrNull()
        check(!value.isString && count != null && value.content == count.toString()) { "Invalid synthetic v6 count" }
        return count
    }

    private companion object {
        const val MAXIMUM_BYTES = 2048
        const val MAXIMUM_RESPONSE_BYTES = 3072
        const val PLAN_CONTROL = """{"version":1,"op":"planWakeDateV6Preview"}"""
    }
}
