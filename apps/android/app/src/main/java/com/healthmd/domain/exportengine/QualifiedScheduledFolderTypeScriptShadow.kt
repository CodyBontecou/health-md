package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import java.time.LocalDate
import java.time.ZoneId
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Debug comparison for fresh singleton UTC steps exports. The scheduled journal and output keep their native pin. */
internal object QualifiedScheduledFolderTypeScriptShadow {
    private val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
    private val formats = linkedMapOf(
        ExportFormat.MARKDOWN to ".md",
        ExportFormat.OBSIDIAN_BASES to "-bases.md",
        ExportFormat.JSON to ".json",
        ExportFormat.CSV to ".csv",
    )
    private val activityOnly = DataTypeSelection().deselectAll().copy(activity = true)

    private fun isQualifiedBuild(): Boolean = BuildConfig.DEBUG && BuildConfig.BUILD_TYPE == "debug" &&
        BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4 == "shadow"

    suspend fun <T> withFreshWorker(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        isFirstAttempt: Boolean,
        export: suspend () -> T,
    ): T {
        val day = dates.singleOrNull() ?: return export()
        val pin = settings.executionEnginePin
        if (!isQualifiedBuild() || !isFirstAttempt ||
            !operationId.startsWith("profile-folder-") || pin == null ||
            !admitsSettings(settings) || !admitsPin(pin)) return export()
        return withContext(FreshWorker(operationId, day, pin)) { export() }
    }

    // The repository calls this only after the lock-held journal save reports a successful
    // first creation. This marker ends before native journal finalization and destination writes.
    suspend fun <T> withCreatedCapture(
        operationId: String,
        ownerDate: LocalDate,
        persistedPinJson: String,
        settings: ExportSettings,
        plan: suspend () -> T,
    ): T {
        val owner = currentCoroutineContext()[FreshWorker]
        if (owner == null || owner.operationId != operationId || ownerDate != owner.date ||
            owner.pin != settings.executionEnginePin || !admitsSettings(settings) ||
            persistedPinJson != ExportEnginePinCodec.encodeCanonical(owner.pin)) return plan()
        return withContext(CreatedCapture(owner.date, owner.pin)) { plan() }
    }

    suspend fun admitsPinnedRequest(request: FrozenDailyAggregateExportRequest): Boolean {
        val owner = currentCoroutineContext()[CreatedCapture] ?: return false
        val steps = request.data.activity.steps ?: return false
        val day = owner.date
        if (steps <= 0 || request.data != HealthData(day, activity = ActivityData(steps = steps))) return false
        return request.suppliedPin == owner.pin && request.profile == owner.pin.profile &&
            request.mode == owner.pin.engine && request.captureContext == capture &&
            request.formats == formats.keys.toList() &&
            formats.all { (format, suffix) -> request.relativePath(format) == "health/$day$suffix" } &&
            request.includeMetadata && request.groupByCategory && request.aggregateSubfolder == "health" &&
            request.baseName == day.toString() && !request.includeGranularData && request.detail == ExportDetailSelection() &&
            request.customization == FormatCustomization() && request.metricSelection == MetricSelectionState()
    }

    fun productionObserver(context: Context): DailyAggregateTypeScriptShadowObserver? =
        observer(enabled = isQualifiedBuild(), candidate = { pin ->
            val core = HealthMdCoreService()
            val readiness = core.checkReadiness()
            // Scheduled compatibility may resume pins from older binaries. Only a pin from
            // this exact core source qualifies for the additional candidate comparison.
            if (!readiness.isReady || readiness.buildInfo.coreSourceRevision != pin.coreSourceRevision) {
                null
            } else {
                NativeTypeScriptDailyShadowPlanner(
                    registryProvider = { request ->
                        core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                    },
                    hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
                )
            }
        })

    fun observer(
        enabled: Boolean,
        candidate: (ExportEnginePin) -> DailyAggregateTypeScriptCandidatePlanner?,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val comparisonRequest = request.forFreshScheduledFolderShadow() ?: return@DailyAggregateTypeScriptShadowObserver
            val planner = candidate(checkNotNull(request.suppliedPin)) ?: return@DailyAggregateTypeScriptShadowObserver
            ComparingTypeScriptDailyShadowObserver(planner, evidence).observe(comparisonRequest, incumbent)
        }
    }

    private fun admitsPin(pin: ExportEnginePin): Boolean =
        pin.engine == ExportEngineMode.shadow && pin.profile == AndroidExportProfile.android_frozen_v4 &&
            pin.ianaTimeZone == capture.zoneId.id && pin.registrySha256 == HEALTHMD_CORE_REGISTRY_SHA256 &&
            pin.coreApiVersion == HealthMdCoreService.EXPECTED_CORE_API_VERSION &&
            pin.renderProfileRevision == HealthMdCoreService.EXPECTED_RENDER_PROFILE_REVISION &&
            ExportEnginePinCodec.isStructurallyValid(pin)

    private fun admitsSettings(settings: ExportSettings): Boolean =
        settings.executionEngineAuthorityIsFrozen && settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext == capture &&
            !settings.executionProviderCaptureAuthorityIsFrozen && settings.executionProviderCaptureAuthority == null &&
            AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings) &&
            settings.dataTypes == activityOnly && settings.selectedExportFormats == formats.keys &&
            settings.includeMetadata && settings.groupByCategory && settings.subfolder == "health" &&
            settings.folderOrganization == FolderOrganization.FLAT && settings.folderStructure.isEmpty() &&
            settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT && !settings.includeGranularData &&
            settings.exportDetailSelection() == ExportDetailSelection() && settings.formatCustomization == FormatCustomization() &&
            settings.metricSelection == MetricSelectionState()

    private class FreshWorker(val operationId: String, val date: LocalDate, val pin: ExportEnginePin) :
        AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<FreshWorker>
    }

    private class CreatedCapture(val date: LocalDate, val pin: ExportEnginePin) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<CreatedCapture>
    }
}
