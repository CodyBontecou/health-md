package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.ExportMode
import com.healthmd.testing.TestMode
import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/** Build- and request-qualified evidence for fresh manual API operations. */
internal object QualifiedForegroundApiTypeScriptShadow {
    fun isQualifiedBuild(
        debug: Boolean = BuildConfig.EXPORT_ENGINE_DEBUGGABLE,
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

    fun productionPreviewObserver(context: Context): APITypeScriptShadowObserver? = observer(
        enabled = isQualifiedBuild(),
        candidate = { packagedPreviewPlanner(context) },
    )

    fun productionSyntheticPreviewPlanner(context: Context): APITypeScriptCandidatePlanner? =
        if (canSelectSyntheticPreview()) packagedPreviewPlanner(context) else null

    internal fun canSelectSyntheticPreview(
        buildType: String = BuildConfig.BUILD_TYPE,
        configuredApiFrozenV4: String = BuildConfig.EXPORT_ENGINE_API_V1_FROZEN_V4,
        enabled: Boolean = BuildConfig.SYNTHETIC_FROZEN_V4_API_PREVIEW_SELECTION,
        syntheticLaunch: Boolean = TestMode.isActive,
    ): Boolean = buildType == "e2e" && configuredApiFrozenV4 == "shadow" && enabled && syntheticLaunch

    private fun packagedPreviewPlanner(context: Context): APITypeScriptCandidatePlanner = NativeTypeScriptApiShadowPlanner(
        registryProvider = { FrozenV4ApiPreviewRegistry.read(context) },
        hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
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
            settings?.dataTypes == activityOnly && count in 3..8
        return supportedCount && dates.zipWithNext().all { (first, second) ->
            second.toEpochDay() - first.toEpochDay() == 1L
        }
    }

    /** Evaluated before the runner retains the incumbent plan for observation. */
    fun admits(request: FrozenAPIExportRequest): Boolean {
        val settings = request.settings
        val dates = request.requestedDates
        if (!admitsFreshUtcApiRequest(request) || !admitsRequestedDates(dates, settings)) return false
        val day = dates.first()
        val records = request.records
        val record = records.firstOrNull() ?: return false
        val hasOnlySteps = isStepsOnly(record, day)
        val isDefaultSelection = settings.metricSelection == MetricSelectionState()
        return when (dates.size) {
            1 -> {
                val isQualifiedBodySummary = record.date == day && isDefaultSelection && admitsFrozenV4BodySummary(record)
                records.size == 1 && request.failedDateDetails.isEmpty() && (hasOnlySteps || isQualifiedBodySummary)
            }
            2 -> isDefaultSelection && hasOnlySteps && when (records.size) {
                1 -> request.failedDateDetails.singleOrNull() == FailedDateDetail(dates.last(), ExportFailureReason.NO_HEALTH_DATA)
                2 -> request.failedDateDetails.isEmpty() && isStepsOnly(records.last(), dates.last())
                else -> false
            }
            else -> admitsTypeScriptApiThreeDayInteriorFailure(request) ||
                admitsTypeScriptApiContiguousSuccessfulDays(request)
        }
    }

    private fun admitsFreshUtcApiRequest(request: FrozenAPIExportRequest): Boolean {
        val settings = request.settings
        val context = request.captureContext ?: return false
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
            settings.metricSelection.isEnabled("steps")
    }

    private val berlinSleepDetail = ExportDetailSelection(
        sleepSessions = true, sleepStages = true, sleepSessionList = true,
    )
    private val berlinSleepDetailOverride = mapOf("sleep" to "detailed")

    /** Manual foreground summary comparison against the incumbent Kotlin API body. */
    internal fun admitsFreshManualBerlinSummary(
        callerSettings: ExportSettings,
        request: FrozenAPIExportRequest,
    ): Boolean = request.settings.detailOverrides.isEmpty() &&
        request.settings.captureDetailSelection() == ExportDetailSelection() &&
        admitsFreshManualBerlinSleep(callerSettings, request)

    /** The separately qualified explicit detailed sleep projection. */
    internal fun admitsFreshManualBerlinDetail(
        callerSettings: ExportSettings,
        request: FrozenAPIExportRequest,
    ): Boolean {
        val settings = request.settings
        if (callerSettings.detailOverrides != berlinSleepDetailOverride ||
            settings.detailOverrides != berlinSleepDetailOverride ||
            settings.exportDetailSelection() != berlinSleepDetail ||
            settings.captureDetailSelection() != berlinSleepDetail ||
            !admitsFreshManualBerlinSleep(callerSettings, request)
        ) return false

        val record = request.records.single()
        val sleep = record.sleep
        if (sleep.sessions.size != 2) return false
        val (nap, night) = sleep.sessions
        val stage = sleep.stages.singleOrNull() ?: return false
        if (nap.startTime != sleep.sessionStart || night.endTime != sleep.sessionEnd ||
            nap.startTime >= nap.endTime || nap.endTime > night.startTime ||
            nap.endTime.toLocalDate() != record.date || night.startTime.toLocalDate() != record.date ||
            stage.startTime < night.startTime || stage.endTime > night.endTime || stage.startTime >= stage.endTime
        ) return false

        val rules = checkNotNull(request.captureContext).zoneId.rules
        fun agreesWithSource(local: LocalDateTime, exact: ExactSourceTimestamp?): Boolean {
            val offset = rules.getValidOffsets(local).singleOrNull() ?: return false
            return exact != null && exact.offset == offset.id &&
                exact.epochSecond == local.toEpochSecond(offset) && exact.nano == local.nano
        }
        return agreesWithSource(nap.startTime, nap.exactStartTime) && agreesWithSource(nap.endTime, nap.exactEndTime) &&
            agreesWithSource(night.startTime, night.exactStartTime) && agreesWithSource(night.endTime, night.exactEndTime) &&
            rules.getValidOffsets(stage.startTime).size == 1 && rules.getValidOffsets(stage.endTime).size == 1
    }

    private fun admitsFreshManualBerlinSleep(
        callerSettings: ExportSettings,
        request: FrozenAPIExportRequest,
    ): Boolean {
        val context = request.captureContext ?: return false
        val settings = request.settings
        if (callerSettings.executionSleepCaptureContext != null ||
            callerSettings.executionSleepCaptureAuthorityIsFrozen ||
            callerSettings.metricSelection != MetricSelectionState() ||
            settings.dataTypes != DataTypeSelection() ||
            request.mode != ExportEngineMode.shadow || request.profile != AndroidExportProfile.android_frozen_v4 ||
            request.envelopeVersion != 1 || request.suppliedPin != null || settings.executionEngineAuthorityIsFrozen ||
            settings.executionProviderCaptureAuthority != null || settings.executionProviderCaptureAuthorityIsFrozen ||
            settings.exportMode != ExportMode.COMPATIBILITY || settings.exportTarget != ExportTarget.API_ENDPOINT ||
            !settings.executionSleepCaptureAuthorityIsFrozen || context.zoneId.id != request.calendarTimeZone ||
            context.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || context.exportProfileID != null ||
            request.maxDaysPerBatch != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS ||
            request.maxEncodedBytes != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES ||
            !settings.includeMetadata || !settings.groupByCategory ||
            settings.formatCustomization.forFrozenApiV4() != FormatCustomization() ||
            settings.metricSelection != MetricSelectionState() ||
            !usesTypeScriptBerlinApiSleepProjection(request)
        ) return false

        val record = request.records.single()
        if (record != HealthData(record.date, sleep = record.sleep, heart = record.heart, vitals = record.vitals)) return false
        val start = record.sleep.sessionStart ?: return false
        val end = record.sleep.sessionEnd ?: return false
        return record.date.year in 2..9998 && start.toLocalDate() == record.date &&
            end.toLocalDate() == record.date.plusDays(1) && start < end &&
            context.zoneId.rules.getValidOffsets(start).size == 1 && context.zoneId.rules.getValidOffsets(end).size == 1
    }

    internal fun admitsPreview(
        callerDates: List<LocalDate>,
        callerSettings: ExportSettings,
        request: FrozenAPIExportRequest,
    ): Boolean =
        callerDates.size in 1..3 && callerDates == request.requestedDates &&
            admitsFreshPreviewCapture(callerSettings, request) && when (callerDates.size) {
                3 -> admitsTypeScriptApiThreeDayInteriorFailure(request)
                else -> request.failedDateDetails.isEmpty() && request.records.size == callerDates.size &&
                    request.records.zip(callerDates).all { (record, date) ->
                        (record.activity.steps ?: 0) > 0 && isStepsOnly(record, date)
                    }
            }

    private fun admitsFreshPreviewCapture(callerSettings: ExportSettings, request: FrozenAPIExportRequest): Boolean =
        hasFreshPreviewCapture(callerSettings, request) && admits(request)

    private fun hasFreshPreviewCapture(callerSettings: ExportSettings, request: FrozenAPIExportRequest): Boolean =
        callerSettings.executionSleepCaptureContext == null && !callerSettings.executionSleepCaptureAuthorityIsFrozen &&
            callerSettings.metricSelection == MetricSelectionState() &&
            callerSettings.metricSelection.effectiveNativeDetailMetricIds.isEmpty() &&
            request.captureContext?.exportProfileID == null

    /** Candidates use the shadow envelope while the operation retains its original authority. */
    internal fun capturedPreviewRequest(
        callerDates: List<LocalDate>, callerSettings: ExportSettings, request: FrozenAPIExportRequest,
        selectPreview: Boolean = false,
    ): FrozenAPIExportRequest? {
        if (request.mode == ExportEngineMode.rust || request.suppliedPin != null ||
            request.settings.executionEngineAuthorityIsFrozen || request.profile != AndroidExportProfile.android_frozen_v4) return null
        val diagnostic = if (request.mode == ExportEngineMode.shadow) request else FrozenAPIExportRequest.capture(
            requestedDates = request.requestedDates,
            records = request.records,
            failedDateDetails = request.failedDateDetails,
            settings = request.settings,
            mode = ExportEngineMode.shadow,
            ids = request.ids,
            calendarTimeZone = request.calendarTimeZone,
            exportedAt = request.exportedAt,
            maxDaysPerBatch = request.maxDaysPerBatch,
            maxEncodedBytes = request.maxEncodedBytes,
        )
        if (admitsPreview(callerDates, callerSettings, diagnostic)) return diagnostic
        if (!selectPreview) return null
        if (request.mode == ExportEngineMode.shadow && callerDates == request.requestedDates &&
            hasFreshPreviewCapture(callerSettings, request) && admitsFailureOnlyPreview(request)) return request
        if (callerDates.size == 1 && callerDates == diagnostic.requestedDates &&
            (admitsFreshManualBerlinSummary(callerSettings, diagnostic) ||
                admitsFreshManualBerlinDetail(callerSettings, diagnostic))) return diagnostic
        if (callerDates == diagnostic.requestedDates && admitsFreshPreviewCapture(callerSettings, diagnostic) &&
            admitsMixedCapturedPreview(diagnostic)) return diagnostic
        if (!admitsRequestedDates(callerDates, callerSettings) ||
            callerDates.takeLast(diagnostic.requestedDates.size) != diagnostic.requestedDates ||
            // The legacy display contract is a single body even when shadow would split the range.
            (request.mode == ExportEngineMode.legacy && diagnostic.requestedDates.size > diagnostic.maxDaysPerBatch)) return null
        return diagnostic.takeIf { admitsFreshPreviewCapture(callerSettings, it) && admitsTypeScriptApiContiguousSuccessfulDays(it) }
    }

    private fun admitsFailureOnlyPreview(request: FrozenAPIExportRequest): Boolean {
        val failure = request.failedDateDetails.singleOrNull() ?: return false
        // Preview can produce these reasons without an exception message or a captured record.
        return request.records.isEmpty() && request.requestedDates.singleOrNull() == failure.date &&
            request.settings.executionSleepCaptureAuthorityIsFrozen && admitsFreshUtcApiRequest(request) &&
            failure.errorDetails == null &&
            (failure.reason == ExportFailureReason.NO_HEALTH_DATA || failure.reason == ExportFailureReason.DEVICE_LOCKED)
    }

    private fun admitsMixedCapturedPreview(request: FrozenAPIExportRequest): Boolean {
        val record = request.records.singleOrNull() ?: return false
        return when (request.requestedDates.size) {
            1 -> admitsFrozenV4BodySummary(record)
            2 -> request.failedDateDetails.singleOrNull() ==
                FailedDateDetail(request.requestedDates.last(), ExportFailureReason.NO_HEALTH_DATA) &&
                (record.activity.steps ?: 0) > 0 && isStepsOnly(record, request.requestedDates.first())
            else -> false
        }
    }

    private fun isStepsOnly(record: HealthData, date: LocalDate): Boolean {
        val steps = record.activity.steps ?: return false
        return steps >= 0 && record == HealthData(date, activity = ActivityData(steps = steps))
    }

    internal fun withCandidateCaptureProfile(request: FrozenAPIExportRequest): FrozenAPIExportRequest {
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

/** Additional evidence only after one native scheduled API journal was actually created. */
internal object QualifiedScheduledApiTypeScriptShadow {
    private val activityOnly = DataTypeSelection().deselectAll().copy(activity = true)

    private fun isQualifiedBuild(): Boolean = QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild()

    fun freshWorker(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        snapshotJson: String,
        isFirstAttempt: Boolean,
    ): FreshWorker? {
        val pin = settings.executionEnginePin
        if (!isQualifiedBuild() || !isFirstAttempt || !operationId.startsWith("profile-api-") ||
            dates.size != 8 || dates.zipWithNext().any { (a, b) -> b.toEpochDay() - a.toEpochDay() != 1L } ||
            pin == null || !admitsPin(pin) || !admitsSettings(settings)) return null
        val accepted = AndroidExportSettingsSnapshotCodec.decodeScheduledOrNull(snapshotJson) ?: return null
        if (accepted.enginePin != pin || accepted.ianaTimeZone != "UTC") return null
        return FreshWorker(operationId, dates.toList(), pin, snapshotJson)
    }

    fun admitsNativeRequest(
        owner: FreshWorker,
        request: FrozenAPIExportRequest,
        operationId: String,
        snapshotJson: String?,
    ): Boolean {
        return owner.operationId == operationId && owner.snapshotJson == snapshotJson &&
            request.suppliedPin == owner.pin && request.requestedDates == owner.dates &&
            request.mode == ExportEngineMode.shadow && request.profile == AndroidExportProfile.android_frozen_v4 &&
            request.envelopeVersion == 1 && request.calendarTimeZone == "UTC" &&
            request.maxDaysPerBatch == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS &&
            request.maxEncodedBytes == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES &&
            admitsSettings(request.settings) && request.failedDateDetails.isEmpty() &&
            request.records.map { it.date } == owner.dates && request.records.all { record ->
                val steps = record.activity.steps
                steps != null && steps > 0 && record == HealthData(record.date, activity = ActivityData(steps = steps))
            }
    }

    // Only the runner calls this AFTER concrete CREATED returned, outside the native store lock.
    suspend fun withCreatedJournal(
        owner: FreshWorker,
        operationId: String,
        snapshotJson: String?,
        pinJson: String?,
        observe: suspend () -> Unit,
    ) {
        if (owner.operationId != operationId || owner.snapshotJson != snapshotJson ||
            pinJson != ExportEnginePinCodec.encodeCanonical(owner.pin)) return
        withContext(CreatedJournal(owner)) { observe() }
    }

    fun productionObserver(context: Context): APITypeScriptShadowObserver? = observer(
        enabled = isQualifiedBuild(),
        candidate = { _, registry -> NativeTypeScriptApiShadowPlanner(
            registryProvider = { registry }, hostFactory = nativeTypeScriptDailyShadowHostFactory(context),
        ) },
    )

    fun observer(
        enabled: Boolean,
        candidate: suspend (ExportEnginePin, CoreMetricRegistrySnapshot) -> APITypeScriptCandidatePlanner?,
        evidence: TypeScriptApiShadowEvidenceSink = TypeScriptApiShadowEvidenceSink { },
    ): APITypeScriptShadowObserver? {
        if (!enabled) return null
        return APITypeScriptShadowObserver { original, incumbent ->
            val created = currentCoroutineContext()[CreatedJournal] ?: return@APITypeScriptShadowObserver
            val owner = created.owner
            if (!admitsNativeRequest(owner, original, owner.operationId, owner.snapshotJson)) return@APITypeScriptShadowObserver
            currentCoroutineContext().ensureActive()
            val core = HealthMdCoreService()
            val ready = core.checkReadiness()
            if (!ready.isReady || ready.buildInfo.coreSourceRevision != owner.pin.coreSourceRevision) return@APITypeScriptShadowObserver
            val registry = core.getMetricRegistry(owner.pin.profile.coreProfile, owner.pin.registryVersion)
            if (ExportEnginePin.create(ExportEngineMode.shadow, owner.pin.profile, "UTC", ready, registry) != owner.pin) return@APITypeScriptShadowObserver
            currentCoroutineContext().ensureActive()
            val copy = FrozenAPIExportRequest.capture(original.requestedDates, original.records, original.failedDateDetails,
                original.settings.copy(executionEnginePin = null, executionEngineAuthorityIsFrozen = false,
                    executionSleepCaptureContext = checkNotNull(original.captureContext).copy(exportProfileID = original.profile.publicProfileId)),
                original.mode, original.ids, original.calendarTimeZone, original.exportedAt,
                original.maxDaysPerBatch, original.maxEncodedBytes)
            if (!admitsTypeScriptApiEightDayDefaultSplit(copy)) return@APITypeScriptShadowObserver
            val planner = candidate(owner.pin, registry) ?: return@APITypeScriptShadowObserver
            ComparingTypeScriptApiShadowObserver(planner, evidence).observe(copy, incumbent)
        }
    }

    fun admitsPin(pin: ExportEnginePin): Boolean = pin.engine == ExportEngineMode.shadow &&
        pin.profile == AndroidExportProfile.android_frozen_v4 && pin.ianaTimeZone == "UTC" &&
        pin.registrySha256 == HEALTHMD_CORE_REGISTRY_SHA256 &&
        pin.registryVersion == pin.profile.contractVersions.registry &&
        pin.semanticProfileRevision == ExportEnginePin.EXPECTED_SEMANTIC_PROFILE_REVISION &&
        pin.coreApiVersion == HealthMdCoreService.EXPECTED_CORE_API_VERSION &&
        pin.renderProfileRevision == HealthMdCoreService.EXPECTED_RENDER_PROFILE_REVISION && ExportEnginePinCodec.isStructurallyValid(pin)

    private fun admitsSettings(settings: ExportSettings): Boolean =
        settings.dataTypes == activityOnly && admitsBaseSettings(settings)

    fun admitsBaseSettings(settings: ExportSettings): Boolean =
        settings.executionEngineAuthorityIsFrozen && settings.executionSleepCaptureAuthorityIsFrozen &&
            settings.executionSleepCaptureContext?.zoneId?.id == "UTC" &&
            settings.executionSleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            settings.executionSleepCaptureContext?.exportProfileID == null &&
            settings.executionProviderCaptureAuthority == null && !settings.executionProviderCaptureAuthorityIsFrozen &&
            settings.exportMode == ExportMode.COMPATIBILITY && settings.exportTarget == ExportTarget.API_ENDPOINT &&
            settings.selectedExportFormats == setOf(ExportFormat.MARKDOWN) &&
            settings.includeMetadata && settings.groupByCategory && !settings.includeGranularData &&
            settings.exportDetailSelection() == ExportDetailSelection() && settings.metricSelection == MetricSelectionState() &&
            settings.formatCustomization.forFrozenApiV4() == FormatCustomization()

    class FreshWorker(
        val operationId: String,
        val dates: List<LocalDate>,
        val pin: ExportEnginePin,
        val snapshotJson: String,
    )
    private class CreatedJournal(val owner: FreshWorker) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<CreatedJournal>
    }
}
