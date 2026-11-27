package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

internal object QualifiedWakeDateV6PreviewShadow {
    private val profile = AndroidExportProfile.android_sleep_v6
    private val savedSettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        includeMetadata = false,
        metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")),
    )
    private val summaryMetrics = savedSettings.metricSelection.enabledMetrics +
        setOf("sleep_deep", "sleep_rem", "sleep_awake", "sleep_in_bed")

    private class Owner(
        val data: HealthData?,
        val clock: AndroidCaptureContext?,
        val pair: PreviewPair? = null,
        val selection: MetricSelectionState? = null,
        val formats: List<ExportFormat> = emptyList(),
        val includeMetadata: Boolean = false,
    ) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    internal class PreviewPair(private val dates: List<LocalDate>, private val formats: List<ExportFormat>) {
        private val comparisons = mutableListOf<suspend () -> Unit>()

        internal fun hold(date: LocalDate, compare: suspend () -> Unit) {
            if (dates.getOrNull(comparisons.size) == date) comparisons.add(compare)
        }

        suspend fun compareCompleted(preview: ExportPreview) {
            if (comparisons.size != dates.size || preview.isTruncated ||
                preview.days.map { it.date } != dates || preview.days.any { day ->
                    day.failureReason != null || day.sideEffects.isNotEmpty() ||
                        day.files.map { it.format } != formats || day.files.any { it.previewOmittedByteCount != 0 }
                }
            ) return
            // Preserve the existing nested-owner refusal while running the deferred host calls.
            withContext(Owner(null, null)) { comparisons.forEach { it() } }
        }
    }

    fun freshPair(
        requestedDateCount: Int,
        normalizedDates: List<LocalDate>,
        maxPreviewDays: Int,
        saved: ExportSettings,
        captured: ExportSettings,
    ): PreviewPair? = if (BuildConfig.EXPORT_ENGINE_DEBUGGABLE && requestedDateCount == 2 &&
        normalizedDates.size == 2 && maxPreviewDays >= 2 &&
        normalizedDates[0].toEpochDay() - normalizedDates[1].toEpochDay() == 1L &&
        normalizedDates.all { it.year in 1..9998 } &&
        admitsCapture(saved, captured)
    ) PreviewPair(normalizedDates, orderedWakeDateSummaryFormats(saved.selectedExportFormats)) else null

    suspend fun <T> withFreshOwner(
        datesCount: Int,
        saved: ExportSettings,
        captured: ExportSettings,
        data: HealthData,
        pair: PreviewPair? = null,
        block: suspend () -> T,
    ): T {
        if (currentCoroutineContext()[Owner] != null) return withContext(Owner(null, null)) { block() }
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE || (datesCount != 1 && pair == null) ||
            !admitsCapture(saved, captured) || !NativeTypeScriptV6PreviewPlanner.admitsFacts(data)
        ) return block()
        val formats = orderedWakeDateSummaryFormats(saved.selectedExportFormats)
        val owner = Owner(data, captured.executionSleepCaptureContext, pair, saved.metricSelection, formats, saved.includeMetadata)
        return withContext(owner) { block() }
    }

    fun observer(
        candidate: DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(candidate, evidence)
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[Owner] ?: return@DailyAggregateTypeScriptShadowObserver
            if (owner.data == request.data && owner.clock == request.captureContext &&
                request.profile == profile && request.mode == ExportEngineMode.rust && request.suppliedPin == null &&
                request.formats == owner.formats && request.includeMetadata == owner.includeMetadata &&
                request.metricSelection == owner.selection && request.customization == savedSettings.formatCustomization &&
                request.detail == savedSettings.exportDetailSelection() && request.groupByCategory &&
                request.formats.all { request.relativePath(it) == wakeDateSummaryPreviewPath(request.data.date, request.formats, it) } &&
                owner.claimed.compareAndSet(false, true)
            ) {
                val pair = owner.pair
                if (pair == null) comparing.observeAdmitted(request, incumbent)
                else pair.hold(request.data.date) { comparing.observeAdmitted(request, incumbent) }
            }
        }
    }

    private fun admitsCapture(saved: ExportSettings, captured: ExportSettings): Boolean {
        val clock = captured.executionSleepCaptureContext ?: return false
        val selection = saved.metricSelection
        return captured.executionSleepCaptureAuthorityIsFrozen &&
            clock.zoneId.id == "America/Los_Angeles" && clock.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
            clock.exportProfileID == profile.publicProfileId &&
            saved.selectedExportFormats.isNotEmpty() &&
            saved.copy(exportFormat = savedSettings.exportFormat, exportFormats = savedSettings.exportFormats,
                includeMetadata = savedSettings.includeMetadata, metricSelection = savedSettings.metricSelection) == savedSettings &&
            selection.enabledMetrics.isNotEmpty() && summaryMetrics.containsAll(selection.enabledMetrics) &&
            selection.nativeDetailMetricIds.isEmpty() &&
            captured.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) == saved
    }

    fun productionObserver(context: Context): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val planner = NativeTypeScriptV6PreviewPlanner(nativeTypeScriptDailyShadowHostFactory(context))
        val core = HealthMdCoreService()
        return observer({ request ->
            planner.plan(
                request.data,
                checkNotNull(request.captureContext),
                request.ids,
                core.checkReadiness(),
                core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry),
                request.formats,
                request.includeMetadata,
            ).also { validatePlanShape(it, request) }
        }, TypeScriptDailyShadowEvidenceSink { })
    }
}
