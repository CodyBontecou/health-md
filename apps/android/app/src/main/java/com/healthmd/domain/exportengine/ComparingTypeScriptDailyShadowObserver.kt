package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.SleepDayAttribution
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Opt-in evidence only. Candidate output can never select or mutate the incumbent write plan. */
class ComparingTypeScriptDailyShadowObserver(
    private val candidate: DailyAggregateTypeScriptCandidatePlanner,
    private val evidenceSink: TypeScriptDailyShadowEvidenceSink = TypeScriptDailyShadowEvidenceSink { },
    private val comparator: ExportArtifactPlanComparator = ExportArtifactPlanComparator(),
) : DailyAggregateTypeScriptShadowObserver {
    override suspend fun observe(
        request: FrozenDailyAggregateExportRequest,
        incumbentPlan: ExportArtifactPlan,
    ) {
        currentCoroutineContext().ensureActive()
        if (admits(request)) {
            observeAdmitted(request, incumbentPlan)
        } else {
            emit(TypeScriptDailyShadowEvidence.Skipped(request.profile))
        }
    }

    /** Only use after a separate owner scope validates its own operation. */
    internal suspend fun observeAdmitted(
        request: FrozenDailyAggregateExportRequest,
        incumbentPlan: ExportArtifactPlan,
    ) {
        currentCoroutineContext().ensureActive()
        val evidence = try {
            val plan = candidate.plan(request)
            currentCoroutineContext().ensureActive()
            if (plan.requestId != request.ids.requestId || plan.sessionId != request.ids.sessionId ||
                plan.profile != request.profile) {
                throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_PLAN)
            }
            TypeScriptDailyShadowEvidence.Compared(request.profile, comparator.compare(incumbentPlan, plan))
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            currentCoroutineContext().ensureActive()
            val reason = (error as? TypeScriptDailyShadowException)?.reason
                ?: TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE
            if (reason == TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) {
                TypeScriptDailyShadowEvidence.Skipped(request.profile)
            } else {
                TypeScriptDailyShadowEvidence.Failed(request.profile, reason)
            }
        }
        emit(evidence)
    }

    private suspend fun emit(evidence: TypeScriptDailyShadowEvidence) {
        try {
            evidenceSink.emit(evidence)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            currentCoroutineContext().ensureActive()
        }
        currentCoroutineContext().ensureActive()
    }

    private fun admits(request: FrozenDailyAggregateExportRequest): Boolean {
        val context = request.captureContext ?: return false
        return request.profile == AndroidExportProfile.android_frozen_v4 && request.suppliedPin == null &&
            context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            context.exportProfileID == request.profile.publicProfileId &&
            NativeTypeScriptDailyShadowPlanner.admitsLocalOverwriteDetail(request) &&
            request.formats.isNotEmpty() && request.formats.size <= 4 &&
            request.formats.all { it in ADMITTED_FORMATS }
    }

    private companion object {
        val ADMITTED_FORMATS = setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
    }
}
