package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Explicit in-process preview injection. The shipping repository does not configure it. */
class FolderPreviewPlanCandidate internal constructor(
    private val renderer: DailyAggregateTypeScriptCandidatePlanner?,
    private val ids: DailyAggregateExportIdSource,
    private val wakeDateSummary: DailyAggregateTypeScriptCandidatePlanner? = null,
    private val wakeDateAggregate: DailyAggregateTypeScriptCandidatePlanner? = null,
    private val analyticalV7: TypeScriptDailyShadowHostFactory? = null,
    private val sparseV5: NativeTypeScriptSparseV5FramedPlanner? = null,
    private val capturedV5: CapturedV5PreviewCandidate? = null,
) {
    internal data class Selection(val plan: ExportArtifactPlan, val formats: List<ExportFormat>)

    internal fun supportsWakeDateRange(aggregate: Boolean): Boolean =
        if (aggregate) wakeDateAggregate != null else wakeDateSummary != null

    internal fun supportsCapturedV5Range(): Boolean = capturedV5 != null

    internal suspend fun selectCapturedV5(data: HealthData, settings: ExportSettings): Selection? {
        val candidate = capturedV5 ?: return null
        val context = currentCoroutineContext()
        context.ensureActive()
        val (scope, request) = QualifiedForegroundV5BoundShadow.claimPreview(data, settings, ids) ?: return null
        val plan = candidate.plan(scope, request)
        validatePlanShape(plan, request)
        context.ensureActive()
        return Selection(plan, request.formats)
    }

    internal suspend fun selectAnalyticalV7(
        data: HealthData,
        settings: ExportSettings,
        readDestination: (List<String>) -> Map<String, String?>?,
    ): ExportPreviewDay? = analyticalV7?.let {
        QualifiedAnalyticalV7FolderShadow.selectPreview(it, data, settings, readDestination)
    }

    internal suspend fun select(data: HealthData, settings: ExportSettings, wakeDateOnly: Boolean = false): Selection? {
        val context = currentCoroutineContext()
        context.ensureActive()
        val result = try {
            if (!wakeDateOnly && sparseV5 != null) {
                val claim = QualifiedForegroundSparseV5Shadow.claimPreview(data, settings, ids)
                if (claim != null) {
                    val (request, saved) = claim
                    val plan = sparseV5.planFrozenForeground(request, saved)
                    validatePlanShape(plan, request)
                    context.ensureActive()
                    return Selection(plan, request.formats)
                }
            }
            if (!wakeDateOnly) {
                selectCapturedV5(data, settings)?.let { return it }
            }
            val mixedRequest = wakeDateAggregate?.let {
                QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(data, settings, ids, aggregate = true)
            }
            val request: FrozenDailyAggregateExportRequest
            val plan: ExportArtifactPlan
            if (mixedRequest != null) {
                request = mixedRequest
                plan = wakeDateAggregate.plan(request)
            } else {
                val summaryRequest = wakeDateSummary?.let {
                    QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(data, settings, ids)
                }
                if (summaryRequest != null) {
                    request = summaryRequest
                    plan = wakeDateSummary.plan(request)
                } else {
                    if (wakeDateOnly) return null
                    val historical = renderer ?: return null
                    if (!QualifiedForegroundTypeScriptShadow.admitsStepPreviewCandidate(data, settings)) return null
                    // The unpinned request preserves the historical renderer handshake.
                    request = FrozenDailyAggregateExportRequest.capture(data, settings,
                        AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids.next())
                        .forFreshForegroundShadow()
                    plan = historical.plan(request)
                }
            }
            validatePlanShape(plan, request)
            Selection(plan, request.formats)
        } catch (error: Throwable) {
            if (error is CancellationException || error.isFatalExportEngineFailure()) throw error
            context.ensureActive()
            null
        }
        context.ensureActive()
        return result
    }
}
