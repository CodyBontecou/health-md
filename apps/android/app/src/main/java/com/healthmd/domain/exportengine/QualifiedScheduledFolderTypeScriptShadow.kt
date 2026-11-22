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
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Debug comparison for admitted fresh UTC folder captures. The scheduled journal and output keep their native pin. */
internal object QualifiedScheduledFolderTypeScriptShadow {
    private val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
    private val formats = listOf(
        ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV,
    )
    private val threeDayFormats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
    private val activityOnly = DataTypeSelection().deselectAll().copy(activity = true)
    private val activityAndBody = activityOnly.copy(body = true)
    private val defaults = ExportSettings()

    private enum class CaptureKind { STEPS, MIXED_BODY }

    private fun isQualifiedBuild(): Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE && BuildConfig.BUILD_TYPE == "debug" &&
        BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4 == "shadow"

    suspend fun <T> withFreshWorker(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        isFirstAttempt: Boolean,
        export: suspend () -> T,
    ): T {
        val parent = currentCoroutineContext()
        if (parent[WorkerScope] != null || parent[CaptureScope] != null) return withoutFreshWorker(export)
        val ownerDates = dates.toList()
        if (ownerDates.size !in 1..3 ||
            ownerDates.zipWithNext().any { (first, second) -> second.toEpochDay() - first.toEpochDay() != 1L }) return export()
        val ownerFormats = formats.filter(settings.selectedExportFormats::contains)
        if (ownerDates.size == 3 && ownerFormats != threeDayFormats) return export()
        val pin = settings.executionEnginePin
        val kind = captureKind(settings, ownerDates.size, ownerFormats) ?: return export()
        if (!isQualifiedBuild() || !isFirstAttempt ||
            !operationId.startsWith("profile-folder-") || pin == null ||
            !admitsSettings(settings, ownerFormats) || !admitsPin(pin)) return export()
        return withContext(FreshWorker(operationId, ownerDates, pin, ownerFormats, kind, settings.exportFormat)) { export() }
    }

    // The repository calls this only after the lock-held journal save reports a successful
    // first creation. This marker ends before native journal finalization and destination writes.
    suspend fun <T> withCreatedCapture(
        operationId: String,
        ownerDates: List<LocalDate>,
        ownerDate: LocalDate,
        persistedPinJson: String,
        settings: ExportSettings,
        plan: suspend () -> T,
    ): T {
        if (currentCoroutineContext()[CaptureScope] != null) return withoutCreatedCapture(plan)
        val owner = currentCoroutineContext()[WorkerScope] as? FreshWorker
        if (owner == null || owner.operationId != operationId || ownerDates != owner.dates || ownerDate !in owner.dates ||
            owner.pin != settings.executionEnginePin || !admitsSettings(settings, owner.formats) ||
            captureKind(settings, owner.dates.size, owner.formats) != owner.captureKind ||
            (owner.captureKind == CaptureKind.MIXED_BODY && owner.savedPrimaryFormat != settings.exportFormat) ||
            persistedPinJson != ExportEnginePinCodec.encodeCanonical(owner.pin)) return withoutCreatedCapture(plan)
        val ownerPaths = owner.formats.associateWith { settings.aggregateRelativePath(ownerDate, it) }
        // A day attempt cannot be retried for comparison after failure/cancellation.
        if (!owner.claimDay(ownerDate)) return withoutCreatedCapture(plan)
        return withContext(CreatedCapture(ownerDate, owner.pin, owner.formats, ownerPaths, owner.captureKind)) { plan() }
    }

    suspend fun admitsPinnedRequest(request: FrozenDailyAggregateExportRequest): Boolean {
        val owner = currentCoroutineContext()[CaptureScope] as? CreatedCapture ?: return false
        val steps = request.data.activity.steps ?: return false
        val day = owner.date
        if (steps <= 0 || request.data.date != day) return false
        val admittedData = when (owner.captureKind) {
            CaptureKind.STEPS -> request.data == HealthData(day, activity = ActivityData(steps = steps))
            CaptureKind.MIXED_BODY -> admitsFrozenV4BodySummary(request.data)
        }
        if (!admittedData) return false
        return request.suppliedPin == owner.pin && request.profile == owner.pin.profile &&
            request.mode == owner.pin.engine && request.captureContext == capture &&
            request.formats == owner.formats &&
            owner.paths.all { (format, path) -> request.relativePath(format) == path } &&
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
            val owner = currentCoroutineContext()[CaptureScope] as? CreatedCapture ?: return@DailyAggregateTypeScriptShadowObserver
            // Keep admitsPinnedRequest pure; repeated/reentrant observe cannot allocate twice.
            if (!owner.comparisonClaim.compareAndSet(false, true)) return@DailyAggregateTypeScriptShadowObserver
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

    private fun captureKind(settings: ExportSettings, ownerDayCount: Int, ownerFormats: List<ExportFormat>): CaptureKind? {
        if (settings.dataTypes == activityOnly) return CaptureKind.STEPS
        // The explicit format set selects the artifacts; the saved primary is bound at capture.
        if (settings.dataTypes != activityAndBody || ownerDayCount !in 1..2 || settings.exportFormats != ownerFormats.toSet() ||
            settings.exportTarget != ExportTarget.DEVICE_FOLDER || settings.scheduledExportTarget != ExportTarget.DEVICE_FOLDER ||
            settings.writeMode != WriteMode.OVERWRITE || settings.detailOverrides.isNotEmpty() ||
            settings.captureDetailSelection() != ExportDetailSelection() ||
            settings.individualTracking != defaults.individualTracking ||
            settings.dailyNoteInjection != defaults.dailyNoteInjection
        ) return null
        return CaptureKind.MIXED_BODY
    }

    private fun admitsSettings(settings: ExportSettings, ownerFormats: List<ExportFormat>): Boolean =
        settings.executionEngineAuthorityIsFrozen && settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext == capture &&
            !settings.executionProviderCaptureAuthorityIsFrozen && settings.executionProviderCaptureAuthority == null &&
            AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings) &&
            ownerFormats.isNotEmpty() &&
            settings.selectedExportFormats == ownerFormats.toSet() &&
            settings.includeMetadata && settings.groupByCategory && settings.subfolder == "health" &&
            settings.folderOrganization == FolderOrganization.FLAT && settings.folderStructure.isEmpty() &&
            settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT && !settings.includeGranularData &&
            settings.exportDetailSelection() == ExportDetailSelection() && settings.formatCustomization == FormatCustomization() &&
            settings.metricSelection == MetricSelectionState()

    // Denial elements replace inherited authority only for nested/refused calls. Ordinary
    // top-level native fallbacks keep their original direct callback/cancellation behavior.
    private suspend fun <T> withoutFreshWorker(export: suspend () -> T): T {
        val context = currentCoroutineContext()
        if (context[WorkerScope] == null && context[CaptureScope] == null) return export()
        return withContext(DeniedWorker + DeniedCapture) { export() }
    }

    private suspend fun <T> withoutCreatedCapture(plan: suspend () -> T): T {
        if (currentCoroutineContext()[CaptureScope] == null) return plan()
        return withContext(DeniedCapture) { plan() }
    }

    private sealed class WorkerScope : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<WorkerScope>
    }

    private object DeniedWorker : WorkerScope()

    private class FreshWorker(
        val operationId: String, val dates: List<LocalDate>, val pin: ExportEnginePin, val formats: List<ExportFormat>,
        val captureKind: CaptureKind, val savedPrimaryFormat: ExportFormat,
    ) : WorkerScope() {
        private val remainingDates = dates.toMutableSet()

        fun claimDay(date: LocalDate): Boolean = synchronized(remainingDates) {
            remainingDates.remove(date)
        }
    }

    private sealed class CaptureScope : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<CaptureScope>
    }

    private object DeniedCapture : CaptureScope()

    private class CreatedCapture(
        val date: LocalDate, val pin: ExportEnginePin, val formats: List<ExportFormat>,
        val paths: Map<ExportFormat, String>,
        val captureKind: CaptureKind,
    ) : CaptureScope() {
        val comparisonClaim = AtomicBoolean(false)
    }
}
