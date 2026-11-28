package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal object QualifiedWakeDateV6PreviewShadow {
    private val profile = AndroidExportProfile.android_sleep_v6
    private const val MAX_PREVIEW_RANGE_DAYS = 5
    private val rangeSleepSessions = ExportDetailSelection(sleepSessions = true, sleepSessionList = true)
    private val rangeSleepDetail = rangeSleepSessions.copy(sleepStages = true)
    private val savedSettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        includeMetadata = false,
        metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")),
    )
    private val summaryMetrics = savedSettings.metricSelection.enabledMetrics +
        setOf("sleep_deep", "sleep_rem", "sleep_awake", "sleep_in_bed", "sleep_bedtime", "sleep_wake")
    private val aggregateMetrics = summaryMetrics + setOf(
        "active_calories", "total_calories", "basal_calories", "exercise_minutes", "flights_climbed",
        "distance", "cycling_distance", "elevation_gained", "wheelchair_pushes", "swimming_distance", "swimming_strokes",
        "weight", "height", "bmi", "body_fat", "lean_mass", "body_water_mass", "bone_mass",
        "resting_hr", "avg_hr", "walking_hr", "min_hr", "max_hr", "hrv", "respiratory_rate",
        "blood_oxygen", "body_temp", "bp_systolic", "bp_diastolic", "blood_glucose", "basal_body_temp", "skin_temperature",
    )


    private class Owner(
        val data: HealthData?,
        val clock: AndroidCaptureContext?,
        val range: PreviewRange? = null,
        val selection: MetricSelectionState? = null,
        val formats: List<ExportFormat> = emptyList(),
        val includeMetadata: Boolean = false,
        val detail: ExportDetailSelection = ExportDetailSelection.SUMMARY,
        val customization: FormatCustomization? = null,
        val groupByCategory: Boolean = true,
        val paths: Map<ExportFormat, String> = emptyMap(),
        val aggregate: Boolean = false,
        val write: FolderWrite? = null,
        val freshPreviewCandidate: Boolean = false,
        val syntheticCapture: Boolean = false,
    ) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        val candidateClaimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    private class FolderWriteConsent(val folderUri: String?) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<FolderWriteConsent>
    }

    private class FolderWrite(val folderUri: String) {
        var pending: PublishedComparison? = null
    }

    private class PublishedComparison(val plan: ExportArtifactPlan, val compare: suspend () -> Unit)

    /** The instrumentation caller owns this synthetic tree. Ordinary exports have no write consent. */
    suspend fun <T> withSyntheticFolderWriteComparison(folderUri: String, block: suspend () -> T): T {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return block()
        val admitted = folderUri.takeIf { it.isNotBlank() && currentCoroutineContext()[FolderWriteConsent] == null }
        return withContext(FolderWriteConsent(admitted)) { block() }
    }

    suspend fun <T> withFreshFolderWriteOwner(
        saved: ExportSettings,
        captured: ExportSettings,
        data: HealthData,
        block: suspend () -> T,
    ): T {
        val context = currentCoroutineContext()
        val consent = context[FolderWriteConsent] ?: return block()
        val folderUri = consent.folderUri ?: return block()
        if (context[Owner] != null) return withContext(Owner(null, null)) { block() }
        if (!context.allowsInteractiveRouteConsent() ||
            !AndroidDailyAggregateExportPlanner.supportsNonLegacy(saved) ||
            saved.executionEnginePin != null || saved.executionEngineAuthorityIsFrozen ||
            saved.executionProviderCaptureAuthority != null || saved.executionProviderCaptureAuthorityIsFrozen ||
            saved.selectedExportFormats.size != 4 || !admitsCapture(saved, captured, aggregate = true) ||
            !admitsAggregateFacts(data) || !consent.claimed.compareAndSet(false, true)
        ) return block()
        val formats = orderedWakeDateSummaryFormats(saved.selectedExportFormats)
        val owner = Owner(data, captured.executionSleepCaptureContext, selection = saved.metricSelection, formats = formats,
            includeMetadata = saved.includeMetadata, detail = saved.exportDetailSelection(),
            customization = saved.formatCustomization, groupByCategory = saved.groupByCategory,
            paths = formats.associateWith { saved.aggregateRelativePath(data.date, it) },
            aggregate = true, write = FolderWrite(folderUri))
        return withContext(owner) { block() }
    }

    suspend fun <T> withResolvedFolderWrite(folderUri: String, data: HealthData, block: suspend (Boolean) -> T): T {
        val owner = currentCoroutineContext()[Owner] ?: return block(false)
        return if (owner.write?.folderUri == folderUri && owner.data === data) block(true)
            else withContext(Owner(null, null)) { block(false) }
    }

    suspend fun comparePublishedFolderWrite(plan: ExportArtifactPlan) {
        val context = currentCoroutineContext()
        val write = context[Owner]?.write ?: return
        val comparison = write.pending ?: return
        write.pending = null
        if (comparison.plan !== plan || !context.isActive) return
        try {
            withTimeoutOrNull(5_000) {
                withContext(Owner(null, null)) { comparison.compare() }
            }
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
        }
    }

    private class NativeComposition(
        val semanticResult: ByteArray,
        val renderInput: ExportRenderInput?,
    ) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<NativeComposition>
    }

    internal suspend fun <T> withNativeComposition(
        semanticResult: ByteArray?,
        renderInput: ExportRenderInput? = null,
        block: suspend () -> T,
    ): T = if (semanticResult == null) block()
        else withContext(NativeComposition(semanticResult, renderInput)) { block() }

    internal suspend fun ownsExactFacts(request: FrozenDailyAggregateExportRequest): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        return !owner.aggregate && matches(owner, request) && hasExactWakeDateFacts(request.data)
    }

    internal suspend fun ownsAggregateFacts(request: FrozenDailyAggregateExportRequest): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        return owner.aggregate && matches(owner, request) && !request.includeGranularData
    }

    internal suspend fun boundAggregateInput(): ExportRenderInput? =
        currentCoroutineContext()[NativeComposition]?.renderInput

    internal class PreviewRange(
        private val dates: List<LocalDate>,
        private val formats: List<ExportFormat>,
        val admitsAggregateCandidate: Boolean = false,
        val admitsSummaryCandidate: Boolean = false,
        val requestedDateCount: Int = dates.size,
    ) {
        private val comparisons = mutableListOf<suspend () -> Unit>()
        private var completed = false
        val dayCount: Int get() = dates.size
        val isScanWindow: Boolean get() = requestedDateCount > MAX_PREVIEW_RANGE_DAYS

        // Existing native shadow receipts cover two-day observations.
        internal fun expects(date: LocalDate): Boolean =
            !completed && dayCount == 2 && dates.getOrNull(comparisons.size) == date

        internal fun admitsCandidate(index: Int, day: ExportPreviewDay): Boolean =
            dates.getOrNull(index) == day.date && day.hasOutput && day.failureReason == null &&
                day.requestedDates == listOf(day.date) && day.sideEffects.isEmpty() &&
                day.files.map { it.format } == formats && day.files.all { it.previewOmittedByteCount == 0 }

        internal fun ownsCandidateDate(index: Int, date: LocalDate): Boolean =
            !completed && (admitsAggregateCandidate || admitsSummaryCandidate) && dates.getOrNull(index) == date

        internal fun hold(date: LocalDate, compare: suspend () -> Unit) {
            if (expects(date)) comparisons.add(compare)
        }

        suspend fun compareCompleted(preview: ExportPreview) {
            if (completed) return
            completed = true
            val ready = comparisons.toList()
            comparisons.clear()
            if (ready.size != dates.size || preview.isTruncated || preview.isRangeArtifact ||
                preview.requestedDateCount != dates.size || preview.previewedDateCount != dates.size ||
                preview.days.map { it.date } != dates || preview.days.any { day ->
                    day.failureReason != null || day.requestedDates != listOf(day.date) || day.sideEffects.isNotEmpty() ||
                        day.files.map { it.format } != formats || day.files.any { it.previewOmittedByteCount != 0 }
                }
            ) return
            // Preserve the nested-owner refusal while running each deferred comparison.
            withContext(Owner(null, null)) {
                for (compare in ready) {
                    currentCoroutineContext().ensureActive()
                    compare()
                }
            }
        }
    }

    fun freshRange(
        requestedDateCount: Int,
        normalizedDates: List<LocalDate>,
        maxPreviewDays: Int,
        saved: ExportSettings,
        captured: ExportSettings,
        maxFetchAttempts: Int = normalizedDates.size,
    ): PreviewRange? {
        val scanWindow = requestedDateCount > MAX_PREVIEW_RANGE_DAYS && maxPreviewDays in 2..MAX_PREVIEW_RANGE_DAYS
        val captureDates = normalizedDates.take(maxFetchAttempts)
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE ||
            (!scanWindow && requestedDateCount !in 1..minOf(maxPreviewDays, MAX_PREVIEW_RANGE_DAYS)) ||
            requestedDateCount != normalizedDates.size || captureDates.isEmpty() || (scanWindow && captureDates.size < 2) ||
            (!scanWindow && captureDates.size != requestedDateCount) || captureDates.any { it.year !in 1..9998 } ||
            !captureDates.zipWithNext().all { (newer, older) -> newer.toEpochDay() - older.toEpochDay() == 1L }
        ) return null
        val summary = admitsCapture(saved, captured)
        val aggregate = admitsCapture(saved, captured, aggregate = true)
        if (!summary && !aggregate) return null
        val detail = saved.exportDetailSelection()
        val admitsDetail = !detail.any || detail == rangeSleepSessions || detail == rangeSleepDetail
        if (requestedDateCount > 2 && !admitsDetail) return null
        return PreviewRange(captureDates, orderedWakeDateSummaryFormats(saved.selectedExportFormats),
            admitsAggregateCandidate = aggregate && admitsDetail,
            admitsSummaryCandidate = summary && admitsDetail,
            requestedDateCount = requestedDateCount)
    }

    suspend fun <T> withFreshOwner(
        datesCount: Int,
        saved: ExportSettings,
        captured: ExportSettings,
        data: HealthData,
        range: PreviewRange? = null,
        freshSingleton: Boolean = false,
        rangeCandidateIndex: Int? = null,
        syntheticCapture: Boolean = false,
        allowPreviewSelection: Boolean = true,
        block: suspend () -> T,
    ): T {
        if (currentCoroutineContext()[Owner] != null) return withContext(Owner(null, null)) { block() }
        val singleton = datesCount == 1 && range == null
        val rangeCandidate = range != null && datesCount == range.requestedDateCount && rangeCandidateIndex != null &&
            range.ownsCandidateDate(rangeCandidateIndex, data.date)
        val pairComparison = datesCount == 2 && rangeCandidateIndex == null && range?.expects(data.date) == true
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE || (!singleton && !rangeCandidate && !pairComparison)) return block()
        val summary = admitsCapture(saved, captured) && NativeTypeScriptV6PreviewPlanner.admitsFacts(data)
        val aggregate = !summary && (rangeCandidate || pairComparison || freshSingleton) &&
            admitsCapture(saved, captured, aggregate = true) && admitsAggregateFacts(data)
        if (!summary && !aggregate) return block()
        val formats = orderedWakeDateSummaryFormats(saved.selectedExportFormats)
        val detail = saved.exportDetailSelection()
        val freshAggregateCandidate = aggregate && when {
            rangeCandidate -> !detail.any || NativeTypeScriptV6PreviewPlanner.admitsFrozenPreview(data, saved.metricSelection, detail)
            else -> singleton && freshSingleton && !detail.any
        }
        val freshSummaryCandidate = summary && ((singleton && freshSingleton) || rangeCandidate) &&
            NativeTypeScriptV6PreviewPlanner.admitsFrozenPreview(data, saved.metricSelection, detail)
        val owner = Owner(data, captured.executionSleepCaptureContext, range, saved.metricSelection, formats,
            saved.includeMetadata, detail, saved.formatCustomization, saved.groupByCategory,
            formats.associateWith { saved.aggregateRelativePath(data.date, it) }, aggregate,
            freshPreviewCandidate = allowPreviewSelection && (freshAggregateCandidate || freshSummaryCandidate),
            syntheticCapture = syntheticCapture)
        return withContext(owner) { block() }
    }

    /** Read-only candidate admission is separate from the native shadow observer claim. */
    internal suspend fun claimPreviewCandidate(
        data: HealthData,
        settings: ExportSettings,
        ids: DailyAggregateExportIdSource,
        aggregate: Boolean = false,
        requireSyntheticCapture: Boolean = false,
    ): FrozenDailyAggregateExportRequest? {
        val owner = currentCoroutineContext()[Owner] ?: return null
        if (!owner.freshPreviewCandidate || owner.data !== data || owner.aggregate != aggregate ||
            (requireSyntheticCapture && !owner.syntheticCapture)) return null
        val saved = settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        if (!admitsCapture(saved, settings, aggregate) ||
            !(if (aggregate) admitsAggregateFacts(data) else NativeTypeScriptV6PreviewPlanner.admitsFacts(data))) return null
        val request = FrozenDailyAggregateExportRequest.capture(data, settings, profile, ExportEngineMode.rust, ids.next())
        return request.takeIf { matches(owner, it) && owner.candidateClaimed.compareAndSet(false, true) }
    }

    fun observer(
        candidate: DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val comparing = ComparingTypeScriptDailyShadowObserver({ request ->
            val plan = candidate.plan(request)
            val composition = currentCoroutineContext()[NativeComposition]
            if (composition == null) plan else {
                validatePlanShape(plan, request)
                AndroidWakeDateSourceProjection.compose(request, plan, composition.semanticResult).also {
                    validatePlanShape(it, request)
                }
            }
        }, evidence)
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[Owner] ?: return@DailyAggregateTypeScriptShadowObserver
            val composition = currentCoroutineContext()[NativeComposition]
            val compositionMatches = if (owner.aggregate) composition?.renderInput != null && !request.includeGranularData
                else composition?.renderInput == null && (composition != null) == hasExactWakeDateFacts(request.data)
            if (matches(owner, request) && compositionMatches &&
                owner.claimed.compareAndSet(false, true)) {
                val compare: suspend () -> Unit = {
                    withNativeComposition(composition?.semanticResult, composition?.renderInput) {
                        comparing.observeAdmitted(request, incumbent)
                    }
                }
                when {
                    owner.write != null -> owner.write.pending = PublishedComparison(incumbent, compare)
                    owner.range != null -> owner.range.hold(request.data.date, compare)
                    else -> comparing.observeAdmitted(request, incumbent)
                }
            }
        }
    }

    private fun matches(owner: Owner, request: FrozenDailyAggregateExportRequest): Boolean =
        owner.data == request.data && owner.clock == request.captureContext &&
            request.profile == profile && request.mode == ExportEngineMode.rust && request.suppliedPin == null &&
            request.formats == owner.formats && request.includeMetadata == owner.includeMetadata &&
            request.metricSelection == owner.selection && request.customization == owner.customization &&
            request.detail == owner.detail && request.groupByCategory == owner.groupByCategory &&
            request.formats.all { request.relativePath(it) == owner.paths[it] }

    private fun admitsCapture(saved: ExportSettings, captured: ExportSettings, aggregate: Boolean = false): Boolean {
        val clock = captured.executionSleepCaptureContext ?: return false
        val selection = saved.metricSelection
        val sleepDetailOverride = mapOf(ExportDetailGroup.SLEEP.wireId to
            saved.exportDetailSelection().choice(ExportDetailGroup.SLEEP).wireId)
        val customization = saved.formatCustomization
        val comparisonCustomization = if (aggregate) customization.copy(
            unitPreference = savedSettings.formatCustomization.unitPreference,
            includeAndroidNativeFields = savedSettings.formatCustomization.includeAndroidNativeFields,
        ) else customization
        val timeFormat = customization.timeFormat
        val markdown = saved.formatCustomization.markdownTemplate
        return captured.executionSleepCaptureAuthorityIsFrozen &&
            isRegisteredWakeDateZone(clock.zoneId) && clock.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
            clock.exportProfileID == profile.publicProfileId &&
            saved.selectedExportFormats.isNotEmpty() &&
            (saved.detailOverrides.isEmpty() || saved.detailOverrides == sleepDetailOverride) &&
            (timeFormat == TimeFormatPreference.HOUR_24 || timeFormat == TimeFormatPreference.HOUR_12) &&
            (markdown.style == MarkdownTemplateStyle.STANDARD || markdown.style == MarkdownTemplateStyle.CUSTOM) &&
            markdown.sectionHeaderLevel in 1..6 &&
            comparisonCustomization.copy(timeFormat = savedSettings.formatCustomization.timeFormat,
                markdownTemplate = MarkdownTemplateConfig(), frontmatterConfig = FrontmatterConfiguration()) ==
                savedSettings.formatCustomization &&
            saved.copy(exportFormat = savedSettings.exportFormat, exportFormats = savedSettings.exportFormats,
                includeMetadata = savedSettings.includeMetadata, metricSelection = savedSettings.metricSelection,
                detailOverrides = emptyMap(), formatCustomization = savedSettings.formatCustomization,
                groupByCategory = savedSettings.groupByCategory, subfolder = savedSettings.subfolder,
                folderOrganization = savedSettings.folderOrganization, folderStructure = savedSettings.folderStructure,
                filenameFormat = savedSettings.filenameFormat) == savedSettings &&
            (if (aggregate) {
                !saved.includeGranularData &&
                    aggregateMetrics.containsAll(selection.enabledMetrics) &&
                    selection.enabledMetrics.any { it !in summaryMetrics }
            } else selection.enabledMetrics.isNotEmpty() && summaryMetrics.containsAll(selection.enabledMetrics)) &&
            selection.nativeDetailMetricIds.isEmpty() &&
            captured.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) == saved
    }

    private fun admitsAggregateFacts(data: HealthData): Boolean {
        val activity = data.activity
        val heart = data.heart
        val vitals = data.vitals
        val sleep = data.sleep
        val hasSleepSources = sleep.sessions.isNotEmpty() || sleep.stages.isNotEmpty() ||
            sleep.sessionStart != null || sleep.sessionEnd != null
        // Keep source intervals in native composition and apply the existing exact Sleep admission.
        return data.hasAnyData && data == HealthData(
            data.date, sleep = sleep, activity = activity, body = data.body, heart = heart, vitals = vitals,
        ) && (!hasSleepSources || NativeTypeScriptV6PreviewPlanner.admitsFacts(HealthData(data.date, sleep = sleep))) &&
            !data.body.hasDetailExpansion && !activity.hasDetailExpansion && activity.stepSamples.isEmpty() &&
            activity.activityIntensityEntries.isEmpty() && activity.copy(
                steps = null, activeCalories = null, totalCalories = null, basalEnergyBurned = null,
                exerciseMinutes = null, flightsClimbed = null, walkingRunningDistance = null,
                cyclingDistance = null, elevationGained = null, wheelchairPushes = null,
                swimmingDistance = null, swimmingStrokes = null,
            ) == ActivityData() && heart.samples.isEmpty() && heart.hrvSamples.isEmpty() &&
            vitals.bloodOxygenSamples.isEmpty() && vitals.bloodPressureSamples.isEmpty() &&
            vitals.bloodGlucoseSamples.isEmpty() && vitals.respiratoryRateSamples.isEmpty() &&
            vitals.bodyTemperatureSamples.isEmpty() && vitals.basalBodyTemperatureSamples.isEmpty() &&
            vitals.skinTemperatureDeltas.isEmpty()
    }

    fun productionObserver(
        context: Context,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val planner = NativeTypeScriptV6PreviewPlanner(nativeTypeScriptDailyShadowHostFactory(context))
        val summary = summaryCandidate(planner, HealthMdCoreService())
        return observer({ request ->
            val renderInput = boundAggregateInput()
            if (renderInput != null) planner.planAggregate(renderInput, request)
            else summary.plan(request).also { validatePlanShape(it, request) }
        }, evidence)
    }

    internal fun frozenSummaryCandidate(
        planner: NativeTypeScriptV6PreviewPlanner,
    ): DailyAggregateTypeScriptCandidatePlanner = DailyAggregateTypeScriptCandidatePlanner { request ->
        planner.planFrozenPreview(request, wakeDateV6ConfiguredLayout(request))
    }

    internal fun frozenAggregateCandidate(context: Context): DailyAggregateTypeScriptCandidatePlanner =
        frozenAggregateCandidate(NativeTypeScriptV6PreviewPlanner(nativeTypeScriptDailyShadowHostFactory(context))) {
            WakeDateV6PreviewRegistry.read(context)
        }

    internal fun frozenAggregateCandidate(
        planner: NativeTypeScriptV6PreviewPlanner,
        registryProvider: suspend () -> CoreMetricRegistrySnapshot,
    ): DailyAggregateTypeScriptCandidatePlanner = DailyAggregateTypeScriptCandidatePlanner { request ->
        val owner = currentCoroutineContext()[Owner]
        check(owner != null && owner.freshPreviewCandidate && owner.candidateClaimed.get() && ownsAggregateFacts(request))
        val zone = checkNotNull(request.captureContext).zoneId.id
        val registry = registryProvider()
        val (configuration, batches) = withContext(Dispatchers.Default) { dailyAggregateSemanticFrames(request, registry, zone) }
        planner.planCapturedAggregate(request, CapturedSemanticInput(configuration, batches.single())) { semantic ->
            dailyAggregateRenderFrames(request, registry, zone, semantic, renderProfileRevision = 2u)
        }
    }

    private fun summaryCandidate(
        planner: NativeTypeScriptV6PreviewPlanner,
        core: HealthMdCoreService,
    ): DailyAggregateTypeScriptCandidatePlanner = DailyAggregateTypeScriptCandidatePlanner { request ->
        planner.plan(
            request.data,
            checkNotNull(request.captureContext),
            request.ids,
            core.checkReadiness(),
            core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry),
            request.formats,
            request.includeMetadata,
            request.customization.timeFormat,
            wakeDateV6ConfiguredLayout(request),
        )
    }
}
