package com.healthmd.direct

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.ComparingTypeScriptDailyShadowObserver
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.admitsFrozenV4BodySummary
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.nativeTypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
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

/** Observation of one fresh Direct saved-device export before native artifact staging. */
internal object QualifiedDirectLocalWriteTypeScriptShadow {
    private val formats = setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)

    private val supportedModes = mapOf(
        WriteMode.OVERWRITE to DirectLocalShadowWriteMode.OVERWRITE,
        WriteMode.APPEND to DirectLocalShadowWriteMode.APPEND,
        WriteMode.UPDATE to DirectLocalShadowWriteMode.DIRECT_UPDATE,
    )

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
        val mode = supportedModes[originalSettings.writeMode]
        if (!isQualifiedBuild() || !savedDeviceExactSelection || day == null || mode == null ||
            originalSettings.executionEnginePin != null || originalSettings.executionEngineAuthorityIsFrozen ||
            originalSettings.executionSleepCaptureContext != null || originalSettings.executionSleepCaptureAuthorityIsFrozen ||
            originalSettings.executionProviderCaptureAuthority != null || originalSettings.executionProviderCaptureAuthorityIsFrozen ||
            !admitsSettings(originalSettings) || !admitsCapture(captureContext) ||
            !admitsRendererPin(mode, rendererPin, captureContext)) return produce()
        val isoWeekDirectory = if (usesCanonicalIsoWeekFolder(originalSettings)) {
            originalSettings.aggregateSubfolderPath(day) ?: return produce()
        } else {
            null
        }
        return withContext(FreshOwnerDay(day, mode, rendererPin, isoWeekDirectory)) { produce() }
    }

    suspend fun admitsCurrentOwner(data: HealthData, settings: ExportSettings): Boolean {
        val owner = currentCoroutineContext()[FreshOwnerDay] ?: return false
        val steps = data.activity.steps ?: return false
        val isSteps = steps >= 0 && data == HealthData(data.date, activity = ActivityData(steps = steps))
        val usesIsoWeekFolder = owner.isoWeekDirectory != null
        val isQualifiedCapture = isSteps || (!usesIsoWeekFolder && admitsFrozenV4BodySummary(data))
        return owner.day == data.date && owner.mode.settingsWriteMode == settings.writeMode &&
            usesIsoWeekFolder == usesCanonicalIsoWeekFolder(settings) &&
            settings.executionEngineAuthorityIsFrozen && settings.executionEnginePin == owner.rendererPin &&
            settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext?.let(::admitsCapture) == true &&
            isQualifiedCapture
    }

    suspend fun admitsNativePaths(day: LocalDate, artifacts: List<Pair<ArtifactFormat, String>>): Boolean {
        val owner = currentCoroutineContext()[FreshOwnerDay] ?: return false
        if (owner.day != day) return false
        val directory = owner.isoWeekDirectory ?: "health"
        return artifacts == listOf(
            ArtifactFormat.MARKDOWN to "$directory/$day.md",
            ArtifactFormat.OBSIDIAN_BASES to "$directory/$day-bases.md",
            ArtifactFormat.JSON to "$directory/$day.json",
            ArtifactFormat.CSV to "$directory/$day.csv",
        )
    }

    fun productionConfigurations(context: Context): Map<WriteMode, DirectLocalWriteShadowConfiguration> {
        if (!isQualifiedBuild()) return emptyMap()
        val hostFactory = nativeTypeScriptDailyShadowHostFactory(context)
        return supportedModes.mapValues { (_, mode) ->
            checkNotNull(configuration(
                enabled = true,
                ids = DailyAggregateExportIdSource {
                    DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString())
                },
                candidate = {
                    val core = HealthMdCoreService()
                    val planner = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = { request ->
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = hostFactory,
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        when (mode) {
                            DirectLocalShadowWriteMode.OVERWRITE -> planner.plan(request)
                            DirectLocalShadowWriteMode.APPEND -> planner.planAppend(request)
                            DirectLocalShadowWriteMode.DIRECT_UPDATE -> planner.planDirectUpdate(request)
                        }
                    }
                },
                mode = mode,
            ))
        }
    }

    fun configuration(
        enabled: Boolean,
        ids: DailyAggregateExportIdSource,
        candidate: () -> DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
        mode: DirectLocalShadowWriteMode = DirectLocalShadowWriteMode.APPEND,
    ): DirectLocalWriteShadowConfiguration? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(
            candidate = { request -> candidate().plan(request) },
            evidenceSink = evidence,
        )
        return DirectLocalWriteShadowConfiguration(ids, DirectLocalWriteShadowObserver { request, incumbent ->
            check(incumbent.all { it.writeMode == mode.protocolMode(it.format) })
            comparing.observe(request, portablePlan(request, incumbent))
        }, mode)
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
                ArtifactFormat.NDJSON -> error("Unsupported Direct local comparison format")
            }
            val mode = when (native.writeMode) {
                FileWriteMode.APPEND -> ExportArtifactWriteMode.append
                FileWriteMode.MERGE_MARKDOWN -> ExportArtifactWriteMode.markdown_merge
                FileWriteMode.OVERWRITE -> ExportArtifactWriteMode.overwrite
                FileWriteMode.MERGE_MARKDOWN_PRESERVING_PREAMBLE -> error("Scoped note is outside Direct local comparison")
            }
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

    private fun admitsRendererPin(
        mode: DirectLocalShadowWriteMode,
        pin: ExportEnginePin?,
        context: AndroidCaptureContext,
    ): Boolean = when (mode) {
        DirectLocalShadowWriteMode.APPEND, DirectLocalShadowWriteMode.DIRECT_UPDATE -> pin == null
        DirectLocalShadowWriteMode.OVERWRITE -> pin != null && pin.engine == ExportEngineMode.shadow &&
            pin.profile == AndroidExportProfile.android_frozen_v4 && pin.ianaTimeZone == context.zoneId.id &&
            pin.coreApiVersion == HealthMdCoreService.EXPECTED_CORE_API_VERSION &&
            pin.registryVersion == pin.profile.contractVersions.registry &&
            pin.registrySha256 == HEALTHMD_CORE_REGISTRY_SHA256 && ExportEnginePinCodec.isStructurallyValid(pin)
    }

    private fun usesCanonicalIsoWeekFolder(settings: ExportSettings): Boolean =
        settings.writeMode == WriteMode.OVERWRITE &&
            settings.folderStructure == ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE &&
            settings.folderOrganization == FolderOrganization.FLAT

    private fun admitsSettings(settings: ExportSettings): Boolean {
        val detail = settings.exportDetailSelection()
        return settings.exportMode == ExportMode.COMPATIBILITY &&
            settings.selectedExportFormats == formats && settings.includeMetadata && settings.groupByCategory &&
            settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT &&
            (settings.folderStructure.isEmpty() || usesCanonicalIsoWeekFolder(settings)) &&
            settings.subfolder == "health" && settings.formatCustomization == FormatCustomization() &&
            settings.metricSelection == MetricSelectionState() &&
            !settings.dailyNoteInjection.enabled && !settings.individualTracking.globalEnabled &&
            !settings.includeGranularData && !detail.any && !detail.sleepSessionList && !detail.analyticalExpansion
    }

    private class FreshOwnerDay(
        val day: LocalDate,
        val mode: DirectLocalShadowWriteMode,
        val rendererPin: ExportEnginePin?,
        val isoWeekDirectory: String?,
    ) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<FreshOwnerDay>
    }
}
