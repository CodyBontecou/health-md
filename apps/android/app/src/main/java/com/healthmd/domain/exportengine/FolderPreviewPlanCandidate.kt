package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Explicit in-process preview injection. The shipping repository does not configure it. */
class FolderPreviewPlanCandidate internal constructor(
    private val renderer: DailyAggregateTypeScriptCandidatePlanner,
    private val ids: DailyAggregateExportIdSource,
) {
    internal data class Selection(val plan: ExportArtifactPlan, val formats: List<ExportFormat>)

    internal suspend fun select(data: HealthData, settings: ExportSettings): Selection? {
        val context = currentCoroutineContext()
        context.ensureActive()
        if (!QualifiedForegroundTypeScriptShadow.admitsStepPreviewCandidate(data, settings)) return null
        val result = try {
            // This unpinned input uses the existing renderer handshake, not an export engine decision.
            val request = FrozenDailyAggregateExportRequest.capture(data, settings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids.next())
                .forFreshForegroundShadow()
            val plan = renderer.plan(request)
            validatePlanShape(plan, request)
            Selection(plan, request.formats)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            context.ensureActive()
            null
        }
        context.ensureActive()
        return result
    }
}
