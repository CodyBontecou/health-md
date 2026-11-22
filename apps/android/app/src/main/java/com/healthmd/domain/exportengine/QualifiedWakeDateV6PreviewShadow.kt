package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

internal object QualifiedWakeDateV6PreviewShadow {
    private val profile = AndroidExportProfile.android_sleep_v6
    private val savedSettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        includeMetadata = false,
        metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")),
    )

    private class Owner(val data: HealthData?, val clock: AndroidCaptureContext?) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(
        datesCount: Int,
        saved: ExportSettings,
        captured: ExportSettings,
        data: HealthData,
        block: suspend () -> T,
    ): T {
        if (currentCoroutineContext()[Owner] != null) return withContext(Owner(null, null)) { block() }
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE || datesCount != 1 || saved != savedSettings ||
            !admitsCapture(captured) || !NativeTypeScriptV6PreviewPlanner.admitsFacts(data)
        ) return block()
        return withContext(Owner(data, captured.executionSleepCaptureContext)) { block() }
    }

    fun observer(
        candidate: DailyAggregateTypeScriptCandidatePlanner,
        evidence: TypeScriptDailyShadowEvidenceSink,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val comparing = ComparingTypeScriptDailyShadowObserver(candidate, evidence)
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[Owner] ?: return@DailyAggregateTypeScriptShadowObserver
            if (owner.data == request.data && owner.clock == request.captureContext &&
                request.profile == profile && request.mode == ExportEngineMode.rust && request.suppliedPin == null &&
                request.formats == listOf(ExportFormat.JSON) && !request.includeMetadata &&
                request.metricSelection == savedSettings.metricSelection && request.customization == savedSettings.formatCustomization &&
                request.detail == savedSettings.exportDetailSelection() && request.groupByCategory &&
                request.relativePath(ExportFormat.JSON) == "health/${request.data.date}.json" &&
                owner.claimed.compareAndSet(false, true)
            ) comparing.observeAdmitted(request, incumbent)
        }
    }

    private fun admitsCapture(settings: ExportSettings): Boolean {
        val clock = settings.executionSleepCaptureContext ?: return false
        return settings.executionSleepCaptureAuthorityIsFrozen &&
            clock.zoneId.id == "America/Los_Angeles" && clock.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
            clock.exportProfileID == profile.publicProfileId &&
            settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false) == savedSettings
    }

    fun productionObserver(context: Context): DailyAggregateTypeScriptShadowObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        val planner = NativeTypeScriptV6PreviewPlanner(nativeTypeScriptDailyShadowHostFactory(context))
        val core = HealthMdCoreService()
        return observer({ request ->
            planner.plan(
                request.data,
                checkNotNull(request.captureContext),
                request.ids,
                core.checkReadiness(),
                core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry),
            ).also { validatePlanShape(it, request) }
        }, TypeScriptDailyShadowEvidenceSink { })
    }
}
