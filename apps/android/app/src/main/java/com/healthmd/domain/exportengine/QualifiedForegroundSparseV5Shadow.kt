package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** A compare-only scope for a single fresh foreground capture. */
internal object QualifiedForegroundSparseV5Shadow {
    private class Owner(val data: HealthData, val settings: ExportSettings) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(data: HealthData, settings: ExportSettings, block: suspend () -> T): T {
        if (!currentCoroutineContext().allowsInteractiveRouteConsent()) return block()
        return withOwner(data, settings, block)
    }

    suspend fun withPreviewOwner(data: HealthData, settings: ExportSettings, block: suspend () -> ExportPreviewDay): ExportPreviewDay =
        withOwner(data, settings, block)

    private suspend fun <T> withOwner(data: HealthData, settings: ExportSettings, block: suspend () -> T): T {
        if (!NativeTypeScriptSparseV5FramedPlanner.acceptsCapture(data, settings)) return block()
        return withContext(Owner(data, settings)) { block() }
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
