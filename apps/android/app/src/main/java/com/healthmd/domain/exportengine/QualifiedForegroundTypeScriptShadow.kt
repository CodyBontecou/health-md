package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import java.time.LocalDate
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Build-qualified foreground comparisons with no destination authority. */
internal object QualifiedForegroundTypeScriptShadow {
    private val jsonOnly = listOf(ExportFormat.JSON)
    private val fourFormatSuffixes = linkedMapOf(
        ExportFormat.MARKDOWN to ".md",
        ExportFormat.OBSIDIAN_BASES to "-bases.md",
        ExportFormat.JSON to ".json",
        ExportFormat.CSV to ".csv",
    )
    private val fourFormats = fourFormatSuffixes.keys.toList()

    fun isQualifiedBuild(
        debug: Boolean = BuildConfig.DEBUG,
        buildType: String = BuildConfig.BUILD_TYPE,
        configuredFrozenV4: String = BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4,
    ): Boolean = debug && buildType == "debug" && configuredFrozenV4 == "shadow"

    suspend fun <T> withOwnerDay(date: LocalDate, block: suspend () -> T): T =
        withContext(ForegroundOwnerDay(date)) { block() }

    fun productionObserver(
        context: Context,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? = observer(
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
            val owner = currentCoroutineContext()[ForegroundOwnerDay]?.date
            if (owner == request.data.date && admits(request)) {
                comparing.observe(request.forFreshForegroundShadow(), incumbent)
            }
        }
    }

    private fun admits(request: FrozenDailyAggregateExportRequest): Boolean {
        val capture = request.captureContext ?: return false
        val steps = request.data.activity.steps ?: return false
        return request.mode == ExportEngineMode.shadow &&
            request.profile == AndroidExportProfile.android_frozen_v4 && request.suppliedPin == null &&
            capture.zoneId.id == "UTC" && capture.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            (capture.exportProfileID == null || capture.exportProfileID == request.profile.publicProfileId) &&
            !request.includeGranularData && !request.detail.any && !request.detail.sleepSessionList &&
            !request.detail.analyticalExpansion && request.groupByCategory &&
            request.customization == FormatCustomization() && request.metricSelection.isEnabled("steps") &&
            admitsArtifacts(request) &&
            steps >= 0 && request.data == HealthData(request.data.date, activity = ActivityData(steps = steps))
    }

    private fun admitsArtifacts(request: FrozenDailyAggregateExportRequest): Boolean {
        val base = "health/${request.data.date}"
        return when (request.formats) {
            jsonOnly -> request.includeMetadata && request.relativePath(ExportFormat.JSON) == "$base.json"
            fourFormats -> request.metricSelection.effectiveNativeDetailMetricIds.isEmpty() &&
                request.aggregateSubfolder == "health" && request.baseName == request.data.date.toString() &&
                fourFormatSuffixes.all { (format, suffix) -> request.relativePath(format) == base + suffix }
            else -> false
        }
    }

    private class ForegroundOwnerDay(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<ForegroundOwnerDay>
    }
}
