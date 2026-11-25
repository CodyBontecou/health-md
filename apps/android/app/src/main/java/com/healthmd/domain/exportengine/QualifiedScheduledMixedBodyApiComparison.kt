package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportTarget
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Diagnostic comparison after a fresh native journal has been created. Returns no upload plan. */
internal class QualifiedScheduledMixedBodyApiComparison(
    private val project: suspend (FrozenAPIExportRequest) -> APIExportRustPlan,
    private val candidate: (CoreMetricRegistrySnapshot) -> APITypeScriptCandidatePlanner,
    private val evidence: TypeScriptApiShadowEvidenceSink = TypeScriptApiShadowEvidenceSink { },
) {
    suspend fun observe(request: FrozenAPIExportRequest, incumbent: ExportArtifactPlan) {
        val pin = request.suppliedPin ?: return
        val context = request.captureContext ?: return
        currentCoroutineContext().ensureActive()
        val core = HealthMdCoreService()
        val readiness = core.checkReadiness()
        if (!readiness.isReady || readiness.buildInfo.coreSourceRevision != pin.coreSourceRevision) return
        val registry = core.getMetricRegistry(pin.profile.coreProfile, pin.registryVersion)
        if (ExportEnginePin.create(ExportEngineMode.shadow, pin.profile, request.calendarTimeZone, readiness, registry) != pin) return

        val projected = project(request)
        if (projected.pin != pin || projected.plan.requestId != incumbent.requestId ||
            projected.plan.sessionId != incumbent.sessionId || projected.plan.profile != incumbent.profile ||
            !ExportArtifactPlanComparator().compare(incumbent, projected.plan).matches) return

        currentCoroutineContext().ensureActive()
        val comparison = FrozenAPIExportRequest.capture(
            request.requestedDates, request.records, request.failedDateDetails,
            request.settings.copy(executionEnginePin = null, executionEngineAuthorityIsFrozen = false,
                executionSleepCaptureContext = context.copy(exportProfileID = request.profile.publicProfileId)),
            request.mode, request.ids, request.calendarTimeZone, request.exportedAt,
            request.maxDaysPerBatch, request.maxEncodedBytes,
        )
        ComparingTypeScriptApiShadowObserver(candidate(registry), evidence).observe(comparison, incumbent)
    }

    companion object {
        private val activityAndBody = DataTypeSelection().deselectAll().copy(activity = true, body = true)

        fun productionObserver(context: Context): QualifiedScheduledMixedBodyApiComparison? =
            if (!QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild()) null else QualifiedScheduledMixedBodyApiComparison(
                project = HealthMdRustAPIExportPlanner()::compareNativeUnits,
                candidate = { registry ->
                    NativeTypeScriptApiShadowPlanner({ registry }, nativeTypeScriptDailyShadowHostFactory(context))
                },
            )

        fun admits(
            request: FrozenAPIExportRequest,
            operationId: String,
            snapshotJson: String?,
            nativeEndpoint: String,
        ): Boolean {
            val pin = request.suppliedPin ?: return false
            val record = request.records.singleOrNull() ?: return false
            if (!operationId.startsWith("profile-api-") ||
                request.requestedDates.singleOrNull() != record.date ||
                request.mode != ExportEngineMode.shadow || request.profile != AndroidExportProfile.android_frozen_v4 ||
                request.calendarTimeZone != "UTC" || request.envelopeVersion != 1 ||
                request.maxDaysPerBatch != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS ||
                request.maxEncodedBytes != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES ||
                request.failedDateDetails.isNotEmpty() ||
                !QualifiedScheduledApiTypeScriptShadow.admitsPin(pin) ||
                !QualifiedScheduledApiTypeScriptShadow.admitsBaseSettings(request.settings) ||
                request.settings.dataTypes != activityAndBody || !admitsFrozenV4BodySummary(record)) return false
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduledOrNull(snapshotJson) ?: return false
            if (snapshot.enginePin != pin || snapshot.exportProfile != request.profile ||
                snapshot.ianaTimeZone != "UTC" || snapshot.scheduledExportTarget != ExportTarget.API_ENDPOINT) return false

            // Reapply the persisted choices to the settings native capture used. The frozen
            // request redacts the endpoint, so use the native destination for the snapshot check.
            val nativeSettings = request.settings.copy(apiEndpointUrl = nativeEndpoint)
            val restored = try {
                snapshot.restoreOnto(nativeSettings).copy(executionEnginePin = pin)
            } catch (_: AndroidExportSettingsSnapshotException) {
                return false
            }
            return restored == nativeSettings
        }
    }
}
