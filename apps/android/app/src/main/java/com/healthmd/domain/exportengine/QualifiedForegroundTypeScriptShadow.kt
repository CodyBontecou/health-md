package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.BloodPressureSample
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.MindfulnessData
import com.healthmd.domain.model.MobilityData
import com.healthmd.domain.model.NutritionData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepSessionEntry
import com.healthmd.domain.model.SleepStageEntry
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.domain.model.VitalsData
import com.healthmd.domain.model.WorkoutData
import com.healthmd.domain.model.WorkoutType
import com.healthmd.domain.model.WriteMode
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneOffset
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

/** Build-qualified foreground comparisons with no destination authority. */
internal object QualifiedForegroundTypeScriptShadow {
    private val jsonOnly = listOf(ExportFormat.JSON)
    private val markdownOnly = listOf(ExportFormat.MARKDOWN)
    private val markdownAndJson = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
    private val customDayKey = FormatCustomization(frontmatterConfig = FrontmatterConfiguration(customDateKey = "day"))
    private val fourFormatSuffixes = linkedMapOf(
        ExportFormat.MARKDOWN to ".md",
        ExportFormat.OBSIDIAN_BASES to "-bases.md",
        ExportFormat.JSON to ".json",
        ExportFormat.CSV to ".csv",
    )
    private val fourFormats = fourFormatSuffixes.keys.toList()
    private val journalDay = LocalDate.of(2026, 3, 15)
    private val journalCapture = HealthData(journalDay, activity = ActivityData(steps = 1_234))
    private val richFidelityAliases = FormatCustomization(
        includeLegacyAndroidAliases = true, includeAndroidNativeFields = true,
    )

    /** The same bounded synthetic capture is independently attested for both saved presentations. */
    private val richFidelityCapture by lazy {
        val at = journalDay.atTime(6, 0)
        val record = mapOf("health_connect_id" to "record-1")
        HealthData(
            date = journalDay,
            sleep = SleepData(sessions = listOf(SleepSessionEntry(
                journalDay.minusDays(1).atTime(22, 0), at, title = "Night sleep", notes = "Restful",
                source = "com.example.sleep", metadata = record,
            ))),
            heart = HeartData(samples = listOf(TimestampedSample(
                at, 61.0, source = "com.example.heart", metadata = record, context = mapOf("zone" to "rest"),
            ))),
            vitals = VitalsData(
                skinTemperatureBaseline = 33.1,
                bloodPressureSamples = listOf(BloodPressureSample(
                    at, 120.0, 80.0, measurementLocation = "left_upper_arm", bodyPosition = "sitting",
                    source = "com.example.bp", metadata = record,
                )),
                bloodGlucoseSamples = listOf(TimestampedSample(
                    at, 92.0, source = "com.example.glucose", metadata = record, context = mapOf(
                        "meal_type" to "breakfast", "specimen_source" to "capillary_blood",
                        "relation_to_meal" to "after_meal",
                    ),
                )),
                bodyTemperatureSamples = listOf(TimestampedSample(
                    at, 36.7, source = "com.example.temp", metadata = record,
                    context = mapOf("measurement_location" to "mouth"),
                )),
                basalBodyTemperatureSamples = listOf(TimestampedSample(
                    at, 36.4, source = "com.example.temp", metadata = record,
                    context = mapOf("measurement_location" to "vagina"),
                )),
                skinTemperatureDeltas = listOf(TimestampedSample(
                    at, 0.2, source = "com.example.skin", metadata = record,
                    context = mapOf("measurement_location" to "wrist", "baseline_celsius" to "33.1"),
                )),
            ),
            mobility = MobilityData(vo2Max = 44.0, vo2MaxMeasurementMethod = "cooper_test"),
        )
    }

    private val journalDataTypes = DataTypeSelection().deselectAll().copy(activity = true)
    private val healthConnectId = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    private val workoutClientId = Regex("[A-Za-z0-9._-]{1,128}")
    private val healthConnectOrigin = Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
    // The frozen metadata field is the Health Connect exercise type code, not a localized label.
    private const val HEALTH_CONNECT_RUNNING_TYPE = "56"

    fun isQualifiedBuild(
        debug: Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE,
        buildType: String = BuildConfig.BUILD_TYPE,
        configuredFrozenV4: String = BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4,
    ): Boolean = debug && buildType == "debug" && configuredFrozenV4 == "shadow"

    fun usesVerifiedJournalFilename(settings: ExportSettings): Boolean {
        if (settings.filenameFormat != "journal-{date}" || settings.subfolder != "health" ||
            settings.folderStructure.isNotEmpty() || settings.folderOrganization != FolderOrganization.FLAT ||
            settings.dataTypes != journalDataTypes || settings.executionEnginePin != null ||
            settings.executionEngineAuthorityIsFrozen || settings.executionProviderCaptureAuthority != null ||
            settings.executionProviderCaptureAuthorityIsFrozen ||
            !AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings)) return false
        if (settings.selectedExportFormats.toList() != fourFormats) return true
        val expected = ExportSettings(exportFormat = ExportFormat.MARKDOWN, exportFormats = fourFormats.toSet(),
            filenameFormat = "journal-{date}", dataTypes = journalDataTypes)
        return settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) == expected
    }

    internal fun usesDefaultFlatStepFormats(settings: ExportSettings): Boolean {
        val formats = settings.selectedExportFormats.toList()
        if (formats.isEmpty() || formats != fourFormats.filter(formats::contains)) return false
        return matchesDefaultFlatSettings(settings, formats)
    }

    internal fun usesDefaultIsoWeekStepFormats(settings: ExportSettings): Boolean =
        settings.folderStructure == ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE && settings.includeMetadata &&
            usesDefaultFlatStepFormats(settings.copy(folderStructure = ""))

    internal fun defaultNestedStepFolder(settings: ExportSettings): FolderOrganization? {
        val folder = settings.folderOrganization
        val formats = settings.selectedExportFormats.toList()
        val admittedFormats = formats == markdownAndJson || formats.singleOrNull() == ExportFormat.OBSIDIAN_BASES ||
            (folder == FolderOrganization.BY_YEAR_MONTH && formats == fourFormats)
        if (folder !in nestedStepPresets || settings.folderStructure.isNotEmpty() || !settings.includeMetadata ||
            !admittedFormats) return null
        return folder.takeIf {
            matchesDefaultFlatSettings(settings.copy(folderOrganization = FolderOrganization.FLAT), formats)
        }
    }

    internal fun usesFreshLosAngelesStepPair(settings: ExportSettings): Boolean =
        settings.includeMetadata && settings.selectedExportFormats.toList() == markdownAndJson &&
            matchesDefaultFlatSettings(settings, markdownAndJson, calendarZoneId = "America/Los_Angeles")

    internal fun usesDefaultFlatRichSummaryWithoutMetadata(settings: ExportSettings): Boolean {
        val formats = settings.selectedExportFormats.toList()
        return !settings.includeMetadata && formats.isNotEmpty() && formats == fourFormats.filter(formats::contains) &&
            matchesDefaultFlatSettings(settings, formats)
    }

    internal fun usesDefaultFlatGroupedGranular(settings: ExportSettings): Boolean {
        val formats = settings.selectedExportFormats.toList()
        return settings.includeGranularData && settings.includeMetadata && formats.isNotEmpty() &&
            formats == fourFormats.filter(formats::contains) &&
            matchesDefaultFlatSettings(settings, formats, includeGranularData = true)
    }

    internal fun usesDefaultFlatGroupedGranularWithoutMetadata(settings: ExportSettings): Boolean =
        !settings.includeMetadata && settings.includeGranularData && settings.selectedExportFormats.toList() == fourFormats &&
            matchesDefaultFlatSettings(settings, fourFormats, includeGranularData = true)

    internal fun usesDefaultFlatGroupedGranularBasesWithoutMetadata(settings: ExportSettings): Boolean {
        val formats = settings.selectedExportFormats.toList()
        return !settings.includeMetadata && settings.includeGranularData &&
            formats.singleOrNull() == ExportFormat.OBSIDIAN_BASES &&
            matchesDefaultFlatSettings(settings, formats, includeGranularData = true)
    }

    internal fun usesDefaultFlatGroupedGranularSubsetWithoutMetadata(settings: ExportSettings): Boolean {
        val formats = settings.selectedExportFormats.toList()
        return !settings.includeMetadata && settings.includeGranularData &&
            admitsAdditionalMetadataOffGroupedGranularFormats(formats) &&
            matchesDefaultFlatSettings(settings, formats, includeGranularData = true)
    }

    internal fun admitsAdditionalMetadataOffGroupedGranularFormats(formats: List<ExportFormat>): Boolean =
        formats.isNotEmpty() && formats.size < fourFormats.size &&
            formats.singleOrNull() != ExportFormat.OBSIDIAN_BASES &&
            formats == fourFormats.filter(formats::contains)

    private fun matchesDefaultFlatSettings(
        settings: ExportSettings,
        formats: List<ExportFormat>,
        includeGranularData: Boolean = false,
        calendarZoneId: String = "UTC",
    ): Boolean {
        val capture = settings.executionSleepCaptureContext ?: return false
        if (!settings.executionSleepCaptureAuthorityIsFrozen || capture.zoneId.id != calendarZoneId ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || capture.exportProfileID != null) return false
        val defaults = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(),
            includeMetadata = settings.includeMetadata, includeGranularData = includeGranularData)
        return settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) ==
            defaults
    }

    /** Captured private settings proof for the four historical Berlin detail routes. */
    internal fun usesDefaultFlatBerlinDetail(settings: ExportSettings): Boolean {
        val capture = settings.executionSleepCaptureContext ?: return false
        if (!settings.executionSleepCaptureAuthorityIsFrozen || capture.zoneId.id != "Europe/Berlin" ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || capture.exportProfileID != null) return false
        val defaults = ExportSettings(
            exportFormats = settings.exportFormats,
            includeGranularData = settings.includeGranularData,
        )
        val expected = when (settings.exportDetailSelection()) {
            ExportDetailSelection(sleepSessions = true, sleepStages = true, sleepSessionList = true) ->
                defaults.withDetailChoice(ExportDetailGroup.SLEEP, ExportDetailChoice.DETAILED)
            ExportDetailSelection.UNIFORM_DETAILED.copy(heart = false) ->
                defaults.withDetailChoice(ExportDetailGroup.HEART, ExportDetailChoice.SUMMARY)
            ExportDetailSelection(sleepSessions = true, sleepSessionList = true) ->
                defaults.withDetailChoice(ExportDetailGroup.SLEEP, ExportDetailChoice.SESSIONS)
            ExportDetailSelection.UNIFORM_DETAILED -> defaults
            else -> return false
        }
        return settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) == expected
    }

    internal fun usesVerifiedJournalPair(settings: ExportSettings): Boolean {
        val capture = settings.executionSleepCaptureContext ?: return false
        if (!settings.executionSleepCaptureAuthorityIsFrozen || capture.zoneId.id != "UTC" ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || capture.exportProfileID != null ||
            settings.selectedExportFormats.toList() != markdownAndJson) return false
        val expected = ExportSettings(exportFormat = ExportFormat.MARKDOWN, exportFormats = markdownAndJson.toSet(),
            filenameFormat = "journal-{date}", dataTypes = journalDataTypes)
        return settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) ==
            expected
    }

    suspend fun <T> withOwnerDay(date: LocalDate, freshSingleDay: Boolean = false, block: suspend () -> T): T =
        withContext(ForegroundOwnerDay(date, freshSingleDay)) { block() }

    /** The original one-shot provider result is the scope for this manual range comparison. */
    internal fun admitsFreshStepRange(
        dates: List<LocalDate>,
        capturedByDate: Map<LocalDate, HealthData>,
        settings: ExportSettings,
    ): Boolean {
        if (dates.size !in 2..3 || dates.zipWithNext().any { (left, right) ->
                right.toEpochDay() - left.toEpochDay() != 1L
            } || dates.any { it.year !in 1..9999 } || capturedByDate.keys.any { it !in dates } ||
            !settings.includeMetadata || !usesDefaultFlatStepFormats(settings)) return false

        val pairFormats = settings.selectedExportFormats.toList() == markdownAndJson
        if (dates.size == 3 && (!pairFormats || capturedByDate.size !in 2..3 ||
                dates.first() !in capturedByDate || dates.last() !in capturedByDate)) return false

        var ownerCount = 0
        for (date in dates) {
            val captured = capturedByDate[date] ?: continue
            if (dates.size == 2 && captured == HealthData(date)) continue
            val steps = captured.activity.steps ?: return false
            if (steps <= 0 || captured != HealthData(date, activity = ActivityData(steps = steps))) return false
            ownerCount++
        }
        return ownerCount >= 2 || (dates.size == 2 && ownerCount == 1 && pairFormats)
    }

    internal suspend fun <T> withStepRangeDay(date: LocalDate, block: suspend () -> T): T =
        withContext(ForegroundStepRangeDay(date)) { block() }

    internal suspend fun <T> withStepPreviewDay(date: LocalDate, block: suspend () -> T): T =
        withContext(ForegroundStepPreviewDay(date)) { block() }

    internal suspend fun admitsStepPreviewCandidate(data: HealthData, settings: ExportSettings): Boolean {
        val preview = currentCoroutineContext()[ForegroundStepPreviewDay] ?: return false
        return isQualifiedBuild() && preview.date == data.date && settings.includeMetadata &&
            usesDefaultFlatStepFormats(settings) && settings.metricSelection.isEnabled("steps") && isPositivePlainStepDay(data)
    }

    internal suspend fun requiresMatchedStepIncumbents(request: FrozenDailyAggregateExportRequest): Boolean {
        val context = currentCoroutineContext()
        if (context[ForegroundStepRangeDay] != null || context[ForegroundStepPreviewDay] != null) return true
        val owner = context[ForegroundOwnerDay] ?: return false
        if (!owner.freshSingleDay || owner.date != request.data.date || !isPositivePlainStepDay(request.data)) return false
        if (request.defaultNestedStepFolder != null) return true
        if (request.formats == fourFormats) return request.usesVerifiedJournalFilename
        // Saved ISO Week and metadata-off subsets need both incumbent plans.
        return request.usesDefaultIsoWeekStepFormats ||
            (!request.includeMetadata && request.formats != markdownAndJson && request.usesDefaultFlatStepFormats)
    }

    internal suspend fun admitsScopedNightNote(data: HealthData, settings: ExportSettings): Boolean {
        val owner = currentCoroutineContext()[ForegroundOwnerDay] ?: return false
        val capture = settings.executionSleepCaptureContext ?: return false
        if (!isQualifiedBuild() || !owner.freshSingleDay || owner.date != data.date || data != journalCapture ||
            !settings.executionSleepCaptureAuthorityIsFrozen || capture.zoneId.id != "UTC" ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || capture.exportProfileID != null) return false
        val defaults = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, createIfMissing = false,
                injectMarkdownSections = true))
        return settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) ==
            defaults
    }

    /** Exact already-characterized legacy APPEND payload; no existing destination content enters JS. */
    internal suspend fun admitsAppendOwner(data: HealthData, settings: ExportSettings): Boolean {
        val owner = currentCoroutineContext()[ForegroundOwnerDay] ?: return false
        val capture = settings.executionSleepCaptureContext ?: return false
        if (!isQualifiedBuild() ||
            !owner.freshSingleDay || owner.date != data.date || data != journalCapture ||
            capture.zoneId.id != "UTC" || capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            (capture.exportProfileID != null &&
                capture.exportProfileID != AndroidExportProfile.android_frozen_v4.publicProfileId) ||
            !settings.executionSleepCaptureAuthorityIsFrozen) return false
        // Exact defaults also reject pins, staged/frozen authority, provider overrides, notes,
        // entries, custom paths/settings, and unrelated endpoint/credential plumbing.
        val defaults = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            writeMode = WriteMode.APPEND,
        )
        return settings.copy(executionSleepCaptureContext = null,
            executionSleepCaptureAuthorityIsFrozen = false) == defaults
    }

    private val updatePayloadCapture = HealthData(journalDay,
        activity = ActivityData(steps = 1_234), body = BodyData(weight = 81.0, height = 1.8, bmi = 25.0))

    /** Actual native settings and owner proof for NEW payloads, never destination UPDATE effects. */
    internal suspend fun withGeneratedUpdatePayloads(
        data: HealthData,
        settings: ExportSettings,
        compare: suspend () -> Unit,
    ) {
        val owner = currentCoroutineContext()[ForegroundOwnerDay] ?: return
        val clock = settings.executionSleepCaptureContext ?: return
        if (!isQualifiedBuild() || !owner.freshSingleDay || owner.date != data.date ||
            data != updatePayloadCapture || !settings.executionSleepCaptureAuthorityIsFrozen ||
            clock.zoneId.id != "UTC" || clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            clock.exportProfileID != null || settings.exportFormats.toList() != fourFormats) return
        val defaults = ExportSettings(exportFormat = ExportFormat.MARKDOWN,
            exportFormats = fourFormats.toSet(), writeMode = WriteMode.UPDATE)
        if (settings.copy(executionSleepCaptureContext = null,
                executionSleepCaptureAuthorityIsFrozen = false) != defaults) return
        // Rechecked at the already-rendered boundary; the block has no path/settings lookup.
        withContext(GeneratedUpdatePayloadOwner(data.date)) { compare() }
    }

    fun productionUpdatePayloadObserver(context: Context): DailyAggregateTypeScriptShadowObserver? =
        updatePayloadObserver(enabled = isQualifiedBuild(), candidate = {
            val core = HealthMdCoreService()
            NativeTypeScriptDailyShadowPlanner(
                registryProvider = { request ->
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
            )
        })

    fun updatePayloadObserver(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) }, evidenceSink = evidence,
        )
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val context = currentCoroutineContext()
            val owner = context[ForegroundOwnerDay]
            val prepared = context[GeneratedUpdatePayloadOwner]
            val clock = request.captureContext
            if (isQualifiedBuild() && owner?.freshSingleDay == true && owner.date == request.data.date &&
                prepared?.date == request.data.date && request.data == updatePayloadCapture &&
                request.profile == AndroidExportProfile.android_frozen_v4 && request.mode == ExportEngineMode.shadow &&
                request.suppliedPin == null && clock?.zoneId?.id == "UTC" &&
                clock.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS && clock.exportProfileID == null &&
                request.formats == fourFormats && request.includeMetadata && request.groupByCategory &&
                !request.includeGranularData && request.detail == ExportDetailSelection() &&
                request.metricSelection == MetricSelectionState() && request.customization == FormatCustomization() &&
                matchesFormatPaths(request, incumbent, request.data.date.toString())) {
                // OVERWRITE is the diagnostic role for raw newly-generated payloads only.
                comparing.observe(request.forFreshForegroundShadow(), incumbent)
            }
        }
    }

    private class GeneratedUpdatePayloadOwner(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<GeneratedUpdatePayloadOwner>
    }

    fun productionAppendObserver(context: Context): DailyAggregateTypeScriptShadowObserver? = appendObserver(
        enabled = isQualifiedBuild(),
        candidate = {
            val core = HealthMdCoreService()
            val planner = NativeTypeScriptDailyShadowPlanner(
                registryProvider = { request ->
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
            )
            DailyAggregateTypeScriptCandidatePlanner { request -> planner.planAppend(request) }
        },
    )

    fun appendObserver(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) }, evidenceSink = evidence,
        )
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[ForegroundOwnerDay]
            val capture = request.captureContext
            val item = incumbent.items.singleOrNull()
            if (isQualifiedBuild() &&
                owner?.freshSingleDay == true && owner.date == request.data.date &&
                request.data == journalCapture && request.mode == ExportEngineMode.shadow &&
                request.profile == AndroidExportProfile.android_frozen_v4 && request.suppliedPin == null &&
                capture?.zoneId?.id == "UTC" && capture.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
                (capture.exportProfileID == null || capture.exportProfileID == request.profile.publicProfileId) &&
                request.formats == jsonOnly &&
                request.includeMetadata && request.groupByCategory && !request.includeGranularData &&
                request.detail == ExportDetailSelection() && request.metricSelection == MetricSelectionState() &&
                request.customization == FormatCustomization() && request.aggregateSubfolder == "health" &&
                request.baseName == journalDay.toString() &&
                request.relativePath(ExportFormat.JSON) == "health/$journalDay.json" &&
                item?.relativePath == request.relativePath(ExportFormat.JSON) && item.mediaType == "application/json" &&
                item.writeMode == ExportArtifactWriteMode.append && item.content.size <= 8192) {
                comparing.observe(request.forFreshForegroundShadow(), incumbent)
            }
        }
    }

    fun productionObserver(
        context: Context,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? = productionObserver(context, evidence, matchedRichOnly = false)

    fun productionRichSummaryObserver(
        context: Context,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? = productionObserver(context, evidence, matchedRichOnly = true)

    private fun productionObserver(
        context: Context,
        evidence: TypeScriptDailyShadowEvidenceSink,
        matchedRichOnly: Boolean,
    ): DailyAggregateTypeScriptShadowObserver? = qualifiedObserver(
        enabled = isQualifiedBuild(),
        candidate = {
            val core = HealthMdCoreService()
            NativeTypeScriptDailyShadowPlanner(
                registryProvider = { request ->
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
            )
        },
        evidence = evidence,
        matchedRichOnly = matchedRichOnly,
    )

    fun observer(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? = qualifiedObserver(enabled, candidate, evidence, matchedRichOnly = false)

    internal fun richSummaryObserver(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? = qualifiedObserver(enabled, candidate, evidence, matchedRichOnly = true)

    private fun qualifiedObserver(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink,
        matchedRichOnly: Boolean,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) },
            evidenceSink = evidence,
        )
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val context = currentCoroutineContext()
            val previewDate = context[ForegroundStepPreviewDay]?.date
            val rangeDate = context[ForegroundStepRangeDay]?.date
            val boundedStepDate = previewDate ?: rangeDate
            val owner = context[ForegroundOwnerDay]
            if (boundedStepDate != null) {
                if (!matchedRichOnly && boundedStepDate == request.data.date &&
                    admitsDefaultStepPlan(request, incumbent)) {
                    comparing.observe(request.forFreshForegroundShadow(), incumbent)
                }
            } else if (owner != null && owner.date == request.data.date) {
                val boundedGranular = matchedRichOnly && owner.freshSingleDay &&
                    admitsBoundedGroupedGranular(request, incumbent)
                val admitted = if (matchedRichOnly) {
                    owner.freshSingleDay && (boundedGranular || admitsRichSummary(request, incumbent) ||
                        admitsBerlinDetail(request, incumbent))
                } else admits(request, incumbent, owner.freshSingleDay)
                if (admitted) {
                    val candidate = request.forFreshForegroundShadow(
                        groupedGranularFormatSubset = boundedGranular && request.formats != fourFormats,
                    )
                    comparing.observe(candidate, incumbent)
                }
            }
        }
    }

    private fun isPositivePlainStepDay(data: HealthData): Boolean {
        val steps = data.activity.steps ?: return false
        return steps > 0 && data.date.year in 1..9999 &&
            data == HealthData(data.date, activity = ActivityData(steps = steps))
    }

    private fun admitsDefaultStepPlan(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
    ): Boolean {
        val capture = request.captureContext ?: return false
        return request.profile == AndroidExportProfile.android_frozen_v4 && request.mode == ExportEngineMode.shadow &&
            request.suppliedPin == null && capture.zoneId.id == "UTC" &&
            capture.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS && capture.exportProfileID == null &&
            request.usesDefaultFlatStepFormats && request.includeMetadata &&
            request.metricSelection.isEnabled("steps") && isPositivePlainStepDay(request.data) &&
            matchesFormatPaths(request, incumbent)
    }

    private fun admits(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
        freshSingleDay: Boolean,
    ): Boolean {
        val capture = request.captureContext ?: return false
        if (request.mode != ExportEngineMode.shadow || request.profile != AndroidExportProfile.android_frozen_v4 ||
            request.suppliedPin != null || capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            (capture.exportProfileID != null && capture.exportProfileID != request.profile.publicProfileId) ||
            !request.groupByCategory) return false
        if (freshSingleDay && request.formats != fourFormats && request.usesDefaultIsoWeekStepFormats &&
            capture.zoneId.id == "UTC" && capture.exportProfileID == null && request.includeMetadata &&
            isPositivePlainStepDay(request.data)) {
            val date = request.data.date
            if (date.get(java.time.temporal.IsoFields.WEEK_BASED_YEAR) !in 1..9999) return false
            val directory = isoWeekPreset.aggregateSubfolderPath(date) ?: return false
            return matchesFormatPaths(request, incumbent, directory = directory)
        }
        val nestedStepPreset = request.defaultNestedStepFolder?.let(nestedStepPresets::get)
        if (freshSingleDay && nestedStepPreset != null &&
            capture.zoneId.id == "UTC" && capture.exportProfileID == null && request.includeMetadata &&
            isPositivePlainStepDay(request.data)) {
            val directory = nestedStepPreset.aggregateSubfolderPath(request.data.date) ?: return false
            return matchesFormatPaths(request, incumbent, directory = directory)
        }
        // For this newly characterized family every mask, including the previously sampled masks,
        // must agree with the actual native plan before a host starts. Other proven routes keep their gates.
        val savedStepFormatsMatch = when (capture.zoneId.id) {
            "UTC" -> request.usesDefaultFlatStepFormats || request.usesVerifiedJournalPair
            "America/Los_Angeles" -> request.usesFreshLosAngelesStepPair
            else -> false
        }
        if (freshSingleDay && savedStepFormatsMatch &&
            (request.includeMetadata || request.formats != fourFormats) &&
            capture.exportProfileID == null && request.data.date.year in 1..9999 &&
            (request.data.activity.steps ?: 0) > 0 && admitsSteps(request)) {
            val date = request.data.date
            val baseName = if (request.usesVerifiedJournalPair) "journal-$date" else date.toString()
            return matchesFormatPaths(request, incumbent, baseName)
        }
        if (request.includeGranularData || request.detail.any || request.detail.sleepSessionList ||
            request.detail.analyticalExpansion) return admitsVerifiedGroupedDetail(request) ||
            admitsVerifiedRichFidelity(request, incumbent)

        if (request.customization != FormatCustomization()) {
            return capture.zoneId.id == "UTC" && request.customization == customDayKey &&
                request.formats == fourFormats && request.includeMetadata &&
                request.metricSelection == MetricSelectionState() && admitsFourFormatPaths(request, "health") &&
                admitsSteps(request)
        }
        return when (capture.zoneId.id) {
            "UTC" -> (admitsArtifacts(request) &&
                (admitsSteps(request) || admitsProviderBodySummary(request) ||
                    admitsProviderSleep(request) || admitsProviderWorkout(request))) ||
                admitsIsoWeekSteps(request) || admitsMarkdownOnlySteps(request) ||
                (freshSingleDay && admitsJournalFilename(request, incumbent)) ||
                admitsBodySummaryFormatSubset(request, incumbent)
            "America/Los_Angeles" -> request.formats == fourFormats && request.includeMetadata &&
                request.metricSelection == MetricSelectionState() && admitsFourFormatPaths(request, "health") &&
                admitsSteps(request)
            else -> false
        }
    }

    /** Exact synthetic donor only; broader historical families require a separate cost/parity gate. */
    private fun admitsVerifiedGroupedDetail(request: FrozenDailyAggregateExportRequest): Boolean {
        val capture = request.captureContext ?: return false
        if (!isQualifiedBuild() || capture.zoneId.id != "UTC" || capture.exportProfileID != null ||
            request.data.date != journalDay || !request.includeGranularData ||
            request.detail != ExportDetailSelection.UNIFORM_DETAILED ||
            request.formats != fourFormats || !request.includeMetadata ||
            request.customization != FormatCustomization() || request.metricSelection != MetricSelectionState() ||
            !admitsFourFormatPaths(request, "health")) return false
        val data = request.data
        if (data.sleep.stages.size != 4 || data.heart.samples.size != 5 || data.heart.hrvSamples.size != 2 ||
            data.vitals.bloodOxygenSamples.size != 3 || data.vitals.bloodGlucoseSamples.size != 2 ||
            data.vitals.respiratoryRateSamples.size != 2 || data.workouts.size != 1) return false
        val samples = listOf(data.heart.samples, data.heart.hrvSamples, data.vitals.bloodOxygenSamples,
            data.vitals.bloodGlucoseSamples, data.vitals.respiratoryRateSamples)
        if (samples.any { group -> group.any { it != TimestampedSample(it.time, it.value) } } ||
            data.sleep.stages.any {
                it.stage.length > 5 || it.stage !in setOf("deep", "rem", "light", "awake") ||
                    it != SleepStageEntry(it.startTime, it.endTime, it.stage)
            }) return false
        val workout = data.workouts.single()
        if (workout != WorkoutData(workout.workoutType, workout.startTime, duration = workout.duration,
                calories = workout.calories, distance = workout.distance)) return false
        // Construct only the bounded typed shape. All other arrays, source IDs, maps and strings
        // must be default before serializing; the digest below then fixes the exact donor values.
        if (legacyGroupedProjection(data) != data) return false
        return try {
            sha256Hex(Json.encodeToString(HealthData.serializer(), data).encodeToByteArray()) ==
                "758afa588a91266c4f1730c07126483c5aef99aba16ae408c8ce436ee4e63684"
        } catch (_: IllegalArgumentException) {
            false
        }
    }

    /** Called by the planner's matched-incumbents slot only. The writer keeps its native plan. */
    private fun admitsRichSummary(request: FrozenDailyAggregateExportRequest, incumbent: ExportArtifactPlan): Boolean {
        val capture = request.captureContext ?: return false
        val usesDefaultSettings = if (request.includeMetadata) request.usesDefaultFlatStepFormats
            else request.usesDefaultFlatRichSummaryWithoutMetadata
        if (request.profile != AndroidExportProfile.android_frozen_v4 || request.mode != ExportEngineMode.shadow ||
            request.suppliedPin != null || capture.zoneId.id != "UTC" || capture.exportProfileID != null ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            !usesDefaultSettings || !request.groupByCategory ||
            request.customization != FormatCustomization() || request.metricSelection != MetricSelectionState() ||
            request.includeGranularData || request.detail != ExportDetailSelection() ||
            !matchesFormatPaths(request, incumbent) ||
            incumbent.totalByteCount > 131_072uL || incumbent.items.any { it.byteCount > 65_536uL }) return false
        return admitsRichSummaryData(request.data)
    }

    /** The planner supplies an exact Kotlin/Rust match before entering this observer. */
    private fun admitsBoundedGroupedGranular(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
    ): Boolean {
        val capture = request.captureContext ?: return false
        val usesDefaultSettings = if (request.includeMetadata) request.usesDefaultFlatGroupedGranular
            else (request.usesDefaultFlatGroupedGranularWithoutMetadata && request.formats == fourFormats) ||
                (request.usesDefaultFlatGroupedGranularBasesWithoutMetadata &&
                    request.formats.singleOrNull() == ExportFormat.OBSIDIAN_BASES) ||
                (request.usesDefaultFlatGroupedGranularSubsetWithoutMetadata &&
                    admitsAdditionalMetadataOffGroupedGranularFormats(request.formats))
        if (request.profile != AndroidExportProfile.android_frozen_v4 || request.mode != ExportEngineMode.shadow ||
            request.suppliedPin != null || capture.zoneId.id != "UTC" || capture.exportProfileID != null ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            !usesDefaultSettings || !request.groupByCategory ||
            request.customization != FormatCustomization() || request.metricSelection != MetricSelectionState() ||
            !request.includeGranularData || request.detail != ExportDetailSelection.UNIFORM_DETAILED ||
            !matchesFormatPaths(request, incumbent) ||
            incumbent.totalByteCount > 131_072uL || incumbent.items.any { it.byteCount > 65_536uL }) return false

        val data = request.data
        if (data.sleep.stages.size != 4 || data.heart.samples.size != 5 || data.heart.hrvSamples.size != 2 ||
            data.vitals.bloodOxygenSamples.size != 3 || data.vitals.bloodGlucoseSamples.size !in 1..2 ||
            data.vitals.respiratoryRateSamples.size != 2 || data.workouts.size != 1 ||
            !admitsRichSummaryData(data)) return false
        val series = listOf(data.heart.samples, data.heart.hrvSamples, data.vitals.bloodOxygenSamples,
            data.vitals.bloodGlucoseSamples, data.vitals.respiratoryRateSamples)
        if (series.any { samples -> samples.zipWithNext().any { (previous, next) -> previous.time >= next.time } }) {
            return false
        }
        // Leave every previously admitted literal donor with the generic observer.
        return !admitsVerifiedGroupedDetail(request) && !admitsVerifiedRichFidelity(request, incumbent)
    }

    /** Current Kotlin/Rust implementations must agree before this comparison is offered. */
    private fun admitsBerlinDetail(request: FrozenDailyAggregateExportRequest, incumbent: ExportArtifactPlan): Boolean {
        val capture = request.captureContext ?: return false
        if (request.profile != AndroidExportProfile.android_frozen_v4 || request.mode != ExportEngineMode.shadow ||
            request.suppliedPin != null || capture.zoneId.id != "Europe/Berlin" || capture.exportProfileID != null ||
            capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || !request.usesDefaultFlatBerlinDetail ||
            !NativeTypeScriptDailyShadowPlanner.admitsLocalOverwriteDetail(request) ||
            !matchesFormatPaths(request, incumbent) || incumbent.totalByteCount > 131_072uL ||
            incumbent.items.any { it.byteCount > 65_536uL }) return false

        val data = request.data
        val day = data.date
        if (day.year !in 2..9998) return false
        val sleep = data.sleep
        if (sleep.sessions.size != 2) return false
        val (nap, night) = sleep.sessions
        if (nap.startTime.toLocalDate() != day || nap.endTime.toLocalDate() != day ||
            night.startTime.toLocalDate() != day || night.endTime.toLocalDate() != day.plusDays(1) ||
            nap.endTime > night.startTime || sleep.sessionStart != nap.startTime || sleep.sessionEnd != night.endTime) return false

        val rules = capture.zoneId.rules
        fun sourceOffset(local: LocalDateTime, exact: ExactSourceTimestamp?): ZoneOffset? {
            if (exact == null || local.nano != 0 || exact.nano != 0) return null
            return rules.getValidOffsets(local).singleOrNull()?.takeIf {
                exact.offset == it.id && exact.epochSecond == local.toEpochSecond(it)
            }
        }
        fun duration(session: SleepSessionEntry): Long? {
            if (session.notes != null || session.metadata.isNotEmpty() || session.identity != null ||
                session.source?.takeIf { it.length in 1..128 && healthConnectOrigin.matches(it) } == null ||
                session.title?.let { it.length !in 1..32 || it.any { char -> char !in 'A'..'Z' && char !in 'a'..'z' && char != ' ' } } == true ||
                sourceOffset(session.startTime, session.exactStartTime) == null ||
                sourceOffset(session.endTime, session.exactEndTime) == null) return null
            return (checkNotNull(session.exactEndTime).epochSecond - checkNotNull(session.exactStartTime).epochSecond)
                .takeIf { it in 1..86_400 }
        }

        val napSeconds = duration(nap) ?: return false
        val nightSeconds = duration(night) ?: return false
        val nightStart = checkNotNull(sourceOffset(night.startTime, night.exactStartTime))
        val nightEnd = checkNotNull(sourceOffset(night.endTime, night.exactEndTime))
        if (nightStart.totalSeconds <= nightEnd.totalSeconds) return false

        val stage = sleep.stages.singleOrNull() ?: return false
        if (stage != SleepStageEntry(stage.startTime, stage.endTime, "deep") ||
            stage.startTime < night.startTime || stage.endTime > night.endTime ||
            stage.startTime.nano != 0 || stage.endTime.nano != 0) return false
        val stageStart = rules.getValidOffsets(stage.startTime).singleOrNull() ?: return false
        val stageEnd = rules.getValidOffsets(stage.endTime).singleOrNull() ?: return false
        val stageSeconds = stage.endTime.toEpochSecond(stageEnd) - stage.startTime.toEpochSecond(stageStart)
        val sleepSeconds = napSeconds + nightSeconds
        if (stageSeconds !in 1..nightSeconds || sleep.totalDuration != sleepSeconds.seconds ||
            sleep.inBedTime != sleep.totalDuration || sleep.deepSleep != stageSeconds.seconds ||
            sleep.remSleep != Duration.ZERO || sleep.lightSleep != Duration.ZERO || sleep.awakeTime != Duration.ZERO) return false

        val heart = data.heart
        val vitals = data.vitals
        val series = listOf(heart.samples, heart.hrvSamples, vitals.bloodOxygenSamples)
        if (series.any { it.size != 1 || !admitsBareSamples(it, 1, day) } ||
            !validRichSummaryAmount(vitals.bloodOxygenSamples.single().value, 1.0) ||
            (heart.averageHeartRate ?: 0.0) <= 0.0 || !validRichSummaryAmount(heart.averageHeartRate) ||
            (vitals.bloodOxygenAvg ?: 0.0) <= 0.0 || !validRichSummaryAmount(vitals.bloodOxygenAvg, 1.0)) return false
        return data == HealthData(day, sleep = sleep,
            heart = HeartData(averageHeartRate = heart.averageHeartRate, samples = heart.samples, hrvSamples = heart.hrvSamples),
            vitals = VitalsData(bloodOxygenAvg = vitals.bloodOxygenAvg, bloodOxygenSamples = vitals.bloodOxygenSamples))
    }

    private fun admitsRichSummaryData(data: HealthData): Boolean {
        val day = data.date
        if (day.year !in 2..9999 || (data.heart.averageHeartRate ?: 0.0) <= 0.0 ||
            (data.vitals.bloodOxygenAvg ?: 0.0) <= 0.0 || !data.nutrition.hasData) return false

        val sleep = data.sleep
        val previousDay = day.minusDays(1)
        val bed = sleep.sessionStart
        val wake = sleep.sessionEnd
        if ((bed == null) != (wake == null) || (bed != null && wake != null &&
                (bed.toLocalDate() !in previousDay..day || wake.toLocalDate() !in previousDay..day ||
                    bed >= wake || bed.nano != 0 || wake.nano != 0))) return false
        if (sleep.stages.size > 4 || sleep.stages.any { stage ->
                stage.stage !in legacySleepStageNames || bed == null || wake == null ||
                    stage.startTime < bed || stage.endTime > wake || stage.startTime >= stage.endTime ||
                    stage.startTime.nano != 0 || stage.endTime.nano != 0 ||
                    stage != SleepStageEntry(stage.startTime, stage.endTime, stage.stage)
            } || sleep.stages.zipWithNext().any { (left, right) -> left.endTime > right.startTime }) return false
        if (listOf(sleep.totalDuration, sleep.deepSleep, sleep.remSleep, sleep.lightSleep, sleep.awakeTime, sleep.inBedTime)
                .any { it < Duration.ZERO || it > 48.hours }) return false

        val heart = data.heart
        val vitals = data.vitals
        if (!admitsBareSamples(heart.samples, 5, day) || !admitsBareSamples(heart.hrvSamples, 2, day) ||
            !admitsBareSamples(vitals.bloodOxygenSamples, 3, day, maximum = 1.0) ||
            !admitsBareSamples(vitals.bloodGlucoseSamples, 2, day) ||
            !admitsBareSamples(vitals.respiratoryRateSamples, 2, day)) return false

        if (data.workouts.size > 1) return false
        val workout = data.workouts.firstOrNull()
        if (workout != null && (workout.workoutType != WorkoutType.RUNNING || workout.startTime.toLocalDate() != day ||
                workout.startTime.nano != 0 || workout.duration <= Duration.ZERO || workout.duration > 24.hours ||
                workout != WorkoutData(workout.workoutType, workout.startTime, duration = workout.duration,
                    calories = workout.calories, distance = workout.distance))) return false

        val activity = data.activity
        val body = data.body
        val nutrition = data.nutrition
        if (listOf(activity.steps, activity.flightsClimbed, data.mindfulness.mindfulSessions).any { it != null && it < 0 } ||
            !listOf(vitals.bloodOxygenAvg, vitals.bloodOxygenMin, vitals.bloodOxygenMax, body.bodyFatPercentage)
                .all { validRichSummaryAmount(it, 1.0) }) return false
        return legacyGroupedProjection(data) == data &&
            listOf(activity.activeCalories, activity.exerciseMinutes, activity.walkingRunningDistance,
                activity.basalEnergyBurned, activity.cyclingDistance, heart.restingHeartRate, heart.averageHeartRate,
                heart.hrv, heart.heartRateMin, heart.heartRateMax, vitals.respiratoryRateAvg, vitals.respiratoryRateMin,
                vitals.respiratoryRateMax, body.weight, body.height, body.bmi, nutrition.dietaryEnergy,
                nutrition.protein, nutrition.carbohydrates, nutrition.fat, nutrition.fiber, nutrition.sugar,
                nutrition.water, nutrition.caffeine, data.mobility.walkingSpeed, data.mobility.vo2Max,
                data.mindfulness.mindfulnessMinutes, workout?.calories, workout?.distance)
                .all { validRichSummaryAmount(it) }
    }

    private val legacySleepStageNames = setOf("deep", "rem", "light", "awake")

    private fun validRichSummaryAmount(value: Double?, maximum: Double = 1_000_000.0): Boolean =
        value == null || (value in 0.0..maximum && value.toRawBits() != Long.MIN_VALUE)

    private fun admitsBareSamples(
        samples: List<TimestampedSample>,
        maximumCount: Int,
        day: LocalDate,
        maximum: Double = 1_000_000.0,
    ): Boolean = samples.size <= maximumCount && samples.all { sample ->
        sample.time.toLocalDate() == day && sample.time.nano == 0 && validRichSummaryAmount(sample.value, maximum) &&
            sample == TimestampedSample(sample.time, sample.value)
    }

    private fun legacyGroupedProjection(data: HealthData): HealthData =
        HealthData(data.date,
            sleep = SleepData(data.sleep.totalDuration, data.sleep.deepSleep, data.sleep.remSleep,
                data.sleep.lightSleep, data.sleep.awakeTime, data.sleep.inBedTime, data.sleep.stages,
                sessionStart = data.sleep.sessionStart, sessionEnd = data.sleep.sessionEnd),
            activity = ActivityData(steps = data.activity.steps, activeCalories = data.activity.activeCalories,
                exerciseMinutes = data.activity.exerciseMinutes, flightsClimbed = data.activity.flightsClimbed,
                walkingRunningDistance = data.activity.walkingRunningDistance,
                basalEnergyBurned = data.activity.basalEnergyBurned, cyclingDistance = data.activity.cyclingDistance),
            heart = HeartData(restingHeartRate = data.heart.restingHeartRate,
                averageHeartRate = data.heart.averageHeartRate, hrv = data.heart.hrv,
                heartRateMin = data.heart.heartRateMin, heartRateMax = data.heart.heartRateMax,
                samples = data.heart.samples, hrvSamples = data.heart.hrvSamples),
            vitals = VitalsData(respiratoryRateAvg = data.vitals.respiratoryRateAvg,
                respiratoryRateMin = data.vitals.respiratoryRateMin, respiratoryRateMax = data.vitals.respiratoryRateMax,
                bloodOxygenAvg = data.vitals.bloodOxygenAvg, bloodOxygenMin = data.vitals.bloodOxygenMin,
                bloodOxygenMax = data.vitals.bloodOxygenMax, bloodOxygenSamples = data.vitals.bloodOxygenSamples,
                bloodGlucoseSamples = data.vitals.bloodGlucoseSamples,
                respiratoryRateSamples = data.vitals.respiratoryRateSamples),
            body = BodyData(weight = data.body.weight, bodyFatPercentage = data.body.bodyFatPercentage,
                height = data.body.height, bmi = data.body.bmi),
            nutrition = NutritionData(dietaryEnergy = data.nutrition.dietaryEnergy, protein = data.nutrition.protein,
                carbohydrates = data.nutrition.carbohydrates, fat = data.nutrition.fat, fiber = data.nutrition.fiber,
                sugar = data.nutrition.sugar, water = data.nutrition.water, caffeine = data.nutrition.caffeine),
            mobility = MobilityData(walkingSpeed = data.mobility.walkingSpeed, vo2Max = data.mobility.vo2Max),
            mindfulness = MindfulnessData(data.mindfulness.mindfulnessMinutes, data.mindfulness.mindfulSessions),
            workouts = data.workouts)

    private fun admitsVerifiedRichFidelity(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
    ): Boolean {
        val capture = request.captureContext ?: return false
        if (!isQualifiedBuild() || capture.zoneId.id != "UTC" || capture.exportProfileID != null ||
            request.data.date != journalDay || !request.includeGranularData ||
            request.detail != ExportDetailSelection.UNIFORM_DETAILED ||
            request.formats != fourFormats || !request.includeMetadata ||
            request.metricSelection != MetricSelectionState() || !admitsFourFormatPaths(request, "health")) return false
        val expected = when (request.customization) {
            FormatCustomization() -> richFidelityDefaultArtifacts
            richFidelityAliases -> richFidelityAliasArtifacts
            else -> return false
        }
        // Validated plan items expose immutable content and checked digests. Require the native
        // writer's observed ordered result before sending any data to the debug candidate.
        if (incumbent.items.size != expected.size || incumbent.profile != request.profile ||
            incumbent.requestId != request.ids.requestId || incumbent.sessionId != request.ids.sessionId ||
            incumbent.items.indices.any { index ->
                val item = incumbent.items[index]
                val (length, digest) = expected[index]
                item.relativePath != request.relativePath(fourFormats[index]) ||
                    item.mediaType != artifactMediaTypes.getValue(fourFormats[index]) ||
                    item.writeMode != ExportArtifactWriteMode.overwrite ||
                    item.byteCount != length || item.sha256 != digest
            }) return false
        if (request.data != richFidelityCapture) return false
        // Typed equality rejects other captures; the canonical bytes also bind map entry order.
        return sha256Hex(Json.encodeToString(HealthData.serializer(), request.data).encodeToByteArray()) ==
            "a480a0987d2cfdc6d22ed2f28a8faf6492f90aafe1acd1ead3200ca6712d9c7b"
    }

    private val artifactMediaTypes = mapOf(
        ExportFormat.MARKDOWN to "text/markdown; charset=utf-8",
        ExportFormat.OBSIDIAN_BASES to "text/markdown; charset=utf-8",
        ExportFormat.JSON to "application/json",
        ExportFormat.CSV to "text/csv; charset=utf-8",
    )
    private val richFidelityDefaultArtifacts = listOf(
        490uL to "476772aad2bbd3c79981fa1342df1da6c16cbcda9ded4194b79a136a4fc61f0c",
        97uL to "45eda46a35065116355ea2ffeeee0d73bf3c8cbc28122e1248fc8ed1e7d01706",
        2853uL to "64c65827a546a7dd020edd5a8aeef3dd37186e2fb817040936b996e3a5fd03f8",
        378uL to "eb08e56bf7767f678143319861b3227eefaf7c1ed0e217edfc45450db8129172",
    )

    private val richFidelityAliasArtifacts = listOf(
        531uL to "a50b8bc67013afb05fd346ae6041ca9592f063d89f86ef276d954bc3c4d4c287",
        97uL to "45eda46a35065116355ea2ffeeee0d73bf3c8cbc28122e1248fc8ed1e7d01706",
        3368uL to "67436324fbc1c26a1820b558364103093b4e1048e7925a78a391f7824e47bda7",
        422uL to "e9d1a90e7888969eb8adcbea5f3ab9e00b82e649c947a3f1f556ed5c3612d6dd",
    )

    private fun admitsSteps(request: FrozenDailyAggregateExportRequest): Boolean {
        val steps = request.data.activity.steps ?: return false
        return request.metricSelection.isEnabled("steps") && steps >= 0 &&
            request.data == HealthData(request.data.date, activity = ActivityData(steps = steps))
    }

    private fun admitsMarkdownOnlySteps(request: FrozenDailyAggregateExportRequest): Boolean {
        val date = request.data.date.toString()
        return request.formats == markdownOnly && request.includeMetadata &&
            request.metricSelection == MetricSelectionState() && request.aggregateSubfolder == "health" &&
            request.baseName == date && request.relativePath(ExportFormat.MARKDOWN) == "health/$date.md" &&
            admitsSteps(request)
    }

    private fun admitsProviderBodySummary(request: FrozenDailyAggregateExportRequest): Boolean {
        if (request.formats != fourFormats || !request.includeMetadata ||
            request.metricSelection != MetricSelectionState() || request.captureContext?.exportProfileID != null) return false
        return admitsFrozenV4BodySummary(request.data)
    }

    private fun admitsBodySummaryFormatSubset(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
    ): Boolean {
        val formats = request.formats
        return formats.size < fourFormats.size && request.includeMetadata &&
            request.metricSelection == MetricSelectionState() && request.captureContext?.exportProfileID == null &&
            admitsFrozenV4BodySummary(request.data) && matchesFormatPaths(request, incumbent)
    }

    private fun matchesFormatPaths(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
        baseName: String = request.data.date.toString(),
        directory: String = "health",
    ): Boolean {
        val formats = request.formats
        if (formats.isEmpty() || formats != fourFormats.filter(formats::contains) ||
            request.aggregateSubfolder != directory) return false
        if (request.baseName != baseName || incumbent.items.size != formats.size ||
            incumbent.profile != request.profile || incumbent.requestId != request.ids.requestId ||
            incumbent.sessionId != request.ids.sessionId) return false
        return formats.indices.all { index ->
            val format = formats[index]
            // The existing writer uses the main Markdown path for Bases when no Markdown was selected.
            val suffix = if (format == ExportFormat.OBSIDIAN_BASES && ExportFormat.MARKDOWN !in formats) {
                ".md"
            } else {
                fourFormatSuffixes.getValue(format)
            }
            val path = "$directory/$baseName$suffix"
            val item = incumbent.items[index]
            request.relativePath(format) == path && item.relativePath == path &&
                item.mediaType == artifactMediaTypes.getValue(format) && item.writeMode == ExportArtifactWriteMode.overwrite
        }
    }

    private fun admitsProviderSleep(request: FrozenDailyAggregateExportRequest): Boolean {
        if (request.formats != fourFormats || !request.includeMetadata ||
            request.metricSelection != MetricSelectionState()) return false
        val data = request.data
        val sleep = data.sleep
        val session = sleep.sessions.singleOrNull() ?: return false
        val start = sleep.sessionStart ?: return false
        val end = sleep.sessionEnd ?: return false
        if (session.startTime != start || session.endTime != end || session.title != null || session.notes != null ||
            start.toLocalDate() != data.date || end.toLocalDate().toEpochDay() - data.date.toEpochDay() != 1L ||
            start.toLocalTime() < LocalTime.NOON || end.toLocalTime() >= LocalTime.NOON ||
            start.second != 0 || end.second != 0 || start.nano != 0 || end.nano != 0) return false

        val startUtc = start.toInstant(ZoneOffset.UTC)
        val endUtc = end.toInstant(ZoneOffset.UTC)
        if (session.exactStartTime != ExactSourceTimestamp.from(startUtc, ZoneOffset.UTC) ||
            session.exactEndTime != ExactSourceTimestamp.from(endUtc, ZoneOffset.UTC)) return false
        val elapsed = (endUtc.epochSecond - startUtc.epochSecond).seconds
        if (sleep.totalDuration != elapsed || sleep.inBedTime != elapsed) return false
        val stages = listOf(sleep.deepSleep, sleep.remSleep, sleep.lightSleep)
        if (stages.any { it <= Duration.ZERO || it > elapsed || it != it.inWholeMinutes.minutes } ||
            sleep.deepSleep + sleep.remSleep + sleep.lightSleep != elapsed) return false

        return data == HealthData(data.date, sleep = SleepData(
            totalDuration = elapsed, deepSleep = sleep.deepSleep, remSleep = sleep.remSleep,
            lightSleep = sleep.lightSleep, inBedTime = elapsed, sessions = listOf(session),
            sessionStart = start, sessionEnd = end,
        ))
    }

    private fun admitsProviderWorkout(request: FrozenDailyAggregateExportRequest): Boolean {
        if (request.formats != fourFormats || !request.includeMetadata ||
            request.metricSelection != MetricSelectionState() || request.captureContext?.exportProfileID != null) return false
        val data = request.data
        val workout = data.workouts.singleOrNull() ?: return false
        val start = data.date.atStartOfDay()
        val end = start.plusMinutes(30)
        val startExact = ExactSourceTimestamp.from(start.toInstant(ZoneOffset.UTC), ZoneOffset.UTC)
        val endExact = ExactSourceTimestamp.from(end.toInstant(ZoneOffset.UTC), ZoneOffset.UTC)
        val identity = workout.identity ?: return false
        val nativeId = identity.nativeId ?: return false
        val clientId = identity.clientRecordId ?: return false
        val origin = identity.origin ?: return false
        val modified = identity.lastModified ?: return false
        if (!healthConnectId.matches(nativeId) || !workoutClientId.matches(clientId) ||
            origin.length > 255 || !healthConnectOrigin.matches(origin) || identity.clientRecordVersion != 0L ||
            identity.isSynthetic || identity.syntheticId != null || modified.offset != null ||
            modified.epochSecond !in endExact.epochSecond..Instant.MAX.epochSecond ||
            modified.nano !in 0..999_999_999 || modified.nano % 1_000_000 != 0) return false

        val metadata = mapOf(
            "exercise_type_raw" to HEALTH_CONNECT_RUNNING_TYPE,
            "client_record_id" to clientId,
            "client_record_version" to "0",
            "health_connect_id" to nativeId,
            "data_origin_package" to origin,
            "last_modified_time" to modified.toIso8601(),
            "recording_method" to "manual_entry",
        )
        return data == HealthData(data.date, workouts = listOf(WorkoutData(
            workoutType = WorkoutType.RUNNING, startTime = start, endTime = end, duration = 30.minutes,
            id = nativeId, metadata = metadata, exactStartTime = startExact, exactEndTime = endExact,
            identity = identity,
        )))
    }

    private fun admitsArtifacts(request: FrozenDailyAggregateExportRequest): Boolean {
        val base = "health/${request.data.date}"
        return when (request.formats) {
            jsonOnly -> request.includeMetadata && request.relativePath(ExportFormat.JSON) == "$base.json"
            fourFormats -> admitsFourFormatPaths(request, "health")
            else -> false
        }
    }

    private val isoWeekPreset = ExportSettings(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)
    private val nestedStepPresets = listOf(
        FolderOrganization.BY_YEAR, FolderOrganization.BY_MONTH, FolderOrganization.BY_YEAR_MONTH,
    ).associateWith { ExportSettings(folderOrganization = it) }

    private fun admitsIsoWeekSteps(request: FrozenDailyAggregateExportRequest): Boolean {
        if (!request.usesCanonicalIsoWeekFolder || !request.includeMetadata || request.formats != fourFormats ||
            request.metricSelection != MetricSelectionState() || !admitsSteps(request)) return false
        val directory = isoWeekPreset.aggregateSubfolderPath(request.data.date) ?: return false
        return admitsFourFormatPaths(request, directory)
    }

    private fun admitsJournalFilename(
        request: FrozenDailyAggregateExportRequest, incumbent: ExportArtifactPlan,
    ): Boolean =
        request.usesVerifiedJournalFilename && request.captureContext?.exportProfileID == null &&
            request.formats == fourFormats && request.includeMetadata && request.metricSelection == MetricSelectionState() &&
            isPositivePlainStepDay(request.data) && matchesFormatPaths(request, incumbent, baseName = "journal-${request.data.date}")

    private fun admitsFourFormatPaths(
        request: FrozenDailyAggregateExportRequest,
        directory: String,
        baseName: String = request.data.date.toString(),
    ): Boolean =
        request.metricSelection.effectiveNativeDetailMetricIds.isEmpty() &&
            request.aggregateSubfolder == directory && request.baseName == baseName &&
            fourFormatSuffixes.all { (format, suffix) -> request.relativePath(format) == "$directory/$baseName$suffix" }

    private class ForegroundStepPreviewDay(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<ForegroundStepPreviewDay>
    }

    private class ForegroundStepRangeDay(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<ForegroundStepRangeDay>
    }

    private class ForegroundOwnerDay(val date: LocalDate, val freshSingleDay: Boolean) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<ForegroundOwnerDay>
    }
}

internal fun admitsFrozenV4BodySummary(data: HealthData): Boolean {
    val steps = data.activity.steps ?: return false
    val weight = data.body.weight ?: return false
    val height = data.body.height ?: return false
    val bmi = data.body.bmi ?: return false
    // Keep the displayed kg, cm, and BMI values exactly integral in the qualified summary.
    if (steps < 0 || weight !in 1.0..1_000.0 || weight != weight.toInt().toDouble() ||
        height !in 0.1..3.0 || bmi !in 1.0..1_000.0 || bmi != bmi.toInt().toDouble()) return false
    val decimetres = (height * 10).toInt()
    if (height.toRawBits() != (decimetres / 10.0).toRawBits() ||
        height * 100 != (decimetres * 10).toDouble() ||
        bmi.toRawBits() != (weight / (height * height)).toRawBits()) return false
    return data == HealthData(data.date, activity = ActivityData(steps = steps),
        body = BodyData(weight = weight, height = height, bmi = bmi))
}
