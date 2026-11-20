package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.*
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Comparison only: fresh current-pin scheduled native Drive JSON, before native bundle upload. */
internal object QualifiedScheduledDriveTypeScriptShadow {
    private val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
    private val activityOnly = DataTypeSelection().deselectAll().copy(activity = true)
    private val healthConnect = HealthProviderCaptureAuthority(selectedProviderId = "health_connect",
        providerIds = listOf("health_connect"), connectionIds = emptyMap())

    private fun qualifiedBuild(): Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE && BuildConfig.BUILD_TYPE == "debug" &&
        BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4 == "shadow"

    suspend fun <T> withFreshWorker(
        context: Context,
        operationId: String,
        profileId: String,
        ownerDates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
        isFirstAttempt: Boolean,
        export: suspend () -> T,
    ): T {
        val parent = currentCoroutineContext()
        if (parent[WorkerScope] != null || parent[BundleScope] != null) return withoutWorker(export)
        val dates = ownerDates.toList()
        val pin = settings.executionEnginePin
        if (!qualifiedBuild() || !isFirstAttempt || dates.size != 1 ||
            !operationId.startsWith("profile-drive-$profileId-") || profileId.isEmpty() ||
            pin == null || !admitsPin(pin) || !admitsSettings(settings) ||
            settings.executionProviderCaptureAuthorityIsFrozen || settings.executionProviderCaptureAuthority != null) return export()
        return withContext(FreshWorker(context.applicationContext, operationId, profileId, dates.single(), pin,
            sha256Hex(settingsSnapshotJson.encodeToByteArray()))) { export() }
    }

    suspend fun <T> withFreshBundle(
        operationId: String,
        profileId: String?,
        source: String,
        data: List<HealthData>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
        requestedDates: List<LocalDate>,
        captureFailures: List<FailedDateDetail>,
        materialize: suspend () -> T,
    ): T {
        if (currentCoroutineContext()[BundleScope] != null) return withoutBundle(materialize)
        val owner = currentCoroutineContext()[WorkerScope] as? FreshWorker ?: return materialize()
        val captured = data.singleOrNull()
        if (owner.operationId != operationId || owner.profileId != profileId || source != "scheduled" ||
            captured == null || captured.date != owner.date || requestedDates != listOf(owner.date) ||
            captureFailures.isNotEmpty() || owner.pin != settings.executionEnginePin ||
            !admitsSettings(settings) || !settings.executionProviderCaptureAuthorityIsFrozen ||
            settings.executionProviderCaptureAuthority != healthConnect ||
            sha256Hex(settingsSnapshotJson.encodeToByteArray()) != owner.snapshotSha256 ||
            !owner.bundleClaim.compareAndSet(false, true)) return withoutBundle(materialize)
        return withContext(CapturedBundle(owner, captured)) { materialize() }
    }

    suspend fun admitsPinnedRequest(request: FrozenDailyAggregateExportRequest): Boolean {
        val bundle = currentCoroutineContext()[BundleScope] as? CapturedBundle ?: return false
        val steps = request.data.activity.steps ?: return false
        val day = bundle.owner.date
        return qualifiedBuild() && steps > 0 && request.data === bundle.data &&
            request.data == HealthData(day, activity = ActivityData(steps = steps)) &&
            request.suppliedPin == bundle.owner.pin && request.profile == bundle.owner.pin.profile &&
            request.mode == ExportEngineMode.shadow && request.captureContext == clock &&
            request.formats == listOf(ExportFormat.JSON) && request.relativePath(ExportFormat.JSON) == "$day.json" &&
            request.aggregateSubfolder == null && request.baseName == day.toString() &&
            request.includeMetadata && request.groupByCategory && !request.includeGranularData &&
            request.detail == ExportDetailSelection() && request.customization == FormatCustomization() &&
            request.metricSelection == MetricSelectionState()
    }

    fun productionObserver(): DailyAggregateTypeScriptShadowObserver? {
        if (!qualifiedBuild()) return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[WorkerScope] as? FreshWorker
                ?: return@DailyAggregateTypeScriptShadowObserver
            observer(enabled = true, candidate = {
                val core = HealthMdCoreService()
                NativeTypeScriptDailyShadowPlanner(registryProvider = { supplied ->
                    core.getMetricRegistry(supplied.profile.coreProfile, supplied.profile.contractVersions.registry)
                }, hostFactory = nativeTypeScriptDailyShadowHostFactory(owner.context))
            })?.observe(request, incumbent)
        }
    }

    fun observer(
        enabled: Boolean,
        candidate: (ExportEnginePin) -> DailyAggregateTypeScriptCandidatePlanner?,
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!enabled) return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val comparison = request.forFreshScheduledDriveShadow() ?: return@DailyAggregateTypeScriptShadowObserver
            val bundle = currentCoroutineContext()[BundleScope] as? CapturedBundle
                ?: return@DailyAggregateTypeScriptShadowObserver
            if (incumbent.requestId != request.ids.requestId || incumbent.sessionId != request.ids.sessionId ||
                incumbent.profile != request.profile || !bundle.comparisonClaim.compareAndSet(false, true))
                return@DailyAggregateTypeScriptShadowObserver
            val pin = checkNotNull(request.suppliedPin)
            // Source-current check before candidate construction, registry reads or opening a JS host.
            val readiness = HealthMdCoreService().checkReadiness()
            if (!readiness.isReady || readiness.buildInfo.coreSourceRevision != pin.coreSourceRevision)
                return@DailyAggregateTypeScriptShadowObserver
            val planner = candidate(pin) ?: return@DailyAggregateTypeScriptShadowObserver
            ComparingTypeScriptDailyShadowObserver(planner, evidence).observe(comparison, incumbent)
        }
    }

    private fun admitsPin(pin: ExportEnginePin): Boolean =
        pin.engine == ExportEngineMode.shadow && pin.profile == AndroidExportProfile.android_frozen_v4 &&
            pin.ianaTimeZone == "UTC" && pin.registrySha256 == HEALTHMD_CORE_REGISTRY_SHA256 &&
            pin.coreApiVersion == HealthMdCoreService.EXPECTED_CORE_API_VERSION &&
            pin.semanticProfileRevision == ExportEnginePin.EXPECTED_SEMANTIC_PROFILE_REVISION &&
            pin.renderProfileRevision == HealthMdCoreService.EXPECTED_RENDER_PROFILE_REVISION &&
            ExportEnginePinCodec.isStructurallyValid(pin)

    private fun admitsSettings(settings: ExportSettings): Boolean =
        settings.exportTarget == ExportTarget.GOOGLE_DRIVE && settings.scheduledExportTarget == ExportTarget.GOOGLE_DRIVE &&
            settings.executionEngineAuthorityIsFrozen && settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext == clock &&
            AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings.copy(exportTarget = ExportTarget.DEVICE_FOLDER)) &&
            settings.dataTypes == activityOnly && settings.exportFormat == ExportFormat.MARKDOWN &&
            settings.selectedExportFormats == setOf(ExportFormat.JSON) &&
            settings.includeMetadata && settings.groupByCategory && settings.subfolder.isEmpty() &&
            settings.folderOrganization == FolderOrganization.FLAT && settings.folderStructure.isEmpty() &&
            settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT && !settings.includeGranularData &&
            settings.exportDetailSelection() == ExportDetailSelection() &&
            settings.formatCustomization == FormatCustomization() && settings.metricSelection == MetricSelectionState()

    private suspend fun <T> withoutWorker(block: suspend () -> T): T {
        val context = currentCoroutineContext()
        if (context[WorkerScope] == null && context[BundleScope] == null) return block()
        return withContext(DeniedWorker + DeniedBundle) { block() }
    }

    private suspend fun <T> withoutBundle(block: suspend () -> T): T =
        // Also deny nested materialization before any bundle role was admitted under this Worker.
        withContext(DeniedBundle) { block() }

    private sealed class WorkerScope : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<WorkerScope>
    }
    private object DeniedWorker : WorkerScope()
    private class FreshWorker(val context: Context, val operationId: String, val profileId: String,
        val date: LocalDate, val pin: ExportEnginePin, val snapshotSha256: String) : WorkerScope() {
        val bundleClaim = AtomicBoolean(false)
    }
    private sealed class BundleScope : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<BundleScope>
    }
    private object DeniedBundle : BundleScope()
    private class CapturedBundle(val owner: FreshWorker, val data: HealthData) : BundleScope() {
        val comparisonClaim = AtomicBoolean(false)
    }
}
