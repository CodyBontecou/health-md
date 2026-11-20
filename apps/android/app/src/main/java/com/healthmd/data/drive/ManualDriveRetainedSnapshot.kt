package com.healthmd.data.drive

import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.ExportMode
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Private read-only compatibility for protected, already staged manual Drive uploads. */
internal class ManualDriveRetainedSnapshot private constructor(
    private val output: AndroidExportSettingsSnapshot,
    private val rawOutput: String,
    private val providerAuthority: HealthProviderCaptureAuthority,
) {
    fun matchesRequest(settings: ExportSettings): Boolean {
        val context = checkNotNull(output.sleepCaptureContext)
        if (settings.executionProviderCaptureAuthority?.let { it != providerAuthority } == true ||
            (settings.executionProviderCaptureAuthorityIsFrozen && settings.executionProviderCaptureAuthority == null) ||
            settings.executionSleepCaptureContext?.let { it != context } == true ||
            (settings.executionSleepCaptureAuthorityIsFrozen && settings.executionSleepCaptureContext == null) ||
            settings.executionEnginePin?.let { it != output.enginePin } == true ||
            (settings.executionEngineAuthorityIsFrozen && settings.executionEnginePin != output.enginePin)
        ) return false
        return try {
            val projected = AndroidExportSettingsSnapshot.capture(
                settings.copy(executionProviderCaptureAuthority = null),
                output.enginePin, context.zoneId, context,
            )
            AndroidExportSettingsSnapshotCodec.encodeCanonical(projected) == rawOutput
        } catch (_: IllegalArgumentException) {
            false
        }
    }

    companion object {
        private const val SCHEMA = "healthmd.drive.manual_resume"
        // JSON string quoting can at most double the bounded canonical output settings.
        // The remaining 32 KiB covers owner fields and at most 32 bounded provider IDs/grants.
        private const val MAX_BYTES = 2 * AndroidExportSettingsSnapshotCodec.MAX_CANONICAL_JSON_BYTES + 32 * 1024
        private val fields = setOf("destination_fingerprint", "destination_id", "operation_id",
            "output_settings", "provider_authority", "schema", "version")
        private val json = Json { encodeDefaults = true }

        fun claims(raw: String?): Boolean {
            if (raw == null) return false
            // Exact canonical prefix recognizes a truncated or oversized owned payload without parsing.
            if (raw.trimStart().startsWith("{\"schema\":\"$SCHEMA\"")) return true
            if (raw.length > MAX_BYTES || raw.encodeToByteArray().size > MAX_BYTES) return false
            return try {
                Json.parseToJsonElement(raw).jsonObject["schema"] == JsonPrimitive(SCHEMA)
            } catch (_: IllegalArgumentException) {
                false
            }
        }

        fun read(journal: GoogleDriveOperationJournal): ManualDriveRetainedSnapshot? {
            val raw = journal.settingsSnapshotJson ?: return null
            if (journal.version != GoogleDriveOperationJournal.CURRENT_VERSION || journal.source != "manual" ||
                journal.profileId != null || raw.length > MAX_BYTES
            ) return null
            val bytes = raw.encodeToByteArray()
            if (bytes.size > MAX_BYTES || sha256Hex(bytes) != journal.settingsSnapshotSha256) return null
            return try {
                val value = json.parseToJsonElement(raw).jsonObject
                if (value.keys != fields || value["schema"] != JsonPrimitive(SCHEMA) ||
                    value["version"] != JsonPrimitive(1) ||
                    value["operation_id"] != JsonPrimitive(journal.operationId) ||
                    value["destination_id"] != JsonPrimitive(journal.destinationId) ||
                    value["destination_fingerprint"] != JsonPrimitive(journal.destinationFingerprint)
                ) return null

                val outputField = value.getValue("output_settings").jsonPrimitive
                if (!outputField.isString) return null
                val output = AndroidExportSettingsSnapshotCodec.decode(outputField.content)
                val clock = output.sleepCaptureContext ?: return null
                if (output.version != AndroidExportSettingsSnapshot.CAPTURE_AUTHORITY_VERSION ||
                    output.exportMode != ExportMode.COMPATIBILITY || output.exportTarget != ExportTarget.GOOGLE_DRIVE ||
                    output.scheduledExportTarget != ExportTarget.DEVICE_FOLDER ||
                    output.exportProfile != AndroidExportProfile.android_frozen_v4 || output.providerCaptureAuthority != null ||
                    journal.rendererPin !in setOf("android-frozen-v4:legacy", "android-frozen-v4:shadow", "android-frozen-v4:rust") ||
                    output.enginePin?.let { journal.rendererPin != "android-frozen-v4:${it.engine.name}" } == true ||
                    clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
                    clock.exportProfileID?.let { it != output.exportProfile.publicProfileId } == true
                ) return null

                val provider = json.decodeFromJsonElement(
                    HealthProviderCaptureAuthority.serializer(), value.getValue("provider_authority"),
                ).validatedCopy()
                if (provider.providerIds.isEmpty()) return null
                val providerJson = json.encodeToJsonElement(HealthProviderCaptureAuthority.serializer(), provider).jsonObject
                val canonicalProvider = JsonObject((providerJson + ("connectionIds" to
                    JsonObject(providerJson.getValue("connectionIds").jsonObject.toSortedMap()))).toSortedMap())
                val fieldsAfterSchema = (value - "schema" + ("provider_authority" to canonicalProvider)).toSortedMap()
                val canonical = JsonObject(linkedMapOf("schema" to JsonPrimitive(SCHEMA)) + fieldsAfterSchema).toString()
                if (raw != canonical) return null
                ManualDriveRetainedSnapshot(output, outputField.content, provider)
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}
