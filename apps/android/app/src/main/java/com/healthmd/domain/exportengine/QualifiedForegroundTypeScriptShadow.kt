package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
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
        if (request.mode != ExportEngineMode.shadow || request.profile != AndroidExportProfile.android_frozen_v4 ||
            request.suppliedPin != null || capture.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            (capture.exportProfileID != null && capture.exportProfileID != request.profile.publicProfileId) ||
            request.includeGranularData || request.detail.any || request.detail.sleepSessionList ||
            request.detail.analyticalExpansion || !request.groupByCategory ||
            request.customization != FormatCustomization()) return false
        return when (capture.zoneId.id) {
            "UTC" -> (admitsArtifacts(request) && (admitsSteps(request) || admitsProviderSleep(request))) ||
                admitsIsoWeekSteps(request)
            "America/Los_Angeles" -> request.formats == fourFormats && request.includeMetadata &&
                request.metricSelection == MetricSelectionState() && admitsFourFormatPaths(request, "health") &&
                admitsSteps(request)
            else -> false
        }
    }

    private fun admitsSteps(request: FrozenDailyAggregateExportRequest): Boolean {
        val steps = request.data.activity.steps ?: return false
        return request.metricSelection.isEnabled("steps") && steps >= 0 &&
            request.data == HealthData(request.data.date, activity = ActivityData(steps = steps))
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

    private fun admitsArtifacts(request: FrozenDailyAggregateExportRequest): Boolean {
        val base = "health/${request.data.date}"
        return when (request.formats) {
            jsonOnly -> request.includeMetadata && request.relativePath(ExportFormat.JSON) == "$base.json"
            fourFormats -> admitsFourFormatPaths(request, "health")
            else -> false
        }
    }

    private fun admitsIsoWeekSteps(request: FrozenDailyAggregateExportRequest): Boolean {
        if (!request.usesCanonicalIsoWeekFolder || !request.includeMetadata || request.formats != fourFormats ||
            request.metricSelection != MetricSelectionState() || !admitsSteps(request)) return false
        val preset = ExportSettings(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)
        val directory = preset.aggregateSubfolderPath(request.data.date) ?: return false
        return admitsFourFormatPaths(request, directory)
    }

    private fun admitsFourFormatPaths(request: FrozenDailyAggregateExportRequest, directory: String): Boolean {
        val date = request.data.date.toString()
        return request.metricSelection.effectiveNativeDetailMetricIds.isEmpty() &&
            request.aggregateSubfolder == directory && request.baseName == date &&
            fourFormatSuffixes.all { (format, suffix) -> request.relativePath(format) == "$directory/$date$suffix" }
    }

    private class ForegroundOwnerDay(val date: LocalDate) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<ForegroundOwnerDay>
    }
}
