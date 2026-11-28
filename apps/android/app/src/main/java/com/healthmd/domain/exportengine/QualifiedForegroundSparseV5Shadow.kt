package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Owns the bounded sparse steps routes for a fresh foreground capture. */
internal object QualifiedForegroundSparseV5Shadow {
    private class Owner(
        val data: HealthData, val settings: ExportSettings, val previewCandidate: Boolean,
    ) : AbstractCoroutineContextElement(Key) {
        val candidateClaimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(data: HealthData, settings: ExportSettings, block: suspend () -> T): T {
        if (!currentCoroutineContext().allowsInteractiveRouteConsent()) return block()
        return withOwner(data, settings, previewCandidate = false, block = block)
    }

    suspend fun <T> withPreviewOwner(
        data: HealthData, settings: ExportSettings, previewCandidate: Boolean, block: suspend () -> T,
    ): T = withOwner(data, settings, previewCandidate, block)

    private suspend fun <T> withOwner(
        data: HealthData, settings: ExportSettings, previewCandidate: Boolean, block: suspend () -> T,
    ): T {
        val payloadSettings = if (previewCandidate) settings.copy(writeMode = WriteMode.OVERWRITE) else settings
        if (!NativeTypeScriptSparseV5FramedPlanner.acceptsCapture(data, payloadSettings)) return block()
        return withContext(Owner(data, settings, previewCandidate && currentCoroutineContext()[Owner] == null)) { block() }
    }

    internal suspend fun claimPreview(
        data: HealthData, captured: ExportSettings, ids: DailyAggregateExportIdSource,
    ): Pair<FrozenDailyAggregateExportRequest, ExportSettings>? {
        val owner = currentCoroutineContext()[Owner] ?: return null
        val clock = captured.executionSleepCaptureContext ?: return null
        if (!owner.previewCandidate || owner.data !== data || clock.zoneId.id != "UTC" ||
            clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            clock.exportProfileID !in setOf(null, AndroidExportProfile.android_analytical_v5.publicProfileId) ||
            captured != owner.settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true) ||
            !owner.candidateClaimed.compareAndSet(false, true)) return null
        // The host produces the new payload. The repository composes it using the original write mode.
        return FrozenDailyAggregateExportRequest.capture(data, captured, AndroidExportProfile.android_analytical_v5,
            ExportEngineMode.shadow, ids.next()) to owner.settings.copy(writeMode = WriteMode.OVERWRITE)
    }

    fun productionObserver(context: Context): DailyAggregateTypeScriptShadowObserver? = observer { request, settings ->
        val core = HealthMdCoreService()
        val readiness = core.checkReadiness()
        if (!readiness.isReady || readiness.buildInfo.renderProfileRevision != 2u) {
            throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        val registry = core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
        NativeTypeScriptSparseV5FramedPlanner(nativeTypeScriptDailyShadowHostFactory(context))
            .planForeground(request, settings, registry)
    }

    fun observer(
        evidence: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
        candidate: suspend (FrozenDailyAggregateExportRequest, ExportSettings) -> ExportArtifactPlan,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[Owner] ?: return@DailyAggregateTypeScriptShadowObserver
            if (request.profile != AndroidExportProfile.android_analytical_v5 || request.mode != ExportEngineMode.shadow ||
                request.captureContext?.zoneId?.id != "UTC" ||
                request.suppliedPin != null || request.data != owner.data) return@DailyAggregateTypeScriptShadowObserver
            ComparingTypeScriptDailyShadowObserver(
                candidate = { candidate(it, owner.settings) }, evidenceSink = evidence,
            ).observeAdmitted(request, incumbent)
        }
    }
}
