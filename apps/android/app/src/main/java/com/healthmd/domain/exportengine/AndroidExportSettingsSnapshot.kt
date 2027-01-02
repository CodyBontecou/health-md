package com.healthmd.domain.exportengine

import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.BulletStyle
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.DailyRecordSchemaProfile
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportDetailOverrides
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.FrontmatterKeyStyle
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.ExportMode
import java.nio.charset.StandardCharsets
import java.time.ZoneId
import java.util.Collections
import java.util.LinkedHashMap
import java.util.LinkedHashSet
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

/**
 * Immutable, non-secret output settings accepted for one Android scheduled export operation.
 *
 * Destination credentials, request headers, folder grants, schedule state, pending work, purchase
 * state, and execution history deliberately remain outside this value. The endpoint identity is a
 * one-way hash; [restoreOnto] retains current destination plumbing only when that identity still
 * matches.
 */
@Serializable
data class AndroidExportSettingsSnapshot(
    val version: Int = CURRENT_VERSION,
    val exportMode: ExportMode,
    val exportProfile: AndroidExportProfile,
    val rawSnapshot: RawSnapshotSettings,
    val dataTypes: DataTypeSelection,
    val exportFormat: ExportFormat,
    val exportFormats: Set<ExportFormat>,
    val includeMetadata: Boolean,
    val groupByCategory: Boolean,
    val filenameFormat: String,
    val folderStructure: String,
    val writeMode: WriteMode,
    @Serializable(with = SnapshotFormatCustomizationSerializer::class)
    val formatCustomization: FormatCustomization,
    val metricSelection: MetricSelectionState,
    val dailyNoteInjection: DailyNoteInjectionSettings,
    val individualTracking: IndividualTrackingSettings,
    val includeGranularData: Boolean,
    val exportTarget: ExportTarget,
    val scheduledExportTarget: ExportTarget,
    val apiEndpointIdentitySha256: String? = null,
    /** One-way gateway URL identity when the scheduled target is the Agent Data gateway. */
    val agentDataGatewayIdentitySha256: String? = null,
    val subfolder: String,
    val folderOrganization: FolderOrganization,
    val enginePin: ExportEnginePin? = null,
    val ianaTimeZone: String,
    /** Snapshot-v2 capture authority; missing v1/draft authority is never synthesized on decode. */
    val sleepCaptureContext: AndroidCaptureContext? = null,
    /** Private account authority. Absent historical snapshots never acquire it. */
    val providerCaptureAuthority: HealthProviderCaptureAuthority? = null,
    /**
     * Per-group detail overrides of [includeGranularData] (wire IDs). Null whenever there is no
     * override so every pre-existing snapshot keeps its exact canonical bytes. Older builds reject
     * the unknown key and fail closed instead of silently dropping the requested detail.
     */
    val detailOverrides: Map<String, String>? = null,
    /** True only when "Format folders" is on; null otherwise so older snapshots keep their bytes. */
    val organizeFormatsIntoFolders: Boolean? = null,
    /** Sanitized filename prefix; null when empty so older snapshots keep their bytes. */
    val filenamePrefix: String? = null,
    /** True only when the data dictionary is on; null otherwise so older snapshots keep their bytes. */
    val includeDataDictionary: Boolean? = null,
    /** Null means off, so snapshots saved before the setting existed keep their bytes. */
    val archiveExportFiles: Boolean? = null,
    val generateRangeSummary: Boolean? = null,
    val summaryOnlyExport: Boolean? = null,
) {
    /**
     * Applies only frozen output choices. Current folder grants, endpoint URL/credentials, schedule
     * cadence/state, retry queues, and other installation plumbing are retained from [current].
     */
    fun restoreOnto(current: ExportSettings): ExportSettings {
        requireStructurallyValid()
        if (
            scheduledExportTarget == ExportTarget.API_ENDPOINT &&
            APIExportEndpoint.fingerprint(current.apiEndpointUrl) != apiEndpointIdentitySha256
        ) {
            throw AndroidExportSettingsSnapshotException(
                AndroidExportSettingsSnapshotError.DESTINATION_MISMATCH,
            )
        }
        if (
            scheduledExportTarget == ExportTarget.AGENT_DATA_GATEWAY &&
            AgentDataGatewayEndpoint.fingerprint(current.agentDataGatewayUrl) != agentDataGatewayIdentitySha256
        ) {
            throw AndroidExportSettingsSnapshotException(
                AndroidExportSettingsSnapshotError.DESTINATION_MISMATCH,
            )
        }

        return restoreForEditing(current)
    }

    /**
     * The same restore without the destination check, for editing a profile whose endpoint was
     * removed. Runs always go through [restoreOnto], which fails closed on another destination.
     */
    fun restoreForEditing(current: ExportSettings): ExportSettings {
        requireStructurallyValid()
        val frozen = immutableDeepCopy()
        return current.copy(
            exportMode = frozen.exportMode,
            rawSnapshot = frozen.rawSnapshot,
            dataTypes = frozen.dataTypes,
            exportFormat = frozen.exportFormat,
            exportFormats = frozen.exportFormats,
            includeMetadata = frozen.includeMetadata,
            groupByCategory = frozen.groupByCategory,
            filenameFormat = frozen.filenameFormat,
            folderStructure = frozen.folderStructure,
            writeMode = frozen.writeMode,
            formatCustomization = frozen.formatCustomization,
            metricSelection = frozen.metricSelection,
            dailyNoteInjection = frozen.dailyNoteInjection,
            individualTracking = frozen.individualTracking,
            includeGranularData = frozen.includeGranularData,
            detailOverrides = frozen.detailOverrides.orEmpty(),
            organizeFormatsIntoFolders = frozen.organizeFormatsIntoFolders == true,
            filenamePrefix = frozen.filenamePrefix.orEmpty(),
            includeDataDictionary = frozen.includeDataDictionary == true,
            archiveExportFiles = frozen.archiveExportFiles == true,
            generateRangeSummary = frozen.generateRangeSummary == true,
            summaryOnlyExport = frozen.summaryOnlyExport == true,
            exportTarget = frozen.exportTarget,
            scheduledExportTarget = frozen.scheduledExportTarget,
            subfolder = frozen.subfolder,
            folderOrganization = frozen.folderOrganization,
            executionEnginePin = null,
            executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = frozen.sleepCaptureContext,
            executionSleepCaptureAuthorityIsFrozen = true,
            executionProviderCaptureAuthority = frozen.providerCaptureAuthority,
            executionProviderCaptureAuthorityIsFrozen = frozen.providerCaptureAuthority != null ||
                frozen.sleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS,
        )
    }

    private fun requireStructurallyValid() {
        if (!AndroidExportSettingsSnapshotCodec.isStructurallyValid(this)) {
            throw AndroidExportSettingsSnapshotException(
                AndroidExportSettingsSnapshotError.INVALID_STRUCTURE,
            )
        }
    }

    companion object {
        // Preserve v1 encoding for legacy callers/journal identity comparisons.
        const val CURRENT_VERSION: Int = 1
        const val CAPTURE_AUTHORITY_VERSION: Int = 2
        const val PROVIDER_AUTHORITY_VERSION: Int = 3
        // v3 retains its Morning-only meaning; v4 belongs to the private receiver wrapper.
        const val RECEIVER_PROVIDER_AUTHORITY_VERSION: Int = 5

        /** Captures and size-validates every non-secret output setting before provider reads begin. */
        fun capture(
            settings: ExportSettings,
            pin: ExportEnginePin?,
            zone: ZoneId,
            captureContext: AndroidCaptureContext? = settings.executionSleepCaptureContext,
            /** Identity an API snapshot is bound to; only an unbound profile's edit keeps an older one. */
            apiEndpointIdentitySha256: String? = APIExportEndpoint.fingerprint(settings.apiEndpointUrl),
        ): AndroidExportSettingsSnapshot {
            val canonicalZone = runCatching { ZoneId.of(zone.id).id }.getOrElse {
                throw AndroidExportSettingsSnapshotException(
                    AndroidExportSettingsSnapshotError.INVALID_STRUCTURE,
                )
            }
            val operationProfile = settings.expectedScheduledExportProfile(captureContext)
            val snapshot = AndroidExportSettingsSnapshot(
                version = when {
                    settings.executionProviderCaptureAuthority != null &&
                        captureContext?.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS -> RECEIVER_PROVIDER_AUTHORITY_VERSION
                    settings.executionProviderCaptureAuthority != null -> PROVIDER_AUTHORITY_VERSION
                    captureContext != null -> CAPTURE_AUTHORITY_VERSION
                    else -> CURRENT_VERSION
                },
                providerCaptureAuthority = settings.executionProviderCaptureAuthority?.validatedCopy(),
                sleepCaptureContext = captureContext,
                exportMode = settings.exportMode,
                exportProfile = operationProfile,
                rawSnapshot = settings.rawSnapshot.normalized().copy(),
                dataTypes = settings.dataTypes.copy(),
                exportFormat = settings.exportFormat,
                exportFormats = settings.exportFormats.immutableSortedBy { it.name },
                includeMetadata = settings.includeMetadata,
                groupByCategory = settings.groupByCategory,
                filenameFormat = settings.filenameFormat,
                folderStructure = settings.folderStructure,
                writeMode = settings.writeMode,
                formatCustomization = settings.formatCustomization.immutableDeepCopy(),
                metricSelection = settings.metricSelection.immutableDeepCopy(),
                dailyNoteInjection = settings.dailyNoteInjection.immutableDeepCopy(),
                individualTracking = settings.individualTracking.immutableDeepCopy(),
                includeGranularData = settings.includeGranularData,
                detailOverrides = ExportDetailOverrides.normalized(settings.typedDetailOverrides())
                    .takeIf { it.isNotEmpty() },
                organizeFormatsIntoFolders = settings.organizeFormatsIntoFolders.takeIf { it },
                filenamePrefix = ExportSettings.sanitizedFilenamePrefix(settings.filenamePrefix)
                    .takeIf { it.isNotEmpty() },
                includeDataDictionary = settings.includeDataDictionary.takeIf { it },
                archiveExportFiles = settings.archiveExportFiles.takeIf { it },
                generateRangeSummary = settings.generateRangeSummary.takeIf { it },
                summaryOnlyExport = settings.summaryOnlyExport.takeIf { it },
                exportTarget = settings.exportTarget,
                scheduledExportTarget = settings.scheduledExportTarget,
                apiEndpointIdentitySha256 = if (
                    settings.scheduledExportTarget == ExportTarget.API_ENDPOINT
                ) {
                    apiEndpointIdentitySha256
                } else {
                    null
                },
                agentDataGatewayIdentitySha256 = if (
                    settings.scheduledExportTarget == ExportTarget.AGENT_DATA_GATEWAY
                ) {
                    AgentDataGatewayEndpoint.fingerprint(settings.agentDataGatewayUrl)
                } else {
                    null
                },
                subfolder = settings.subfolder,
                folderOrganization = settings.folderOrganization,
                enginePin = pin,
                ianaTimeZone = canonicalZone,
            ).immutableDeepCopy()

            // Encoding here makes an oversized or structurally inconsistent snapshot fail before
            // an alarm/work request can be accepted.
            AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot)
            return snapshot
        }
    }
}

enum class AndroidExportSettingsSnapshotError {
    INVALID_STRUCTURE,
    INVALID_CANONICAL_JSON,
    SIZE_LIMIT_EXCEEDED,
    DESTINATION_MISMATCH,
}

/** Errors intentionally contain no user settings, endpoint, template, metric, or health values. */
class AndroidExportSettingsSnapshotException(
    val reason: AndroidExportSettingsSnapshotError,
) : IllegalArgumentException(
    when (reason) {
        AndroidExportSettingsSnapshotError.SIZE_LIMIT_EXCEEDED ->
            "Scheduled export settings snapshot exceeds its durable size limit."
        AndroidExportSettingsSnapshotError.DESTINATION_MISMATCH ->
            "Scheduled export destination no longer matches the accepted snapshot."
        AndroidExportSettingsSnapshotError.INVALID_STRUCTURE,
        AndroidExportSettingsSnapshotError.INVALID_CANONICAL_JSON ->
            "Scheduled export settings snapshot is invalid."
    },
)

/** Compact snapshot-only serializer; the app's persisted FormatCustomization wire shape is unchanged. */
object SnapshotFormatCustomizationSerializer : KSerializer<FormatCustomization> {
    override val descriptor: SerialDescriptor = SnapshotFormatCustomizationPayload.serializer().descriptor

    override fun serialize(encoder: Encoder, value: FormatCustomization) {
        encoder.encodeSerializableValue(
            SnapshotFormatCustomizationPayload.serializer(),
            SnapshotFormatCustomizationPayload.capture(value),
        )
    }

    override fun deserialize(decoder: Decoder): FormatCustomization =
        decoder.decodeSerializableValue(SnapshotFormatCustomizationPayload.serializer()).restore()
}

@Serializable
private data class SnapshotFormatCustomizationPayload(
    @SerialName("d") val dateFormat: DateFormatPreference,
    @SerialName("t") val timeFormat: TimeFormatPreference,
    @SerialName("u") val unitPreference: UnitPreference,
    @SerialName("c") val includeAndroidCompatibilityKeys: Boolean,
    @SerialName("l") val includeLegacyAndroidAliases: Boolean,
    @SerialName("n") val includeAndroidNativeFields: Boolean,
    @SerialName("p") val compatibilitySchemaProfile: CompatibilitySchemaProfile,
    @SerialName("f") val frontmatter: SnapshotFrontmatterPayload,
    @SerialName("m") val markdown: SnapshotMarkdownPayload,
    /** Omitted when empty, so snapshots saved before custom patterns keep their exact bytes. */
    @SerialName("dp") val customDatePattern: String? = null,
) {
    @Suppress("DEPRECATION")
    fun restore(): FormatCustomization = FormatCustomization(
        dateFormat = dateFormat,
        timeFormat = timeFormat,
        unitPreference = unitPreference,
        includeAndroidCompatibilityKeys = includeAndroidCompatibilityKeys,
        includeLegacyAndroidAliases = includeLegacyAndroidAliases,
        includeAndroidNativeFields = includeAndroidNativeFields,
        compatibilitySchemaProfile = compatibilitySchemaProfile,
        frontmatterConfig = frontmatter.restore(),
        markdownTemplate = markdown.restore(),
        customDatePattern = customDatePattern.orEmpty(),
    )

    companion object {
        @Suppress("DEPRECATION")
        fun capture(value: FormatCustomization): SnapshotFormatCustomizationPayload =
            SnapshotFormatCustomizationPayload(
                dateFormat = value.dateFormat,
                timeFormat = value.timeFormat,
                unitPreference = value.unitPreference,
                includeAndroidCompatibilityKeys = value.includeAndroidCompatibilityKeys,
                includeLegacyAndroidAliases = value.includeLegacyAndroidAliases,
                includeAndroidNativeFields = value.includeAndroidNativeFields,
                compatibilitySchemaProfile = value.compatibilitySchemaProfile,
                frontmatter = SnapshotFrontmatterPayload.capture(value.frontmatterConfig),
                markdown = SnapshotMarkdownPayload.capture(value.markdownTemplate),
                customDatePattern = value.customDatePattern.ifEmpty { null },
            )
    }
}

@Serializable
private data class SnapshotFrontmatterPayload(
    @SerialName("o") val fieldOrder: List<String>,
    @SerialName("k") val customKeysByIndex: Map<String, String>,
    @SerialName("x") val disabledIndices: Set<Int>,
    @SerialName("c") val customFields: Map<String, String>,
    @SerialName("p") val placeholderFields: List<String>,
    @SerialName("d") val includeDate: Boolean,
    @SerialName("t") val includeType: Boolean,
    @SerialName("D") val customDateKey: String,
    @SerialName("T") val customTypeKey: String,
    @SerialName("v") val customTypeValue: String,
    @SerialName("s") val keyStyle: FrontmatterKeyStyle,
) {
    fun restore(): FrontmatterConfiguration = FrontmatterConfiguration(
        fields = fieldOrder.mapIndexed { index, originalKey ->
            CustomFrontmatterField(
                originalKey = originalKey,
                customKey = customKeysByIndex[index.toString()] ?: originalKey,
                isEnabled = index !in disabledIndices,
            )
        },
        customFields = customFields.toMap(),
        placeholderFields = placeholderFields.toList(),
        includeDate = includeDate,
        includeType = includeType,
        customDateKey = customDateKey,
        customTypeKey = customTypeKey,
        customTypeValue = customTypeValue,
        keyStyle = keyStyle,
    )

    companion object {
        fun capture(value: FrontmatterConfiguration): SnapshotFrontmatterPayload =
            SnapshotFrontmatterPayload(
                fieldOrder = value.fields.map(CustomFrontmatterField::originalKey),
                customKeysByIndex = value.fields.mapIndexedNotNull { index, field ->
                    field.customKey.takeIf { it != field.originalKey }
                        ?.let { index.toString() to it }
                }.toMap(),
                disabledIndices = value.fields.mapIndexedNotNull { index, field ->
                    index.takeUnless { field.isEnabled }
                }.toSet(),
                customFields = value.customFields.toMap(),
                placeholderFields = value.placeholderFields.toList(),
                includeDate = value.includeDate,
                includeType = value.includeType,
                customDateKey = value.customDateKey,
                customTypeKey = value.customTypeKey,
                customTypeValue = value.customTypeValue,
                keyStyle = value.keyStyle,
            )
    }
}

@Serializable
private data class SnapshotMarkdownPayload(
    @SerialName("s") val style: MarkdownTemplateStyle,
    @SerialName("t") val customTemplate: String,
    @SerialName("h") val sectionHeaderLevel: Int,
    @SerialName("e") val useEmoji: Boolean,
    @SerialName("i") val includeSummary: Boolean,
    @SerialName("b") val bulletStyle: BulletStyle,
) {
    fun restore(): MarkdownTemplateConfig = MarkdownTemplateConfig(
        style = style,
        customTemplate = customTemplate,
        sectionHeaderLevel = sectionHeaderLevel,
        useEmoji = useEmoji,
        includeSummary = includeSummary,
        bulletStyle = bulletStyle,
    )

    companion object {
        fun capture(value: MarkdownTemplateConfig): SnapshotMarkdownPayload =
            SnapshotMarkdownPayload(
                style = value.style,
                customTemplate = value.customTemplate,
                sectionHeaderLevel = value.sectionHeaderLevel,
                useEmoji = value.useEmoji,
                includeSummary = value.includeSummary,
                bulletStyle = value.bulletStyle,
            )
    }
}

/** Strict, bounded, deterministic JSON codec for accepted scheduled-export settings. */
object AndroidExportSettingsSnapshotCodec {
    const val MAX_CANONICAL_JSON_BYTES: Int = 32 * 1024

    private val json = Json {
        encodeDefaults = true
        explicitNulls = false
        ignoreUnknownKeys = false
        prettyPrint = false
    }

    fun encodeCanonical(snapshot: AndroidExportSettingsSnapshot): String {
        if (!isStructurallyValid(snapshot)) {
            throw AndroidExportSettingsSnapshotException(
                AndroidExportSettingsSnapshotError.INVALID_STRUCTURE,
            )
        }
        val normalized = snapshot.immutableDeepCopy()
        val canonical = canonicalize(
            json.parseToJsonElement(json.encodeToString(normalized)),
        ).toString()
        if (canonical.toByteArray(StandardCharsets.UTF_8).size > MAX_CANONICAL_JSON_BYTES) {
            throw AndroidExportSettingsSnapshotException(
                AndroidExportSettingsSnapshotError.SIZE_LIMIT_EXCEEDED,
            )
        }
        return canonical
    }

    /**
     * True when [stored] is [canonical] as an older build wrote it: the same values, minus fields
     * that build didn't have yet (#329). Decoding filled each missing field with its default, so
     * nothing the snapshot froze changes. Any other difference (a changed value, an extra or
     * reordered key, a different type) still fails closed. 3.5.0 profiles lack metricSelection.nativeDetailMetricIds,
     * which made every scheduled run of an upgraded profile fail and pause its automation.
     */
    internal fun isOlderEncodingOf(stored: JsonElement, canonical: JsonElement): Boolean = when {
        stored is JsonObject && canonical is JsonObject ->
            stored.keys.toList() == canonical.keys.filter { it in stored } &&
                stored.all { (key, value) -> canonical[key]?.let { isOlderEncodingOf(value, it) } == true }
        stored is JsonArray && canonical is JsonArray ->
            stored.size == canonical.size && stored.indices.all { isOlderEncodingOf(stored[it], canonical[it]) }
        else -> stored == canonical
    }

    /** Returns null for missing, corrupt, non-canonical, oversized, or inconsistent metadata. */
    fun decodeOrNull(raw: String?): AndroidExportSettingsSnapshot? {
        if (
            raw.isNullOrEmpty() ||
            raw.toByteArray(StandardCharsets.UTF_8).size > MAX_CANONICAL_JSON_BYTES
        ) return null

        return try {
            val decoded = json.decodeFromJsonElement(
                AndroidExportSettingsSnapshot.serializer(),
                json.parseToJsonElement(raw).jsonObject,
            ).immutableDeepCopy()
            if (!isStructurallyValid(decoded)) return null
            val canonical = encodeCanonical(decoded)
            if (canonical != raw) {
                // Byte-exact apart from fields an older build didn't write: compact, same key order.
                val stored = json.parseToJsonElement(raw)
                if (stored.toString() != raw || !isOlderEncodingOf(stored, json.parseToJsonElement(canonical))) return null
            }
            decoded
        } catch (_: Exception) {
            null
        }
    }

    /** Local pending work only. Portable/profile decoding stays closed to the private wrapper. */
    fun decodeScheduled(raw: String): AndroidExportSettingsSnapshot {
        val output = com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.outputSettings(raw)
        val snapshot = decode(output)
        if (output != raw && (snapshot.scheduledExportTarget != ExportTarget.API_ENDPOINT || snapshot.exportMode != ExportMode.COMPATIBILITY)) {
            throw AndroidExportSettingsSnapshotException(AndroidExportSettingsSnapshotError.INVALID_STRUCTURE)
        }
        return snapshot
    }
    fun decodeScheduledOrNull(raw: String?): AndroidExportSettingsSnapshot? =
        try { raw?.let(::decodeScheduled) } catch (_: Exception) { null }

    fun decode(raw: String): AndroidExportSettingsSnapshot = decodeOrNull(raw)
        ?: throw AndroidExportSettingsSnapshotException(
            AndroidExportSettingsSnapshotError.INVALID_CANONICAL_JSON,
        )

    fun isStructurallyValid(snapshot: AndroidExportSettingsSnapshot): Boolean = runCatching {
        if (snapshot.version in setOf(AndroidExportSettingsSnapshot.PROVIDER_AUTHORITY_VERSION,
                AndroidExportSettingsSnapshot.RECEIVER_PROVIDER_AUTHORITY_VERSION)) {
            snapshot.providerCaptureAuthority?.validatedCopy() ?: return false
            val attribution = if (snapshot.version == AndroidExportSettingsSnapshot.PROVIDER_AUTHORITY_VERSION)
                SleepDayAttribution.MORNING_ENDS else SleepDayAttribution.NIGHT_BEGINS
            if (snapshot.sleepCaptureContext?.sleepDayAttribution != attribution) return false
            if (snapshot.version == AndroidExportSettingsSnapshot.RECEIVER_PROVIDER_AUTHORITY_VERSION &&
                (snapshot.exportMode != ExportMode.COMPATIBILITY || snapshot.scheduledExportTarget != ExportTarget.API_ENDPOINT)) return false
        } else if (snapshot.providerCaptureAuthority != null) return false
        when (snapshot.version) {
            AndroidExportSettingsSnapshot.CURRENT_VERSION -> if (snapshot.sleepCaptureContext != null) return false
            AndroidExportSettingsSnapshot.CAPTURE_AUTHORITY_VERSION, AndroidExportSettingsSnapshot.PROVIDER_AUTHORITY_VERSION,
            AndroidExportSettingsSnapshot.RECEIVER_PROVIDER_AUTHORITY_VERSION -> {
                val context = snapshot.sleepCaptureContext ?: return false
                if (context.zoneId.id != snapshot.ianaTimeZone) return false
                if (context.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS) {
                    // A saved successor is one atomic capture/profile/renderer promise.
                    // Missing draft markers or nil pins cannot gain authority on upgrade.
                    if (context.exportProfileID != AndroidExportProfile.android_sleep_v6.publicProfileId ||
                        snapshot.exportProfile != AndroidExportProfile.android_sleep_v6 ||
                        snapshot.exportMode != ExportMode.COMPATIBILITY ||
                        snapshot.enginePin?.registrySha256 != HEALTHMD_SLEEP_REGISTRY_SHA256
                    ) return false
                } else if (snapshot.exportProfile == AndroidExportProfile.android_sleep_v6) return false
                if (context.exportProfileID != null && context.exportProfileID != snapshot.exportProfile.publicProfileId) return false
            }
            else -> return false
        }
        if (snapshot.organizeFormatsIntoFolders == false) return false
        if (snapshot.filenamePrefix?.isEmpty() == true) return false
        if (snapshot.includeDataDictionary == false) return false
        if (snapshot.archiveExportFiles == false) return false
        if (snapshot.generateRangeSummary == false) return false
        if (snapshot.summaryOnlyExport == false) return false
        snapshot.detailOverrides?.let { raw ->
            val typed = ExportDetailOverrides.validated(raw) ?: return false
            if (raw.isEmpty() || ExportDetailOverrides.normalized(typed) != raw) return false
        }
        if (snapshot.ianaTimeZone.length > MAX_TIME_ZONE_CHARACTERS) return false
        if (ZoneId.of(snapshot.ianaTimeZone).id != snapshot.ianaTimeZone) return false
        if (snapshot.rawSnapshot.pageSize !in RawSnapshotSettings.MIN_PAGE_SIZE..RawSnapshotSettings.MAX_PAGE_SIZE) {
            return false
        }
        if (snapshot.exportProfile == AndroidExportProfile.android_sleep_v6 &&
            snapshot.version !in setOf(AndroidExportSettingsSnapshot.CAPTURE_AUTHORITY_VERSION,
                AndroidExportSettingsSnapshot.PROVIDER_AUTHORITY_VERSION)) return false
        if (snapshot.exportProfile != snapshot.expectedOperationProfile()) return false
        if (snapshot.exportMode == ExportMode.RAW_SNAPSHOT && snapshot.enginePin != null) return false

        val pin = snapshot.enginePin
        if (pin != null) {
            if (pin.engine == ExportEngineMode.legacy) return false
            if (!ExportEnginePinCodec.isStructurallyValid(pin)) return false
            if (pin.profile != snapshot.exportProfile) return false
            if (pin.ianaTimeZone != snapshot.ianaTimeZone) return false
            // android-analytical-v7 is native-writer-only; its operations are always legacy.
            if (snapshot.exportProfile == AndroidExportProfile.android_analytical_v5 &&
                snapshot.resolvesAnalyticalV7()) return false
        }

        when (snapshot.scheduledExportTarget) {
            ExportTarget.DEVICE_FOLDER, ExportTarget.GOOGLE_DRIVE ->
                if (snapshot.apiEndpointIdentitySha256 != null) return false
            ExportTarget.API_ENDPOINT -> if (!snapshot.apiEndpointIdentitySha256.isLowercaseSha256()) return false
            ExportTarget.AGENT_DATA_GATEWAY -> {
                if (!snapshot.agentDataGatewayIdentitySha256.isLowercaseSha256()) return false
                if (snapshot.apiEndpointIdentitySha256 != null) return false
            }
        }
        true
    }.getOrDefault(false)

    private fun canonicalize(element: JsonElement): JsonElement = when (element) {
        is JsonObject -> JsonObject(
            element.entries
                .sortedBy(Map.Entry<String, JsonElement>::key)
                .associate { (key, value) -> key to canonicalize(value) },
        )
        is JsonArray -> JsonArray(element.map(::canonicalize))
        else -> element
    }

    private const val MAX_TIME_ZONE_CHARACTERS = 128
}

private fun ExportSettings.expectedScheduledExportProfile(context: AndroidCaptureContext?): AndroidExportProfile =
    if (context?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS) {
        AndroidExportProfile.android_sleep_v6
    } else if (scheduledExportTarget == ExportTarget.API_ENDPOINT) {
        AndroidExportProfile.android_frozen_v4
    } else {
        formatCustomization.compatibilitySchemaProfile.toAndroidExportProfile()
    }

/** Local-file profile of the frozen operation; uses the same resolution as live settings. */
private fun AndroidExportSettingsSnapshot.resolvesAnalyticalV7(): Boolean {
    val overrides = detailOverrides?.let(ExportDetailOverrides::validated) ?: emptyMap()
    return DailyRecordSchemaProfile.resolve(
        formatCustomization.compatibilitySchemaProfile,
        ExportDetailSelection.resolve(includeGranularData, overrides),
        sleepCaptureContext?.sleepDayAttribution,
    ).requiresLegacyEngine
}

private fun AndroidExportSettingsSnapshot.expectedOperationProfile(): AndroidExportProfile =
    if (sleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS) {
        AndroidExportProfile.android_sleep_v6
    } else if (scheduledExportTarget == ExportTarget.API_ENDPOINT) {
        AndroidExportProfile.android_frozen_v4
    } else {
        formatCustomization.compatibilitySchemaProfile.toAndroidExportProfile()
    }
private fun CompatibilitySchemaProfile.toAndroidExportProfile(): AndroidExportProfile = when (this) {
    CompatibilitySchemaProfile.IOS_V4_FROZEN -> AndroidExportProfile.android_frozen_v4
    CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5 -> AndroidExportProfile.android_analytical_v5
}

private fun AndroidExportSettingsSnapshot.immutableDeepCopy(): AndroidExportSettingsSnapshot = copy(
    providerCaptureAuthority = providerCaptureAuthority?.validatedCopy(),
    rawSnapshot = rawSnapshot.copy(),
    dataTypes = dataTypes.copy(),
    exportFormats = exportFormats.immutableSortedBy { it.name },
    formatCustomization = formatCustomization.immutableDeepCopy(),
    metricSelection = metricSelection.immutableDeepCopy(),
    dailyNoteInjection = dailyNoteInjection.immutableDeepCopy(),
    individualTracking = individualTracking.immutableDeepCopy(),
    detailOverrides = detailOverrides?.let { Collections.unmodifiableMap(LinkedHashMap(it.toSortedMap())) },
)

private fun FormatCustomization.immutableDeepCopy(): FormatCustomization = copy(
    frontmatterConfig = frontmatterConfig.immutableDeepCopy(),
    markdownTemplate = markdownTemplate.immutableDeepCopy(),
)

private fun FrontmatterConfiguration.immutableDeepCopy(): FrontmatterConfiguration = copy(
    fields = Collections.unmodifiableList(fields.map { it.copy() }),
    customFields = Collections.unmodifiableMap(
        LinkedHashMap(customFields.toSortedMap()),
    ),
    placeholderFields = Collections.unmodifiableList(placeholderFields.toList()),
)

private fun MarkdownTemplateConfig.immutableDeepCopy(): MarkdownTemplateConfig = copy()

private fun MetricSelectionState.immutableDeepCopy(): MetricSelectionState = MetricSelectionState(
    enabledMetrics = enabledMetrics.immutableSortedBy { it },
    nativeDetailMetricIds = nativeDetailMetricIds.immutableSortedBy { it },
)

private fun DailyNoteInjectionSettings.immutableDeepCopy(): DailyNoteInjectionSettings = copy(
    enabledMetrics = enabledMetrics.immutableSortedBy { it },
)

private fun IndividualTrackingSettings.immutableDeepCopy(): IndividualTrackingSettings = copy(
    enabledMetrics = enabledMetrics.immutableSortedBy { it },
    metricConfigs = Collections.unmodifiableMap(
        LinkedHashMap(
            metricConfigs.toSortedMap().mapValues { (_, config) -> config.copy() },
        ),
    ),
)

private fun <T> Set<T>.immutableSortedBy(selector: (T) -> String): Set<T> =
    Collections.unmodifiableSet(LinkedHashSet(sortedBy(selector)))

private fun String?.isLowercaseSha256(): Boolean =
    this != null && length == 64 && all { it in '0'..'9' || it in 'a'..'f' }
