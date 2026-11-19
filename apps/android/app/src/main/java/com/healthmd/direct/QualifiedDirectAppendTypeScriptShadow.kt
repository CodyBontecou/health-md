package com.healthmd.direct

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.domain.exportengine.ComparingTypeScriptDailyShadowObserver
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.nativeTypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.ExportMode
import java.time.LocalDate
import java.util.UUID
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Observation of one actual fresh Direct APPEND before its native artifact stage. */
internal object QualifiedDirectAppendTypeScriptShadow {
    private val formats = setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)

    private fun isQualifiedBuild(): Boolean = BuildConfig.DEBUG && BuildConfig.BUILD_TYPE == "debug" &&
        BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4 == "shadow"

    suspend fun <T> withFreshPreparation(
        savedDeviceExactSelection: Boolean,
        dates: List<LocalDate>,
        originalSettings: ExportSettings,
        captureContext: AndroidCaptureContext,
        rendererPin: ExportEnginePin?,
        produce: suspend () -> T,
    ): T {
        val day = dates.singleOrNull()
        if (!isQualifiedBuild() || !savedDeviceExactSelection || day == null || rendererPin != null ||
            originalSettings.executionEnginePin != null || originalSettings.executionEngineAuthorityIsFrozen ||
            originalSettings.executionSleepCaptureContext != null || originalSettings.executionSleepCaptureAuthorityIsFrozen ||
            originalSettings.executionProviderCaptureAuthority != null || originalSettings.executionProviderCaptureAuthorityIsFrozen ||
            !admitsSettings(originalSettings) || !admitsCapture(captureContext)) return produce()
        return withContext(FreshOwnerDay(day)) { produce() }
    }

    suspend fun admitsCurrentOwner(data: HealthData, settings: ExportSettings): Boolean {
        val steps = data.activity.steps ?: return false
        return currentCoroutineContext()[FreshOwnerDay]?.day == data.date &&
            settings.executionEngineAuthorityIsFrozen && settings.executionEnginePin == null &&
            settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext?.let(::admitsCapture) == true &&
            steps >= 0 && data == HealthData(data.date, activity = ActivityData(steps = steps))
    }

    fun admitsNativePaths(day: LocalDate, artifacts: List<Pair<ArtifactFormat, String>>): Boolean =
        artifacts == listOf(
            ArtifactFormat.MARKDOWN to "health/$day.md",
            ArtifactFormat.OBSIDIAN_BASES to "health/$day-bases.md",
            ArtifactFormat.JSON to "health/$day.json",
            ArtifactFormat.CSV to "health/$day.csv",
        )

    fun productionConfiguration(context: Context): DirectLocalWriteShadowConfiguration? = configuration(
        enabled = isQualifiedBuild(),
        ids = DailyAggregateExportIdSource {
            DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString())
        },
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

    fun configuration(
        enabled: Boolean,
        ids: DailyAggregateExportIdSource,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DirectLocalWriteShadowConfiguration? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) },
            evidenceSink = evidence,
        )
        return DirectLocalWriteShadowConfiguration(ids, DirectLocalWriteShadowObserver { request, incumbent ->
            comparing.observe(request, portablePlan(request, incumbent))
        })
    }

    private fun portablePlan(
        request: FrozenDailyAggregateExportRequest,
        artifacts: List<DirectLocalWriteShadowArtifact>,
    ): ExportArtifactPlan = ExportArtifactPlan(
        schema = ExportArtifactPlan.SCHEMA,
        artifactPlanVersion = ExportArtifactPlan.VERSION,
        requestId = request.ids.requestId,
        sessionId = request.ids.sessionId,
        profile = request.profile,
        items = artifacts.map { native ->
            // The Direct manifest keeps its own historical media type for Bases files.
            val mediaType = when (native.format) {
                ArtifactFormat.MARKDOWN, ArtifactFormat.OBSIDIAN_BASES -> "text/markdown; charset=utf-8"
                ArtifactFormat.JSON -> "application/json"
                ArtifactFormat.CSV -> "text/csv; charset=utf-8"
                ArtifactFormat.NDJSON -> error("Unsupported Direct APPEND comparison format")
            }
            val mode = ExportArtifactWriteMode.append
            ExportArtifactPlanItem(
                artifactId = artifactIdHex(request.ids.requestId, request.ids.sessionId, request.profile,
                    native.relativePath, mediaType, mode, native.sha256),
                relativePath = native.relativePath,
                mediaType = mediaType,
                writeMode = mode,
                content = native.bytes,
                byteCount = native.byteCount,
                sha256 = native.sha256,
            )
        },
    )

    private fun admitsCapture(context: AndroidCaptureContext): Boolean =
        context.zoneId.id == "UTC" && context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            context.exportProfileID == null

    private fun admitsSettings(settings: ExportSettings): Boolean {
        val detail = settings.exportDetailSelection()
        return settings.writeMode == WriteMode.APPEND && settings.exportMode == ExportMode.COMPATIBILITY &&
            settings.selectedExportFormats == formats && settings.includeMetadata && settings.groupByCategory &&
            settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT && settings.folderStructure.isEmpty() &&
            settings.subfolder == "health" && settings.formatCustomization == FormatCustomization() &&
            settings.metricSelection == MetricSelectionState() &&
            !settings.dailyNoteInjection.enabled && !settings.individualTracking.globalEnabled &&
            !settings.includeGranularData && !detail.any && !detail.sleepSessionList && !detail.analyticalExpansion
    }

    private class FreshOwnerDay(val day: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<FreshOwnerDay>
    }
}
