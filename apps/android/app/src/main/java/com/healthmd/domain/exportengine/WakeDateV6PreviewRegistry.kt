package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.CoreRegistryCategory
import com.healthmd.core.CoreRegistryMetric
import com.healthmd.core.CoreRegistryOutput
import com.healthmd.core.CoreRegistryUnavailableMetric
import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.typescripthost.HealthMdRegistryHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Registry access for the explicitly injected v6 preview. It has no native-core fallback. */
internal object WakeDateV6PreviewRegistry {
    private const val SNAPSHOT_BYTES = 97_673
    private const val SNAPSHOT_SHA256 = "8f40c2c5f53f7830fd1e1fe487a2dc9fb466583c80b439fd3a94fcac02f3a19a"
    private const val REQUEST = """{"profile_id":"android_sleep_v6","registry_version":2,"registry_sha256":"$HEALTHMD_SLEEP_REGISTRY_SHA256"}"""

    suspend fun read(context: Context): CoreMetricRegistrySnapshot = runInterruptible(Dispatchers.IO) {
        HealthMdRegistryHost(context).use { host -> decode(host.execute(REQUEST)) }
    }

    internal fun decode(response: String): CoreMetricRegistrySnapshot =
        decodePinnedPreviewRegistry(response, SNAPSHOT_BYTES, SNAPSHOT_SHA256)
}

/** Exact packaged registry for v5 captured previews. */
internal object AnalyticalV5PreviewRegistry {
    internal const val REQUEST =
        """{"profile_id":"android_analytical_v5","registry_version":1,"registry_sha256":"${NativeTypeScriptSparseV5FramedPlanner.REGISTRY}"}"""

    suspend fun read(context: Context): CoreMetricRegistrySnapshot = runInterruptible(Dispatchers.IO) {
        HealthMdRegistryHost(context).use { host -> decode(host.execute(REQUEST)) }
    }

    internal fun decode(response: String): CoreMetricRegistrySnapshot = decodePinnedPreviewRegistry(
        response, 97_915, "67e9685367118db0f006210681696d931012a434aa55fec05b2e1250fb0ba99b",
    )
}

internal object FrozenV4ApiPreviewRegistry {
    internal const val REQUEST =
        """{"profile_id":"android_frozen_v4","registry_version":1,"registry_sha256":"$HEALTHMD_CORE_REGISTRY_SHA256"}"""

    fun read(context: Context): CoreMetricRegistrySnapshot =
        HealthMdRegistryHost(context).use { host -> decode(host.execute(REQUEST)) }

    internal fun decode(response: String): CoreMetricRegistrySnapshot = decodePinnedPreviewRegistry(
        response, 98_147, "458df7e9e4de5ec8dd272e5dacfe90934f264d49ad099d276dd27bdf71deb99f",
    )
}

private fun decodePinnedPreviewRegistry(response: String, size: Int, digest: String): CoreMetricRegistrySnapshot {
    // Pin the complete response to the independent native registry oracle before trusting any row.
    check(response.length <= size)
    val bytes = response.encodeToByteArray()
    check(bytes.size == size && sha256Hex(bytes) == digest)
    return registrySnapshot(Json.parseToJsonElement(response).jsonObject.getValue("snapshot").jsonObject)
}

private fun registrySnapshot(root: JsonObject) = CoreMetricRegistrySnapshot(
    registryVersion = root.uint("registry_version"), registrySha256 = root.string("registry_sha256"),
    profileId = root.string("profile_id"), publicProfileId = root.string("public_profile_id"),
    publicSchema = root.string("public_schema"), publicSchemaVersion = root.uint("public_schema_version"),
    profileRevision = root.uint("profile_revision"),
    categories = root.getValue("categories").jsonArray.map { value -> value.jsonObject.let {
        CoreRegistryCategory(it.string("category_id"), it.string("label_key"), it.uint("ordinal"))
    } },
    metrics = root.getValue("metrics").jsonArray.map { value -> value.jsonObject.let {
        CoreRegistryMetric(it.string("semantic_id"), it.string("selection_id"), it.string("label_key"),
            it.string("reference_name"), it.string("category_id"), it.string("unit"), it.string("kind"),
            it.string("source_aggregation"), it.boolean("default_enabled"), it.boolean("archive_only"),
            it.string("availability_key"), it.string("authorization_key"), it.string("capability_id"),
            it.string("source_selector"), it.strings("related_semantic_ids"), it.uint("ordinal"))
    } },
    unavailableMetrics = root.getValue("unavailable_metrics").jsonArray.map { value -> value.jsonObject.let {
        CoreRegistryUnavailableMetric(it.string("selection_id"), it.string("category_id"), it.string("label_key"), it.string("reason_key"))
    } },
    outputs = root.getValue("outputs").jsonArray.map { value -> value.jsonObject.let {
        CoreRegistryOutput(it.strings("selection_ids"), it.string("surface"), it.string("key"), it.string("unit"),
            it.string("daily_aggregation"), it.string("rollup"), it.string("alias_kind"), it.boolean("platform_native"),
            it.string("condition"), it.boolean("enabled_by_default"), it.uint("ordinal"))
    } },
)

private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
private fun JsonObject.uint(key: String) = string(key).toUInt()
private fun JsonObject.boolean(key: String) = getValue(key).jsonPrimitive.boolean
private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
