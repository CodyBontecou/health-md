package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.ExportMode
import java.time.LocalDate

/** Build- and request-qualified evidence for a fresh manual API upload. */
internal object QualifiedForegroundApiTypeScriptShadow {
    fun isQualifiedBuild(
        debug: Boolean = BuildConfig.DEBUG,
        buildType: String = BuildConfig.BUILD_TYPE,
        configuredApiFrozenV4: String = BuildConfig.EXPORT_ENGINE_API_V1_FROZEN_V4,
    ): Boolean = debug && buildType == "debug" && configuredApiFrozenV4 == "shadow"

    fun productionObserver(
        context: Context,
        evidence: TypeScriptApiShadowEvidenceSink = TypeScriptApiShadowEvidenceSink { },
    ): APITypeScriptShadowObserver? = observer(
        enabled = isQualifiedBuild(),
        candidate = {
            val core = HealthMdCoreService()
            NativeTypeScriptApiShadowPlanner(
                registryProvider = { request ->
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
            )
        },
        evidence = evidence,
    )

    fun observer(
        enabled: Boolean,
        candidate: () -> APITypeScriptCandidatePlanner,
        evidence: TypeScriptApiShadowEvidenceSink = TypeScriptApiShadowEvidenceSink { },
    ): APITypeScriptShadowObserver? {
        if (!enabled) return null
        val comparing = ComparingTypeScriptApiShadowObserver(
            candidate = { request -> candidate().plan(request) },
            evidenceSink = evidence,
        )
        return APITypeScriptShadowObserver { request, incumbent ->
            comparing.observe(withCandidateCaptureProfile(request), incumbent)
        }
    }

    private val activityOnly = DataTypeSelection().deselectAll().copy(activity = true)

    /** Check the original caller's selection before normalization removes duplicates or reorders dates. */
    fun admitsRequestedDates(dates: List<LocalDate>, settings: ExportSettings? = null): Boolean {
        val count = dates.size
        val supportedCount = count in 1..2 ||
            settings?.dataTypes == activityOnly && (count == 3 || count == 8)
        return supportedCount && dates.zipWithNext().all { (first, second) ->
            second.toEpochDay() - first.toEpochDay() == 1L
        }
    }

    /** Evaluated before the runner retains the incumbent plan for observation. */
    fun admits(request: FrozenAPIExportRequest): Boolean {
        val settings = request.settings
        val context = request.captureContext ?: return false
        val dates = request.requestedDates
        if (!admitsRequestedDates(dates, settings)) return false
        val day = dates.first()
        val records = request.records
        val record = records.firstOrNull() ?: return false
        val hasOnlySteps = isStepsOnly(record, day)
        val isDefaultSelection = settings.metricSelection == MetricSelectionState()
        val isQualifiedOutcome = when (dates.size) {
            1 -> {
                val isQualifiedBodySummary = record.date == day && isDefaultSelection && admitsFrozenV4BodySummary(record)
                records.size == 1 && request.failedDateDetails.isEmpty() && (hasOnlySteps || isQualifiedBodySummary)
            }
            2 -> isDefaultSelection && hasOnlySteps && when (records.size) {
                1 -> request.failedDateDetails.singleOrNull() == FailedDateDetail(dates.last(), ExportFailureReason.NO_HEALTH_DATA)
                2 -> request.failedDateDetails.isEmpty() && isStepsOnly(records.last(), dates.last())
                else -> false
            }
            3 -> admitsTypeScriptApiThreeDayInteriorFailure(request)
            else -> admitsTypeScriptApiEightDayDefaultSplit(request)
        }
        return request.mode == ExportEngineMode.shadow && request.profile == AndroidExportProfile.android_frozen_v4 &&
            request.envelopeVersion == 1 && request.suppliedPin == null && !settings.executionEngineAuthorityIsFrozen &&
            settings.executionProviderCaptureAuthority == null && !settings.executionProviderCaptureAuthorityIsFrozen &&
            settings.exportMode == ExportMode.COMPATIBILITY && settings.exportTarget == ExportTarget.API_ENDPOINT &&
            request.calendarTimeZone == "UTC" && context.zoneId.id == "UTC" &&
            context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            (context.exportProfileID == null || context.exportProfileID == request.profile.publicProfileId) &&
            request.maxDaysPerBatch == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS &&
            request.maxEncodedBytes == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES &&
            settings.includeMetadata && settings.groupByCategory &&
            settings.formatCustomization.forFrozenApiV4() == FormatCustomization() &&
            !settings.includeGranularData && settings.exportDetailSelection() == ExportDetailSelection() &&
            settings.metricSelection.isEnabled("steps") && isQualifiedOutcome
    }

    private fun isStepsOnly(record: HealthData, date: LocalDate): Boolean {
        val steps = record.activity.steps ?: return false
        return steps >= 0 && record == HealthData(date, activity = ActivityData(steps = steps))
    }

    private fun withCandidateCaptureProfile(request: FrozenAPIExportRequest): FrozenAPIExportRequest {
        val context = request.captureContext ?: return request
        if (context.exportProfileID != null) return request

        // Fresh historical capture supplies the clock and night policy. The API runner has
        // already resolved the v1 profile. Label only the candidate copy of that capture.
        return FrozenAPIExportRequest.capture(
            requestedDates = request.requestedDates,
            records = request.records,
            failedDateDetails = request.failedDateDetails,
            settings = request.settings.copy(
                executionSleepCaptureContext = context.copy(exportProfileID = request.profile.publicProfileId),
            ),
            mode = request.mode,
            ids = request.ids,
            calendarTimeZone = request.calendarTimeZone,
            exportedAt = request.exportedAt,
            maxDaysPerBatch = request.maxDaysPerBatch,
            maxEncodedBytes = request.maxEncodedBytes,
        )
    }
}
