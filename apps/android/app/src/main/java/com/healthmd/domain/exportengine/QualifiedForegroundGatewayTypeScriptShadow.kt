package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import java.time.LocalDate
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Fresh manual gateway render comparison. Endpoint, framing and transfer remain native-owned. */
internal object QualifiedForegroundGatewayTypeScriptShadow {
    private val day = LocalDate.of(2026, 3, 16)
    private val capture = HealthData(day, activity = ActivityData(steps = 2_345))
    private val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
    private val media = listOf("text/markdown; charset=utf-8", "application/json")
    private val paths = listOf("health/$day.md", "health/$day.json")
    private val defaults = ExportSettings(exportTarget = ExportTarget.AGENT_DATA_GATEWAY,
        exportFormat = ExportFormat.MARKDOWN, exportFormats = formats.toSet())

    fun admittedForegroundDay(dates: List<LocalDate>, settings: ExportSettings): LocalDate? {
        if (!QualifiedForegroundTypeScriptShadow.isQualifiedBuild() || dates.singleOrNull() != day ||
            settings.selectedExportFormats.toList() != formats ||
            settings.copy(agentDataGatewayUrl = "") != defaults) return null
        return day
    }

    suspend fun <T> withOwnerDay(date: LocalDate, plan: suspend () -> T): T =
        withContext(GatewayOwnerDay(date)) { plan() }

    fun productionObserver(context: Context): DailyAggregateTypeScriptShadowObserver? = observer(
        enabled = QualifiedForegroundTypeScriptShadow.isQualifiedBuild(),
        candidate = {
            val core = HealthMdCoreService()
            NativeTypeScriptDailyShadowPlanner(
                registryProvider = { request ->
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
            )
        },
    )

    fun observer(
        enabled: Boolean,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) },
            evidenceSink = evidence,
        )
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            if (currentCoroutineContext()[GatewayOwnerDay]?.date == day && admits(request, incumbent)) {
                comparing.observe(request.forFreshForegroundShadow(), incumbent)
            }
        }
    }

    private fun admits(request: FrozenDailyAggregateExportRequest, incumbent: ExportArtifactPlan): Boolean {
        val clock = request.captureContext ?: return false
        if (request.mode != ExportEngineMode.shadow || request.profile != AndroidExportProfile.android_frozen_v4 ||
            request.suppliedPin != null || request.data != capture || clock.zoneId.id != "UTC" ||
            clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || clock.exportProfileID != null ||
            request.formats != formats || request.aggregateSubfolder != "health" || request.baseName != day.toString() ||
            !request.includeMetadata || !request.groupByCategory || request.includeGranularData ||
            request.detail != ExportDetailSelection() || request.customization != FormatCustomization() ||
            request.metricSelection != MetricSelectionState() ||
            incumbent.profile != request.profile || incumbent.requestId != request.ids.requestId ||
            incumbent.sessionId != request.ids.sessionId || incumbent.items.size != formats.size) return false
        return formats.indices.all { index ->
            val item = incumbent.items[index]
            request.relativePath(formats[index]) == paths[index] && item.relativePath == paths[index] &&
                item.mediaType == media[index] && item.writeMode == ExportArtifactWriteMode.overwrite
        }
    }

    private class GatewayOwnerDay(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<GatewayOwnerDay>
    }
}
