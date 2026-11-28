package com.healthmd.domain.exportengine

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.testing.TestMode
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Read-only candidate for captured Folder previews. */
class FolderPreviewPlanCandidate internal constructor(
    private val renderer: DailyAggregateTypeScriptCandidatePlanner?,
    private val ids: DailyAggregateExportIdSource,
    private val wakeDateSummary: DailyAggregateTypeScriptCandidatePlanner? = null,
    private val wakeDateAggregate: DailyAggregateTypeScriptCandidatePlanner? = null,
    private val analyticalV7: TypeScriptDailyShadowHostFactory? = null,
    private val sparseV5: NativeTypeScriptSparseV5FramedPlanner? = null,
    private val capturedV5: CapturedV5PreviewCandidate? = null,
    private val requireSyntheticWakeDateCapture: Boolean = false,
    private val requireSyntheticV7Capture: Boolean = false,
) {
    internal companion object {
        fun canSelectSyntheticV5(
            buildType: String = BuildConfig.BUILD_TYPE,
            analyticalV5Shadow: Boolean = NativeTypeScriptSparseV5FramedPlanner.isEnabled(),
            enabled: Boolean = BuildConfig.SYNTHETIC_ANALYTICAL_V5_FOLDER_PREVIEW_SELECTION,
            syntheticLaunch: Boolean = TestMode.isActive && TestMode.healthAuthorized,
        ): Boolean = buildType == "e2e" && analyticalV5Shadow && enabled && syntheticLaunch

        fun productionSyntheticV5(context: Context): FolderPreviewPlanCandidate? =
            if (canSelectSyntheticV5()) FolderPreviewPlanCandidate(
                renderer = null,
                ids = DailyAggregateExportIdSource { DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()) },
                sparseV5 = NativeTypeScriptSparseV5FramedPlanner(nativeTypeScriptDailyShadowHostFactory(context)),
                capturedV5 = CapturedV5PreviewCandidate(context),
            ) else null

        fun canSelectSyntheticV6(
            buildType: String = BuildConfig.BUILD_TYPE,
            debuggable: Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE,
            enabled: Boolean = BuildConfig.SYNTHETIC_WAKE_DATE_V6_FOLDER_PREVIEW_SELECTION,
            syntheticLaunch: Boolean = TestMode.isActive && TestMode.healthAuthorized,
        ): Boolean = buildType == "e2e" && debuggable && enabled && syntheticLaunch

        fun productionSyntheticV6(context: Context): FolderPreviewPlanCandidate? {
            if (!canSelectSyntheticV6()) return null
            val planner = NativeTypeScriptV6PreviewPlanner(nativeTypeScriptDailyShadowHostFactory(context))
            return FolderPreviewPlanCandidate(
                renderer = null,
                ids = DailyAggregateExportIdSource {
                    DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString())
                },
                wakeDateSummary = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(planner),
                wakeDateAggregate = QualifiedWakeDateV6PreviewShadow.frozenAggregateCandidate(planner) {
                    WakeDateV6PreviewRegistry.read(context)
                },
                requireSyntheticWakeDateCapture = true,
            )
        }

        fun canSelectSyntheticV7(
            buildType: String = BuildConfig.BUILD_TYPE,
            debuggable: Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE,
            enabled: Boolean = BuildConfig.SYNTHETIC_ANALYTICAL_V7_FOLDER_PREVIEW_SELECTION,
            syntheticLaunch: Boolean = TestMode.isActive && TestMode.healthAuthorized,
        ): Boolean = buildType == "e2e" && debuggable && enabled && syntheticLaunch

        fun productionSyntheticV7(context: Context): FolderPreviewPlanCandidate? =
            if (canSelectSyntheticV7()) FolderPreviewPlanCandidate(
                renderer = null,
                ids = DailyAggregateExportIdSource { DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()) },
                analyticalV7 = QualifiedAnalyticalV7FolderShadow.hostFactory(context),
                requireSyntheticV7Capture = true,
            ) else null
    }

    internal data class Selection(val plan: ExportArtifactPlan, val formats: List<ExportFormat>)

    internal fun supportsWakeDateRange(aggregate: Boolean): Boolean =
        if (aggregate) wakeDateAggregate != null else wakeDateSummary != null

    internal fun supportsCapturedV5Range(): Boolean = capturedV5 != null || sparseV5 != null

    internal fun supportsAnalyticalV7Preview(): Boolean = analyticalV7 != null

    internal suspend fun selectCapturedV5(data: HealthData, settings: ExportSettings): Selection? {
        val context = currentCoroutineContext()
        context.ensureActive()
        if (sparseV5 != null) {
            val claim = QualifiedForegroundSparseV5Shadow.claimPreview(data, settings, ids)
            if (claim != null) {
                val (request, saved) = claim
                val plan = sparseV5.planFrozenForeground(request, saved)
                validatePlanShape(plan, request)
                context.ensureActive()
                return Selection(plan, request.formats)
            }
        }
        val candidate = capturedV5 ?: return null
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
        QualifiedAnalyticalV7FolderShadow.selectPreview(it, data, settings, requireSyntheticV7Capture, readDestination)
            ?.also { if (requireSyntheticV7Capture) Log.d("AnalyticalV7Preview", "candidate-selected") }
    }

    internal suspend fun select(data: HealthData, settings: ExportSettings, wakeDateOnly: Boolean = false): Selection? {
        val context = currentCoroutineContext()
        context.ensureActive()
        val result = try {
            if (!wakeDateOnly) {
                selectCapturedV5(data, settings)?.let { return it }
            }
            val mixedRequest = wakeDateAggregate?.let {
                QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(
                    data, settings, ids, aggregate = true, requireSyntheticCapture = requireSyntheticWakeDateCapture,
                )
            }
            val request: FrozenDailyAggregateExportRequest
            val plan: ExportArtifactPlan
            if (mixedRequest != null) {
                request = mixedRequest
                plan = wakeDateAggregate.plan(request)
            } else {
                val summaryRequest = wakeDateSummary?.let {
                    QualifiedWakeDateV6PreviewShadow.claimPreviewCandidate(
                        data, settings, ids, requireSyntheticCapture = requireSyntheticWakeDateCapture,
                    )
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
            if (requireSyntheticWakeDateCapture) Log.d("WakeDateV6Preview", "candidate-selected")
            Selection(plan, request.formats)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // Candidate failure can decline selection only while the preview request is active.
            context.ensureActive()
            null
        }
        context.ensureActive()
        return result
    }
}
