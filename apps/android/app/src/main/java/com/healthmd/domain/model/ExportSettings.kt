package com.healthmd.domain.model

import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.rawexport.RawSnapshotScope
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Calendar
import java.util.Locale

@Serializable
enum class CompatibilitySchemaProfile {
    /** Frozen wire shape used by persisted settings and API/plugin v4 consumers. */
    IOS_V4_FROZEN,
    /** Additive local analytical shape with Android-native values and exact source details. */
    ANDROID_ANALYTICAL_V5,
}

@Serializable
data class FormatCustomization(
    val dateFormat: DateFormatPreference = DateFormatPreference.ISO8601,
    val timeFormat: TimeFormatPreference = TimeFormatPreference.HOUR_24,
    val unitPreference: UnitPreference = UnitPreference.METRIC,
    /**
     * Deprecated serialized migration field. Exporters intentionally do not read this value;
     * persisted settings are migrated to the two explicit switches below.
     */
    @Deprecated("Use includeLegacyAndroidAliases and includeAndroidNativeFields")
    val includeAndroidCompatibilityKeys: Boolean = false,
    /** Duplicate pre-parity Android keys and labels only. */
    val includeLegacyAndroidAliases: Boolean = false,
    /** Emit real Android-native values that do not have an equivalent frozen iOS-v4 field. */
    val includeAndroidNativeFields: Boolean = false,
    /** Declares whether this customization is frozen v4 or additive analytical v5. */
    val compatibilitySchemaProfile: CompatibilitySchemaProfile = CompatibilitySchemaProfile.IOS_V4_FROZEN,
    val frontmatterConfig: FrontmatterConfiguration = FrontmatterConfiguration(),
    val markdownTemplate: MarkdownTemplateConfig = MarkdownTemplateConfig(),
    /** Used only by [DateFormatPreference.CUSTOM]; kept when a preset is chosen (iOS parity). */
    val customDatePattern: String = "",
) {
    val unitConverter: UnitConverter
        get() = UnitConverter(unitPreference)

    /** The `date` value every exporter writes, including the custom pattern. */
    fun formatDate(date: LocalDate): String = dateFormat.format(date, customDatePattern)

    /** Choosing Custom for the first time seeds a working DD-MM-YYYY pattern. */
    fun withDateFormat(format: DateFormatPreference): FormatCustomization = copy(
        dateFormat = format,
        customDatePattern = if (format == DateFormatPreference.CUSTOM && customDatePattern.isEmpty()) {
            CustomDatePattern.DEFAULT
        } else {
            customDatePattern
        },
    )

    /** API v1 embeds frozen daily-record schema v4 regardless of local analytical settings. */
    fun forFrozenApiV4(): FormatCustomization = copy(
        includeLegacyAndroidAliases = false,
        includeAndroidNativeFields = false,
        compatibilitySchemaProfile = CompatibilitySchemaProfile.IOS_V4_FROZEN,
    )

    companion object {
        /** Default for newly-created local settings. Persisted settings use explicit migration. */
        fun analyticalDefault(): FormatCustomization = FormatCustomization(
            includeAndroidNativeFields = true,
            compatibilitySchemaProfile = CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5,
        )
    }
}

@Serializable
data class PendingScheduledExportRequest(
    @Serializable(with = LocalDateSerializer::class)
    val date: LocalDate,
    /** Captures the destination at failure time so retries cannot silently switch targets. */
    val exportTarget: ExportTarget = ExportTarget.DEVICE_FOLDER,
    /** SHA-256 of the normalized API URL; blocks automatic delivery after an endpoint change. */
    val destinationFingerprint: String? = null,
    /** Exact renderer provenance captured by the original attempt; null is a legacy request. */
    val enginePin: ExportEnginePin? = null,
    /**
     * Exact canonical immutable output settings accepted by the original attempt. A missing value
     * is explicit legacy behavior and therefore rereads current output settings during recovery.
     * Kept as JSON so corrupt durable metadata remains detectable and can fail closed.
     */
    val settingsSnapshotJson: String? = null,
    /** Durable prepared-body journal for API delivery. Missing preserves pre-journal behavior. */
    val apiOperationId: String? = null,
    /** Original receiver v2 plan survives fresh-capture detachment from prepared API bodies. */
    @OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val receiverPlanId: String? = null,
    /** Durable exact-artifact journal for a scheduled device-folder commit. */
    val folderOperationId: String? = null,
    /** Durable private Drive journal. Credentials and remote authority are excluded. */
    val driveOperationId: String? = null,
    val firstFailedAtMillis: Long = 0L,
    val lastAttemptAtMillis: Long = firstFailedAtMillis,
    val lastFailureReason: ExportFailureReason? = null,
    val attemptCount: Int = 0,
) {
    init {
        require(enginePin == null || enginePin.engine != ExportEngineMode.legacy) {
            "Legacy scheduled retries must omit the engine pin."
        }
        require(enginePin == null || ExportEnginePinCodec.isStructurallyValid(enginePin)) {
            "Scheduled retry engine pin is invalid."
        }
        require(apiOperationId == null || exportTarget == ExportTarget.API_ENDPOINT) {
            "Only API retries may reference a durable API operation."
        }
        require(apiOperationId == null || apiOperationId.matches(Regex("[A-Za-z0-9._-]{1,128}"))) {
            "Scheduled API operation identity is invalid."
        }
        require(folderOperationId == null || exportTarget == ExportTarget.DEVICE_FOLDER) {
            "Only folder retries may reference a durable folder operation."
        }
        require(driveOperationId == null || exportTarget == ExportTarget.GOOGLE_DRIVE) {
            "Only Drive retries may reference a durable Drive operation."
        }
        require(folderOperationId == null || folderOperationId.matches(Regex("[A-Za-z0-9._-]{1,128}"))) {
            "Scheduled folder operation identity is invalid."
        }
        require(driveOperationId == null || driveOperationId.matches(Regex("[A-Za-z0-9._-]{1,128}"))) {
            "Scheduled Drive operation identity is invalid."
        }
        require(listOfNotNull(apiOperationId, folderOperationId, driveOperationId).size <= 1) {
            "A scheduled retry cannot reference multiple destination operations."
        }
    }
}

@Serializable
data class RawSnapshotSettings(
    /** One action creates exactly one artifact and performs exactly one Health Connect source read. */
    val format: RawExportFormat = RawExportFormat.NDJSON,
    val scope: RawSnapshotScope = RawSnapshotScope.SELECTED_RECORD_TYPES,
    val includeExerciseRoutes: Boolean = true,
    val pageSize: Int = DEFAULT_PAGE_SIZE,
) {
    fun normalized(): RawSnapshotSettings = copy(pageSize = pageSize.coerceIn(MIN_PAGE_SIZE, MAX_PAGE_SIZE))

    companion object {
        const val DEFAULT_PAGE_SIZE = 500
        const val MIN_PAGE_SIZE = 1
        const val MAX_PAGE_SIZE = 5_000
    }
}

@Serializable
data class ExportSettings(
    /** Missing on all pre-raw persisted settings, so compatibility remains the migration default. */
    val exportMode: ExportMode = ExportMode.COMPATIBILITY,
    val rawSnapshot: RawSnapshotSettings = RawSnapshotSettings(),
    val dataTypes: DataTypeSelection = DataTypeSelection(),
    /**
     * Legacy single-format preference kept for backwards compatibility with previously saved
     * settings. New export code should read [outputPlan].
     */
    val exportFormat: ExportFormat = ExportFormat.MARKDOWN,
    /**
     * Formats written during one export action. Empty is allowed while the user is editing; export
     * and preview actions validate and block with a clear UI state.
     */
    val exportFormats: Set<ExportFormat> = setOf(ExportFormat.MARKDOWN),
    val includeMetadata: Boolean = true,
    val groupByCategory: Boolean = true,
    val filenameFormat: String = DEFAULT_FILENAME_FORMAT,
    /** Fixed text before every aggregate file name; empty keeps names unchanged. Matches Apple. */
    val filenamePrefix: String = "",
    val folderStructure: String = "", // empty = flat
    /**
     * Puts each aggregate format under its own fixed folder (Markdown/, Bases/, JSON/, CSV/)
     * before the date folders; Bases then keeps the plain base name. Matches Apple.
     */
    val organizeFormatsIntoFolders: Boolean = false,
    /**
     * Writes [DATA_DICTIONARY_FILENAME] beside the exports. On for new installs, as on Apple. Settings
     * saved before it existed decode as off, so an update never adds a file to someone's vault.
     */
    val includeDataDictionary: Boolean = false,
    /** Folder exports write one zip file per run instead of loose files. Off by default, as on Apple. */
    val archiveExportFiles: Boolean = false,
    /** Folder exports also write one summary of the whole requested range per format. Off by default, as on Apple. */
    val generateRangeSummary: Boolean = false,
    /** With [generateRangeSummary], writes only the summary: no daily files, daily notes or entries. */
    val summaryOnlyExport: Boolean = false,
    val writeMode: WriteMode = WriteMode.OVERWRITE,
    val formatCustomization: FormatCustomization = FormatCustomization(),
    val metricSelection: MetricSelectionState = MetricSelectionState(),
    val dailyNoteInjection: DailyNoteInjectionSettings = DailyNoteInjectionSettings(),
    val individualTracking: IndividualTrackingSettings = IndividualTrackingSettings(),
    /**
     * Default detail level for every [ExportDetailGroup]. Historical global switch; its persisted
     * meaning is unchanged when [detailOverrides] is empty.
     */
    val includeGranularData: Boolean = false,
    /**
     * Per-group detail overrides keyed by [ExportDetailGroup.wireId] with
     * [ExportDetailChoice.wireId] values. Missing on all pre-override settings, which therefore
     * keep their exact previous detail.
     */
    val detailOverrides: Map<String, String> = emptyMap(),
    /** Destination for exports started from the Export screen. */
    val exportTarget: ExportTarget = ExportTarget.DEVICE_FOLDER,
    /** Destination captured when WorkManager creates a scheduled export run. */
    val scheduledExportTarget: ExportTarget = ExportTarget.DEVICE_FOLDER,
    /** Non-secret endpoint configuration. Authorization credentials are encrypted separately. */
    val apiEndpointUrl: String = "",
    /** Non-secret Agent Data gateway base URL for [ExportTarget.AGENT_DATA_GATEWAY] exports. */
    val agentDataGatewayUrl: String = "",
    val subfolder: String = "health",
    val folderOrganization: FolderOrganization = FolderOrganization.FLAT,
    val scheduleEnabled: Boolean = false,
    val scheduleCadenceValue: Int = 1,
    val scheduleCadenceUnit: ScheduleCadenceUnit = ScheduleCadenceUnit.DAYS,
    val scheduleHour: Int = 6,
    val scheduleMinute: Int = 0,
    val scheduleLookbackDays: Int = 1,
    val scheduleDateWindow: ScheduleDateWindow = ScheduleDateWindow.PAST_COMPLETE_DAYS,
    /**
     * Legacy date-only retry list kept for backwards compatibility with v1.3 settings. New code
     * should use [pendingScheduledExportRequests], while writing both fields until v2.0.
     */
    val pendingScheduledRetryDates: List<String> = emptyList(),
    val pendingScheduledExportRequests: List<PendingScheduledExportRequest> = emptyList(),
    /** Execution-only durable pin injected by a scheduled/direct resume. Never persisted as a
     * mutable user preference; new operations resolve and persist their own pin before capture. */
    @Transient
    val executionEnginePin: ExportEnginePin? = null,
    /** True when durable work already resolved renderer authority. A null pin with this marker is
     * explicit legacy and must not inherit a later rollout default. Never persisted as a mutable
     * user preference. */
    @Transient
    val executionEngineAuthorityIsFrozen: Boolean = false,
    /** Operation-only capture authority; never encoded as a mutable/portable preference. */
    @Transient
    val executionSleepCaptureContext: AndroidCaptureContext? = null,
    /** Missing context on recovered work is not permission to read the current preference. */
    @Transient
    val executionSleepCaptureAuthorityIsFrozen: Boolean = false,
    /** Private source-account authority injected by accepted jobs, never a portable preference. */
    @Transient
    val executionProviderCaptureAuthority: HealthProviderCaptureAuthority? = null,
    @Transient
    val executionProviderCaptureAuthorityIsFrozen: Boolean = false,
) {
    /** The saved choice, for editing. Export paths read [outputPlan], which applies Daily notes only. */
    val selectedExportFormats: Set<ExportFormat>
        get() = exportFormats

    fun normalized(): ExportSettings = copy(rawSnapshot = rawSnapshot.normalized())

    fun effectiveDataTypeSelection(): DataTypeSelection =
        metricSelection.toDataTypeSelection().intersect(dataTypes)

    /** Typed overrides; unknown entries from a newer build are ignored rather than guessed. */
    fun typedDetailOverrides(): Map<ExportDetailGroup, ExportDetailChoice> =
        ExportDetailOverrides.validated(detailOverrides)
            ?: detailOverrides.mapNotNull { (key, value) ->
                val group = ExportDetailGroup.fromWireId(key) ?: return@mapNotNull null
                val choice = ExportDetailChoice.fromWireId(value)?.takeIf { it in group.supportedChoices }
                    ?: return@mapNotNull null
                group to choice
            }.toMap()

    /**
     * Detail sections the export writes. [ExportDetailSelection.analyticalExpansion] is kept only
     * when this operation resolves to `android-analytical-v7`, so capture never reads arrays a
     * frozen v4 or wake-date v6 record cannot carry.
     */
    fun exportDetailSelection(): ExportDetailSelection {
        val resolved = ExportDetailSelection.resolve(includeGranularData, typedDetailOverrides())
        if (!resolved.analyticalExpansion) return resolved
        val profile = DailyRecordSchemaProfile.resolve(
            formatCustomization.compatibilitySchemaProfile,
            resolved,
            executionSleepCaptureContext?.sleepDayAttribution,
        )
        return if (profile.writesDetailExpansion) resolved else resolved.copy(analyticalExpansion = false)
    }

    /**
     * Public daily-record profile of local compatibility files for this operation. API v1 output
     * is separately frozen to v4 by [FormatCustomization.forFrozenApiV4].
     */
    fun dailyRecordSchemaProfile(): DailyRecordSchemaProfile = DailyRecordSchemaProfile.resolve(
        formatCustomization.compatibilitySchemaProfile,
        exportDetailSelection(),
        executionSleepCaptureContext?.sleepDayAttribution,
    )

    /**
     * Detail sections capture reads: exported detail plus source detail that individual-entry
     * tracking needs internally. Tracking-only detail is never written to compatibility files.
     */
    fun captureDetailSelection(): ExportDetailSelection =
        if (outputPlan.individualEntries) exportDetailSelection() union individualTracking.requiredDetailSelection()
        else exportDetailSelection()

    fun shouldFetchGranularData(): Boolean = captureDetailSelection().any

    /**
     * Sets one group's explicit choice; null returns it to the default. Explicit choices are kept
     * even when they equal the current default, so changing the default never moves them.
     */
    fun withDetailChoice(group: ExportDetailGroup, choice: ExportDetailChoice?): ExportSettings {
        val updated = typedDetailOverrides().toMutableMap()
        if (choice == null || choice !in group.supportedChoices) updated.remove(group) else updated[group] = choice
        return copy(detailOverrides = ExportDetailOverrides.normalized(updated))
    }

    fun formatFilename(date: LocalDate): String =
        applyDatePlaceholders(sanitizedFilenamePrefix(filenamePrefix) + filenameFormat, date)

    fun formatFolderPath(date: LocalDate): String? {
        val template = folderStructure.ifBlank {
            when (folderOrganization) {
                FolderOrganization.FLAT -> ""
                FolderOrganization.BY_YEAR -> "{year}"
                FolderOrganization.BY_MONTH -> "{month}"
                FolderOrganization.BY_YEAR_MONTH -> "{year}/{month}"
            }
        }
        if (template.isEmpty()) return null
        return applyDatePlaceholders(template, date)
    }

    /**
     * `<subfolder>/<FormatFolder>/<date folders>`. The format folder is added only when
     * [organizeFormatsIntoFolders] is on and a [format] is supplied (Apple `formatFolderPath`).
     */
    fun aggregateSubfolderPath(date: LocalDate, format: ExportFormat? = null): String? = listOfNotNull(
        subfolder.trim('/').takeIf { it.isNotBlank() },
        format?.takeIf { organizeFormatsIntoFolders }?.formatFolderName,
        formatFolderPath(date)?.trim('/')?.takeIf { it.isNotBlank() },
    ).joinToString("/").takeIf { it.isNotBlank() }

    /** Bases gets `-bases` only when it shares a folder with Markdown (Apple `filename(for:format:)`). */
    fun aggregateFileBaseName(date: LocalDate, format: ExportFormat): String {
        val baseName = formatFilename(date)
        val needsSuffix = format == ExportFormat.OBSIDIAN_BASES &&
            !organizeFormatsIntoFolders &&
            ExportFormat.MARKDOWN in selectedExportFormats
        return if (needsSuffix) "$baseName-bases" else baseName
    }

    fun aggregateRelativePath(date: LocalDate, format: ExportFormat): String {
        val fileName = "${aggregateFileBaseName(date, format)}.${format.fileExtension}"
        return listOfNotNull(aggregateSubfolderPath(date, format), fileName).joinToString("/")
    }

    /** The data dictionary sits at the root of the health subfolder, outside format and date folders. */
    fun dataDictionaryRelativePath(): String =
        listOfNotNull(subfolder.trim('/').takeIf { it.isNotBlank() }, DATA_DICTIONARY_FILENAME).joinToString("/")

    /** The run's zip file, in the health subfolder and named after the requested [dates], as on Apple. */
    fun exportArchiveRelativePath(dates: Collection<LocalDate>): String {
        val first = dates.min()
        val last = dates.max()
        val range = if (first == last) "$first" else "${first}_to_$last"
        return listOfNotNull(subfolder.trim('/').takeIf { it.isNotBlank() }, "Health.md Export $range.zip").joinToString("/")
    }

    /** The range summary's file for [format], as on Apple. The dates are always both in the name. */
    fun rangeSummaryRelativePath(start: LocalDate, end: LocalDate, format: ExportFormat): String {
        val suffix = if (format == ExportFormat.OBSIDIAN_BASES && !organizeFormatsIntoFolders) "-bases" else ""
        return listOfNotNull(
            subfolder.trim('/').takeIf { it.isNotBlank() },
            RANGE_SUMMARY_DIRECTORY,
            format.formatFolderName.takeIf { organizeFormatsIntoFolders },
            "Range",
            "${start}_to_$end$suffix.${format.fileExtension}",
        ).joinToString("/")
    }

    companion object {
        /** Same folder as Apple's roll-ups. */
        const val RANGE_SUMMARY_DIRECTORY = "Rollups"
        const val DEFAULT_FILENAME_FORMAT = "{date}"
        /** Same file as Apple (`HealthMdExportSchema.dataDictionaryFilename`). */
        const val DATA_DICTIONARY_FILENAME = "_healthmd_data_dictionary.json"
        // Template preset: keep the frozen Shared Setup folder enum unchanged.
        const val YEAR_WEEK_FOLDER_TEMPLATE = "{weekYear}/Week {week}"

        /** Defaults for a new install or an explicit user reset; persisted legacy decoding is separate. */
        fun newInstallDefaults(): ExportSettings = ExportSettings(
            formatCustomization = FormatCustomization.analyticalDefault(),
            individualTracking = IndividualTrackingSettings.iphoneDefaults(),
            includeDataDictionary = true,
        )

        const val MAX_FILENAME_PREFIX_CHARACTERS = 64
        private const val INVALID_FILENAME_PREFIX_CHARACTERS = "/\\:*?\"<>|{}%"
        private val GRAPHEME_CLUSTER = Regex("\\X")

        /**
         * Apple `AdvancedExportSettings.sanitizedFilenamePrefix`: drops characters invalid in file
         * names, template braces, `%`, control/format characters and line breaks, trims whitespace,
         * then keeps 64 user-visible characters. Shared cases:
         * packages/contracts/filename-prefix/cases.json.
         */
        fun sanitizedFilenamePrefix(raw: String): String {
            if (raw.isEmpty()) return raw
            val cleaned = buildString {
                raw.codePoints().forEach { if (!isInvalidInFilenamePrefix(it)) appendCodePoint(it) }
            }
            return GRAPHEME_CLUSTER.findAll(cleaned.trim(::isSpace))
                .take(MAX_FILENAME_PREFIX_CHARACTERS)
                .joinToString("") { it.value }
                // The cut can expose a space; Apple sanitises again when it builds the file name.
                .trimEnd(::isSpace)
        }

        private fun isInvalidInFilenamePrefix(codePoint: Int): Boolean =
            (codePoint <= 0x7F && codePoint.toChar() in INVALID_FILENAME_PREFIX_CHARACTERS) ||
                when (Character.getType(codePoint).toByte()) {
                    Character.CONTROL, Character.FORMAT,
                    Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR -> true
                    else -> false
                }

        private fun isSpace(character: Char): Boolean = character.category == CharCategory.SPACE_SEPARATOR

        fun applyDatePlaceholders(template: String, date: LocalDate): String {
            var result = template

            // {date} -> yyyy-MM-dd
            result = result.replace("{date}", date.format(DateTimeFormatter.ofPattern("yyyy-MM-dd")))
            // {year} -> yyyy
            result = result.replace("{year}", date.format(DateTimeFormatter.ofPattern("yyyy")))
            // {YR} -> two-digit year (year mod 100, zero-padded; matches the Rust renderer and iOS)
            result = result.replace("{YR}", Math.floorMod(date.year, 100).toString().padStart(2, '0'))
            // {month} -> MM
            result = result.replace("{month}", date.format(DateTimeFormatter.ofPattern("MM")))
            // {day} -> dd
            result = result.replace("{day}", date.format(DateTimeFormatter.ofPattern("dd")))
            // {weekday} -> Monday, Tuesday, etc.
            result = result.replace("{weekday}", date.format(DateTimeFormatter.ofPattern("EEEE", Locale.getDefault())))
            // {monthName} -> January, February, etc.
            result = result.replace("{monthName}", date.format(DateTimeFormatter.ofPattern("MMMM", Locale.getDefault())))
            // {quarter} -> Q1, Q2, Q3, Q4
            val quarter = "Q${(date.monthValue - 1) / 3 + 1}"
            result = result.replace("{quarter}", quarter)

            // ISO fields are locale-independent; calendar-year tokens above remain unchanged.
            result = result.replace("{week}", date.get(java.time.temporal.IsoFields.WEEK_OF_WEEK_BASED_YEAR).toString().padStart(2, '0'))
            result = result.replace("{weekYear}", date.get(java.time.temporal.IsoFields.WEEK_BASED_YEAR).toString().padStart(4, '0'))
            return result
        }
    }
}

@Serializable
enum class FolderOrganization {
    FLAT,
    BY_YEAR,
    BY_MONTH,
    BY_YEAR_MONTH,
}

@Serializable
enum class ScheduleCadenceUnit {
    MINUTES,
    HOURS,
    DAYS,
    WEEKS,
}

@Serializable
enum class ScheduleDateWindow {
    PAST_COMPLETE_DAYS,
    TODAY,
    /** Trailing complete days ending yesterday plus the current calendar day's partial file. */
    PAST_COMPLETE_DAYS_THROUGH_TODAY,
}
