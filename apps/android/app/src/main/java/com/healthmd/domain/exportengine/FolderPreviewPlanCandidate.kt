package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Explicit in-process preview injection. The shipping repository does not configure it. */
class FolderPreviewPlanCandidate internal constructor(
    private val renderer: DailyAggregateTypeScriptCandidatePlanner?,
    private val ids: DailyAggregateExportIdSource,
    private val wakeDateSummary: DailyAggregateTypeScriptCandidatePlanner? = null,
    private val wakeDateAggregate: DailyAggregateTypeScriptCandidatePlanner? = null,
) {
    internal data class Selection(val plan: ExportArtifactPlan, val formats: List<ExportFormat>)

    internal suspend fun select(data: HealthData, settings: ExportSettings): Selection? {
        val context = currentCoroutineContext()
        context.ensureActive()
        val result = try {
            val mixedRequest = wakeDateAggregate?.let {
                QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(data, settings, ids, aggregate = true)
            }
            val wakeDateRequest = wakeDateSummary?.let {
                QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(data, settings, ids)
            }
            val request: FrozenDailyAggregateExportRequest
            val plan: ExportArtifactPlan
            if (mixedRequest != null) {
                request = mixedRequest
                plan = wakeDateAggregate.plan(request)
            } else if (wakeDateRequest != null) {
                request = wakeDateRequest
                plan = wakeDateSummary.plan(request)
            } else {
                val historical = renderer ?: return null
                if (!QualifiedForegroundTypeScriptShadow.admitsStepPreviewCandidate(data, settings)) return null
                // The unpinned request preserves the historical renderer handshake.
                request = FrozenDailyAggregateExportRequest.capture(data, settings,
                    AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids.next())
                    .forFreshForegroundShadow()
                plan = historical.plan(request)
            }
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
