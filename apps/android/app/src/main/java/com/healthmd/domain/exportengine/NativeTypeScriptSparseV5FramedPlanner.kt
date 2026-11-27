package com.healthmd.domain.exportengine

import com.healthmd.BuildConfig
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.*

/** Candidate for a single captured v5 steps export. The caller owns capture provenance and writes. */
internal class NativeTypeScriptSparseV5FramedPlanner(
    private val hostFactory: TypeScriptDailyShadowHostFactory,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
) {
    internal suspend fun plan(
        request: FrozenDailyAggregateExportRequest,
        savedSettings: ExportSettings,
        registry: CoreMetricRegistrySnapshot,
    ): ExportArtifactPlan = planScoped(request, savedSettings, Scope.JSON, registry)

    internal suspend fun planJsonCsv(
        request: FrozenDailyAggregateExportRequest,
        savedSettings: ExportSettings,
        registry: CoreMetricRegistrySnapshot,
    ): ExportArtifactPlan = planScoped(request, savedSettings, Scope.JSON_CSV, registry)

    internal suspend fun planForeground(
        request: FrozenDailyAggregateExportRequest,
        savedSettings: ExportSettings,
        registry: CoreMetricRegistrySnapshot,
    ): ExportArtifactPlan =
        if (acceptsJsonCsvSettings(savedSettings)) planJsonCsv(request, savedSettings, registry)
        else plan(request, savedSettings, registry)

    /** Sparse steps use the artifact envelope's fixed registry pin and do not consume registry rows. */
    internal suspend fun planFrozenForeground(
        request: FrozenDailyAggregateExportRequest,
        savedSettings: ExportSettings,
    ): ExportArtifactPlan = planScoped(request, savedSettings,
        if (acceptsJsonCsvSettings(savedSettings)) Scope.JSON_CSV else Scope.JSON, registry = null)

    private enum class Scope(val operation: String, val schema: String, val formats: List<ExportFormat>) {
        JSON("planSparseV5", "healthmd.android_v5_sparse_steps_json_shadow", listOf(ExportFormat.JSON)),
        JSON_CSV("planSparseV5JsonCsv", "healthmd.android_v5_sparse_steps_json_csv_shadow",
            listOf(ExportFormat.JSON, ExportFormat.CSV)),
    }

    private suspend fun planScoped(
        request: FrozenDailyAggregateExportRequest,
        savedSettings: ExportSettings,
        scope: Scope,
        registry: CoreMetricRegistrySnapshot?,
    ): ExportArtifactPlan = runInterruptible(dispatcher) {
        registry?.let(::validateRegistry)
        val accepted = admit(request, savedSettings, scope)
        var client: TypeScriptDailyShadowHostClient? = null
        var completed = false
        try {
            client = hostFactory.create()
            // Reuse the qualified codec/strict duplicate-key envelope validation and fixed
            // domain/host error mapping; never fall back to the old plaintext stdio entry.
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(
                if (scope == Scope.JSON_CSV) boundedPairResponse(client) else client,
            )
            val result = transport.call(scope.operation, chunk = Base64.getEncoder().encodeToString(accepted.bytes))
                .objectWith("plan", if (scope == Scope.JSON_CSV) "chunksBase64" else "chunkBase64")
            val plan = readPlan(result, accepted, scope)
            if (transport.call("disposeSession") !== JsonNull) invalid()
            completed = true
            plan
        } catch (error: Exception) {
            preserveInterruption(error)
            if (error is TypeScriptDailyShadowException) throw error
            fail(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
        } finally {
            client?.let { owned ->
                if (!completed) try { owned.cancel() } catch (_: Exception) { /* preserve original fixed failure */ }
                try { owned.close() } catch (_: Exception) { /* never leak native provider diagnostics */ }
            }
        }
    }

    private fun boundedPairResponse(owned: TypeScriptDailyShadowHostClient) =
        object : TypeScriptDailyShadowHostClient by owned {
            override fun execute(controlJSON: String, chunkBase64: String): String {
                val response = owned.execute(controlJSON, chunkBase64)
                // An oversized reply is passed as malformed to the existing fixed envelope mapper.
                return response.takeIf { it.length <= PAIR_RESPONSE_BYTES &&
                    it.toByteArray(StandardCharsets.UTF_8).size <= PAIR_RESPONSE_BYTES }.orEmpty()
            }
        }

    private data class Accepted(val bytes: ByteArray, val requestId: String, val sessionId: String, val date: String, val steps: String)

    private fun validateRegistry(registry: CoreMetricRegistrySnapshot) {
        if (registry.profileId != "android_analytical_v5" || registry.publicProfileId != "android-analytical-v5" ||
            registry.publicSchema != "healthmd.health_data" || registry.publicSchemaVersion != 5u ||
            registry.registryVersion != 1u || registry.registrySha256 != REGISTRY || registry.profileRevision != 1u) unsupported()
    }

    private fun admit(request: FrozenDailyAggregateExportRequest, saved: ExportSettings, scope: Scope): Accepted {
        val clock = request.captureContext
        val settingsAccepted = if (scope == Scope.JSON) acceptsSettings(saved) else acceptsJsonCsvSettings(saved)
        if (!settingsAccepted ||
            request.profile != AndroidExportProfile.android_analytical_v5 || request.mode != ExportEngineMode.shadow ||
            request.suppliedPin != null || clock == null || clock.zoneId.id != "UTC" ||
            clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            clock.exportProfileID !in setOf(null, "android-analytical-v5") ||
            request.formats != scope.formats || request.includeGranularData ||
            request.detail != saved.exportDetailSelection() || request.metricSelection != saved.metricSelection ||
            request.customization != saved.formatCustomization || request.includeMetadata != saved.includeMetadata ||
            request.groupByCategory != saved.groupByCategory) unsupported()
        val date = request.data.date.toString()
        if (date.length != 10 || request.data.date.year !in 1..9998) unsupported()
        // Int? is the owning Kotlin scalar, never parsed from raw JSON or promoted from Double.
        val steps: Int = request.data.activity.steps ?: unsupported()
        if (!acceptsData(request.data)) unsupported()
        if (request.aggregateSubfolder != "health" || request.baseName != date ||
            scope.formats.any { request.relativePath(it) != path(date, it) }) unsupported()
        val requestId = checkedId(request.ids.requestId)
        val sessionId = checkedId(request.ids.sessionId)
        val input = buildJsonObject {
            put("schema", scope.schema)
            put("request_id", requestId); put("session_id", sessionId)
            put("profile", "android_analytical_v5"); put("owner_date", date)
            put("calendar_timezone", "UTC"); put("sleep_attribution", "NIGHT_BEGINS")
            put("display_units", "imperial"); put("steps_decimal", steps.toString())
            put("interface_version", 1)
            if (scope == Scope.JSON_CSV) {
                put("formats", JsonArray(listOf(JsonPrimitive("json"), JsonPrimitive("csv"))))
            }
            put("registry_version", 1); put("registry_sha256", REGISTRY)
            put("profile_revision", 1); put("render_profile_revision", 2)
        }
        val bytes = strictBytes(input.toString())
        if (bytes.size > 2048) fail(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
        return Accepted(bytes, requestId, sessionId, date, steps.toString())
    }

    private fun path(date: String, format: ExportFormat): String = "health/$date.${format.fileExtension}"

    private fun readPlan(result: JsonObject, accepted: Accepted, scope: Scope): ExportArtifactPlan {
        val plan = result.getValue("plan").objectWith("schema", "artifact_plan_version", "request_id", "session_id", "profile", "items", "total_byte_count")
        if (plan.text("schema") != ExportArtifactPlan.SCHEMA || plan.integer("artifact_plan_version", 1) != 1 ||
            plan.text("request_id") != accepted.requestId || plan.text("session_id") != accepted.sessionId ||
            plan.text("profile") != "android_analytical_v5") invalid()
        val items = plan.getValue("items") as? JsonArray ?: invalid()
        if (items.size != scope.formats.size) invalid()
        val chunks = if (scope == Scope.JSON) listOf(result.text("chunkBase64")) else {
            val pair = result.getValue("chunksBase64") as? JsonArray ?: invalid()
            if (pair.size != scope.formats.size) invalid()
            pair.map { value ->
                val chunk = value as? JsonPrimitive ?: invalid()
                if (!chunk.isString) invalid()
                chunk.content
            }
        }
        val total = plan.integer("total_byte_count", 2048)
        val itemCounts = items.map {
            it.objectWith("artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256")
                .integer("byte_count", 2048)
        }
        if (itemCounts.any { it == 0 } || itemCounts.sum() != total) invalid()
        // The native item/plan constructors independently check SHA, length, and artifact ID.
        return try {
            val artifacts = scope.formats.mapIndexed { index, format ->
                readArtifact(items[index], chunks[index], itemCounts[index], format, accepted)
            }
            ExportArtifactPlan(ExportArtifactPlan.SCHEMA, 1u, accepted.requestId, accepted.sessionId,
                AndroidExportProfile.android_analytical_v5, artifacts, total.toULong())
        } catch (_: ExportArtifactPlanValidationException) { fail(TypeScriptDailyShadowFailureReason.INVALID_PLAN) }
    }

    private fun readArtifact(
        descriptor: JsonElement, encoded: String, count: Int, format: ExportFormat, accepted: Accepted,
    ): ExportArtifactPlanItem {
        val item = descriptor.objectWith("artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256")
        val path = path(accepted.date, format)
        val media = if (format == ExportFormat.JSON) "application/json" else "text/csv; charset=utf-8"
        if (item.text("relative_path") != path || item.text("media_type") != media || item.text("write_mode") != "overwrite") invalid()
        if (encoded.length != (count + 2) / 3 * 4) invalid()
        val content = try { Base64.getDecoder().decode(encoded) } catch (_: IllegalArgumentException) { invalid() }
        if (content.size != count || Base64.getEncoder().encodeToString(content) != encoded) invalid()
        val bodyText = try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(content)).toString()
        } catch (_: Exception) { invalid() }
        if (format == ExportFormat.JSON) validateJsonArtifact(bodyText, accepted) else validateCsvArtifact(bodyText, accepted)
        val digest = item.text("sha256")
        val id = item.text("artifact_id")
        if (!Regex("[a-f0-9]{64}").matches(digest) || !Regex("[a-f0-9]{64}").matches(id)) invalid()
        return ExportArtifactPlanItem(id, path, media, ExportArtifactWriteMode.overwrite, content, sha256 = digest)
    }

    private fun validateJsonArtifact(bodyText: String, accepted: Accepted) {
        try { com.healthmd.typescripthost.DailyShadowResponseValidator.validateJson(bodyText, 2048) }
        catch (_: com.healthmd.typescripthost.DailyShadowResponseValidator.Failure) { invalid() }
        val body = Json.parseToJsonElement(bodyText).objectWith("date", "type", "units", "schemaProfile", "schemaVersion", "activity")
        if (body.text("date") != accepted.date || body.text("type") != "health-data" || body.text("units") != "imperial" ||
            body.text("schemaProfile") != "android-analytical-v5" || body.integer("schemaVersion", 5) != 5) invalid()
        val steps = body.getValue("activity").objectWith("steps").getValue("steps") as? JsonPrimitive ?: invalid()
        if (steps.isString || steps.content != accepted.steps) invalid()
    }

    private fun validateCsvArtifact(bodyText: String, accepted: Accepted) {
        if (bodyText.split('\n') != listOf(
                "Date,Category,Metric,Value,Unit,Timestamp",
                "${accepted.date},Metadata,Schema Profile,android-analytical-v5,,",
                "${accepted.date},Activity,Steps,${accepted.steps},count,",
                "",
            )) invalid()
    }

    private fun checkedId(value: String): String {
        if (value.isEmpty() || value.length > 128 || value.any { it in "/\\{}" || it.code in 0..31 || it.code in 127..159 } ||
            strictBytes(value).size > 128) unsupported()
        return value
    }
    private fun strictBytes(value: String): ByteArray = try {
        val buffer = StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value))
        ByteArray(buffer.remaining()).also { buffer.get(it) }
    } catch (_: Exception) { invalid() }
    private fun JsonElement.objectWith(vararg keys: String): JsonObject {
        val obj = this as? JsonObject ?: invalid()
        if (obj.keys != keys.toSet()) invalid()
        return obj
    }
    private fun JsonObject.text(key: String): String {
        val value = get(key) as? JsonPrimitive ?: invalid()
        if (!value.isString) invalid()
        return value.content
    }
    private fun JsonObject.integer(key: String, maximum: Int): Int {
        val value = get(key) as? JsonPrimitive ?: invalid()
        if (value.isString || !Regex("0|[1-9][0-9]{0,3}").matches(value.content)) invalid()
        return value.content.toIntOrNull()?.takeIf { it <= maximum } ?: invalid()
    }
    private fun preserveInterruption(error: Exception) {
        if (error is CancellationException || error is InterruptedException) throw error
        if (Thread.currentThread().isInterrupted) throw InterruptedException("shadow operation interrupted")
    }
    private fun invalid(): Nothing = fail(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
    private fun unsupported(): Nothing = fail(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
    private fun fail(reason: TypeScriptDailyShadowFailureReason): Nothing = throw TypeScriptDailyShadowException(reason)
    companion object {
        private val settings = ExportSettings(
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL),
        )

        private val jsonCsvSettings = settings.copy(exportFormats = setOf(ExportFormat.JSON, ExportFormat.CSV))
        private const val PAIR_RESPONSE_BYTES = 2048

        fun isEnabled() = BuildConfig.EXPORT_ENGINE_DEBUGGABLE && BuildConfig.EXPORT_ENGINE_ANDROID_ANALYTICAL_V5 == "shadow"

        fun acceptsSettings(original: ExportSettings) = isEnabled() && original == settings

        fun acceptsJsonCsvSettings(original: ExportSettings) =
            isEnabled() && original == jsonCsvSettings && original.selectedExportFormats.toList() == Scope.JSON_CSV.formats

        fun acceptsCapture(data: HealthData, saved: ExportSettings): Boolean =
            (acceptsSettings(saved) || acceptsJsonCsvSettings(saved)) && acceptsData(data)

        fun acceptsData(data: HealthData): Boolean {
            val steps = data.activity.steps ?: return false
            return data.date.year in 1..9998 && steps > 0 &&
                data == HealthData(data.date, activity = ActivityData(steps = steps))
        }
        const val REGISTRY = "56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99"
    }
}
