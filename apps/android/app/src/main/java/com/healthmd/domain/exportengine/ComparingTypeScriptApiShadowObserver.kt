package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.SleepDayAttribution
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Evidence only for the fresh native-policy API shadow; never selects or uploads a write plan. */
class ComparingTypeScriptApiShadowObserver(
    private val candidate: APITypeScriptCandidatePlanner,
    private val evidenceSink: TypeScriptApiShadowEvidenceSink = TypeScriptApiShadowEvidenceSink { },
    private val comparator: ExportArtifactPlanComparator = ExportArtifactPlanComparator(),
) : APITypeScriptShadowObserver {
    override suspend fun observe(request: FrozenAPIExportRequest, incumbentPlan: ExportArtifactPlan) {
        currentCoroutineContext().ensureActive()
        val evidence = if (!admits(request)) {
            TypeScriptApiShadowEvidence.Skipped(request.profile)
        } else {
            try {
                val plan = candidate.plan(request)
                currentCoroutineContext().ensureActive()
                validateAPIPlan(plan, request)
                TypeScriptApiShadowEvidence.Compared(request.profile, comparator.compare(incumbentPlan, plan))
            } catch (error: Throwable) {
                if (error.isFatalExportEngineFailure()) throw error
                currentCoroutineContext().ensureActive()
                val reason = when (error) {
                    is TypeScriptDailyShadowException -> error.reason
                    is ExportArtifactPlanValidationException -> TypeScriptDailyShadowFailureReason.INVALID_PLAN
                    else -> TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE
                }
                if (reason == TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) {
                    TypeScriptApiShadowEvidence.Skipped(request.profile)
                } else {
                    TypeScriptApiShadowEvidence.Failed(request.profile, reason)
                }
            }
        }
        currentCoroutineContext().ensureActive()
        try {
            evidenceSink.emit(evidence)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            currentCoroutineContext().ensureActive()
        }
        currentCoroutineContext().ensureActive()
    }

    private fun admits(request: FrozenAPIExportRequest): Boolean {
        // This identity uses native API unit projection. Historical Rust is a distinct input
        // family (including the retained BMI mismatch), even when a particular record matches.
        if (request.mode != ExportEngineMode.shadow || request.suppliedPin != null ||
            request.profile != AndroidExportProfile.android_frozen_v4 || request.envelopeVersion != 1) return false
        val context = request.captureContext ?: return false
        val common = context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            context.exportProfileID == request.profile.publicProfileId &&
            context.zoneId.id == request.calendarTimeZone
        if (!common) return false
        if (usesTypeScriptBerlinApiSleepProjection(request)) return true
        if (request.settings.includeGranularData || request.settings.exportDetailSelection() != ExportDetailSelection()) {
            return false
        }
        if (request.requestedDates.size == 1 && request.records.size == 1 && request.failedDateDetails.isEmpty() &&
            request.records.single().date == request.requestedDates.single()) return true
        if (admitsTypeScriptApiTwoSuccessfulDays(request)) return true
        if (admitsTypeScriptApiThreeDayInteriorFailure(request)) return true
        if (admitsTypeScriptApiContiguousSuccessfulDays(request)) return true
        val failure = request.failedDateDetails.singleOrNull() ?: return false
        if (request.calendarTimeZone != "UTC") return false
        if (request.requestedDates.size == 1) return request.records.isEmpty() && failure.date == request.requestedDates.single() &&
            admitsTypeScriptApiFailureOnly(failure.reason, failure.errorDetails)
        return failure.reason == ExportFailureReason.NO_HEALTH_DATA &&
            failure.errorDetails?.all { it.code in 0x20..0x7e } != false &&
            request.requestedDates.size == 2 && request.records.size == 1 &&
            request.records.single().date == request.requestedDates.first() && failure.date == request.requestedDates.last() &&
            failure.date == request.records.single().date.plusDays(1)
    }
}
