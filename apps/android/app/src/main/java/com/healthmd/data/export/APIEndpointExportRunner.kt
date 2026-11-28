package com.healthmd.data.export

import android.content.Context
import com.healthmd.data.health.isLikelyHealthConnectRateLimit
import com.healthmd.data.isHealthConnectRateLimit
import com.healthmd.domain.exportengine.APITypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.APITypeScriptShadowObserver
import com.healthmd.domain.exportengine.APIExportEnginePolicyResolver
import com.healthmd.domain.exportengine.APIExportIdSource
import com.healthmd.domain.exportengine.APIExportNativePlanBuilder
import com.healthmd.domain.exportengine.APIExportRustPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.DEFAULT_API_EXPORT_ID_SOURCE
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactMismatchDimension
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportCommitBarrier
import com.healthmd.domain.exportengine.ExportCommitState
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.exportengine.ExportEnginePinCompatibilityException
import com.healthmd.domain.exportengine.ExportEnginePolicyTarget
import com.healthmd.domain.exportengine.FrozenAPIExportRequest
import com.healthmd.domain.exportengine.HealthMdRustAPIExportPlanner
import com.healthmd.domain.exportengine.ProductionAPIExportNativePlanBuilder
import com.healthmd.domain.exportengine.ProfileScopedAPIExportEnginePolicyResolver
import com.healthmd.domain.exportengine.QualifiedForegroundApiTypeScriptShadow
import com.healthmd.domain.exportengine.QualifiedScheduledApiTypeScriptShadow
import com.healthmd.domain.exportengine.QualifiedScheduledMixedBodyApiComparison
import com.healthmd.domain.exportengine.ShadowComparisonDiagnostic
import com.healthmd.domain.exportengine.ShadowExportDiagnostic
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.exportengine.ShadowRustFailureCode
import com.healthmd.domain.exportengine.ShadowRustFailureDiagnostic
import com.healthmd.domain.exportengine.ExportArtifactPlanValidationException
import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.exportengine.apiArtifactPlanFromBodies
import com.healthmd.domain.exportengine.validateAPIPlan
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.ExportTarget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.healthmd.domain.model.SleepAttributionUnavailableException
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewSleepWindow
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportPreviewIssue
import com.healthmd.domain.model.ExportPreviewIssueKind
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import com.healthmd.testing.TestMode
import com.healthmd.testing.TestModeHealthFixtures
import dagger.hilt.android.qualifiers.ApplicationContext
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Collections
import javax.inject.Inject
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** One provider capture call for one requested owner date. */
interface APIExportCaptureSource {
    fun isBeforeFirstUnlock(): Boolean

    suspend fun authorizeExerciseRouteConsent(dates: List<LocalDate>, settings: ExportSettings) = Unit

    suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData
}

/** Production capture source contract for one immutable Android operation context. */
private interface OperationScopedAPIExportCaptureSource : APIExportCaptureSource {
    suspend fun forCaptureOperation(settings: ExportSettings): APIExportCaptureSource
    suspend fun resolveCaptureContext(zoneId: ZoneId): AndroidCaptureContext
    suspend fun authorizeExerciseRouteConsent(
        dates: List<LocalDate>,
        settings: ExportSettings,
        context: AndroidCaptureContext,
    )
    suspend fun capture(
        date: LocalDate,
        settings: ExportSettings,
        context: AndroidCaptureContext,
    ): HealthData
}

internal fun apiExportCaptureSource(healthRepository: HealthRepository): APIExportCaptureSource =
    HealthRepositoryAPIExportCaptureSource(healthRepository)

/** The opted-in e2e preview must not open the app's saved provider selection. */
private class SyntheticFrozenV4ApiPreviewCaptureSource(
    private val healthAuthorized: Boolean,
) : OperationScopedAPIExportCaptureSource {
    override suspend fun forCaptureOperation(settings: ExportSettings): APIExportCaptureSource {
        check(settings.executionProviderCaptureAuthority == null && !settings.executionProviderCaptureAuthorityIsFrozen) {
            "Synthetic API preview cannot restore saved provider authority"
        }
        return this
    }

    override suspend fun resolveCaptureContext(zoneId: ZoneId): AndroidCaptureContext =
        AndroidCaptureContext(zoneId, SleepDayAttribution.NIGHT_BEGINS)

    override fun isBeforeFirstUnlock(): Boolean = false

    override suspend fun authorizeExerciseRouteConsent(
        dates: List<LocalDate>, settings: ExportSettings, context: AndroidCaptureContext,
    ) = Unit

    override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData =
        error("Synthetic API preview requires a captured clock")

    override suspend fun capture(date: LocalDate, settings: ExportSettings, context: AndroidCaptureContext): HealthData {
        if (!healthAuthorized) return HealthData(date)
        return TestModeHealthFixtures.frozenV4ApiPreviewDay(date)
            .filtered(settings.effectiveDataTypeSelection())
            .filtered(settings.metricSelection, context)
    }
}

private class HealthRepositoryAPIExportCaptureSource(
    private val healthRepository: HealthRepository,
) : OperationScopedAPIExportCaptureSource {
    override suspend fun forCaptureOperation(settings: ExportSettings): APIExportCaptureSource =
        HealthRepositoryAPIExportCaptureSource(healthRepository.forCaptureOperation(settings))
    override fun isBeforeFirstUnlock(): Boolean = healthRepository.isBeforeFirstUnlock()

    override suspend fun authorizeExerciseRouteConsent(
        dates: List<LocalDate>,
        settings: ExportSettings,
        context: AndroidCaptureContext,
    ) {
        val effectiveSelection = settings.effectiveDataTypeSelection()
        if (effectiveSelection.workouts) {
            healthRepository.authorizeExerciseRouteConsent(
                dates = dates,
                dataTypes = effectiveSelection,
                includeGranularData = settings.shouldFetchGranularData(),
                detail = settings.captureDetailSelection(),
                zoneId = context.zoneId,
            )
        }
    }

    override suspend fun resolveCaptureContext(zoneId: ZoneId): AndroidCaptureContext =
        healthRepository.resolveCaptureContext(zoneId)

    override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData =
        error("Production API capture requires an operation-scoped context")

    override suspend fun capture(
        date: LocalDate,
        settings: ExportSettings,
        context: AndroidCaptureContext,
    ): HealthData {
        val effectiveSelection = settings.effectiveDataTypeSelection()
        return (healthRepository.fetchHealthDataRange(
            dates = listOf(date),
            dataTypes = effectiveSelection,
            includeGranularData = settings.shouldFetchGranularData(),
            detail = settings.captureDetailSelection(),
            zoneId = context.zoneId,
            sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
        ).firstOrNull() ?: HealthData(date))
            .filtered(effectiveSelection)
            .filtered(settings.metricSelection, context)
    }
}

class APIEndpointExportRunner private constructor(
    private val captureSource: APIExportCaptureSource,
    private val envelopeBuilder: APIExportEnvelopeBuilder,
    private val uploader: APIExportUploader,
    private val credentialStore: APIExportCredentialStore,
    private val policyResolver: APIExportEnginePolicyResolver,
    private val nativePlanner: APIExportNativePlanBuilder,
    private val rustPlanner: APIExportRustPlanner,
    private val diagnosticSink: ShadowExportDiagnosticSink,
    private val comparator: ExportArtifactPlanComparator,
    private val idSource: APIExportIdSource,
    private val clock: () -> Instant,
    private val zoneIdProvider: () -> ZoneId,
    private val maxDaysPerBatch: Int,
    private val maxEncodedBytes: ULong,
    private val nonLegacyUploadAttempts: Int,
    private val operationStore: APIExportOperationStore?,
    private val typeScriptShadowObserver: APITypeScriptShadowObserver? = null,
    private val foregroundTypeScriptShadowObserver: APITypeScriptShadowObserver? = null,
    private val scheduledTypeScriptShadowObserver: APITypeScriptShadowObserver? = null,
    private val scheduledMixedBodyComparison: QualifiedScheduledMixedBodyApiComparison? = null,
    private val capturedTypeScriptPreviewObserver: APITypeScriptShadowObserver? = null,
    private val capturedTypeScriptPreviewPlanner: () -> APITypeScriptCandidatePlanner? = { null },
    private val syntheticPreviewCaptureSource: (() -> APIExportCaptureSource)? = null,
) {
    /** Source-compatible constructor for focused tests and non-Dagger callers. */
    constructor(
        healthRepository: HealthRepository,
        envelopeBuilder: APIExportEnvelopeBuilder,
        @Suppress("UNUSED_PARAMETER") jsonExporter: JsonExporter,
        uploader: APIExportUploader,
        credentialStore: APIExportCredentialStore,
    ) : this(
        captureSource = apiExportCaptureSource(healthRepository),
        envelopeBuilder = envelopeBuilder,
        uploader = uploader,
        credentialStore = credentialStore,
        policyResolver = ProfileScopedAPIExportEnginePolicyResolver(),
        nativePlanner = ProductionAPIExportNativePlanBuilder(envelopeBuilder),
        rustPlanner = HealthMdRustAPIExportPlanner(),
        diagnosticSink = ShadowExportDiagnosticSink { },
        comparator = ExportArtifactPlanComparator(),
        idSource = DEFAULT_API_EXPORT_ID_SOURCE,
        clock = Instant::now,
        zoneIdProvider = ZoneId::systemDefault,
        maxDaysPerBatch = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS,
        maxEncodedBytes = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES,
        nonLegacyUploadAttempts = DEFAULT_NON_LEGACY_UPLOAD_ATTEMPTS,
        operationStore = null,
        typeScriptShadowObserver = null,
        syntheticPreviewCaptureSource = null,
    )

    private var nativeDetailService: RawSnapshotService? = null

    /** Production uses the app-private operation store and the build-qualified foreground seam. */
    @Inject
    internal constructor(
        healthRepository: HealthRepository,
        envelopeBuilder: APIExportEnvelopeBuilder,
        @Suppress("UNUSED_PARAMETER") jsonExporter: JsonExporter,
        uploader: APIExportUploader,
        credentialStore: APIExportCredentialStore,
        operationStore: FileAPIExportOperationStore,
        diagnosticSink: ShadowExportDiagnosticSink,
        rawSnapshotService: RawSnapshotService,
        @ApplicationContext context: Context,
    ) : this(
        captureSource = apiExportCaptureSource(healthRepository),
        envelopeBuilder = envelopeBuilder,
        uploader = uploader,
        credentialStore = credentialStore,
        policyResolver = ProfileScopedAPIExportEnginePolicyResolver(),
        nativePlanner = ProductionAPIExportNativePlanBuilder(envelopeBuilder),
        rustPlanner = HealthMdRustAPIExportPlanner(),
        diagnosticSink = diagnosticSink,
        comparator = ExportArtifactPlanComparator(),
        idSource = DEFAULT_API_EXPORT_ID_SOURCE,
        clock = Instant::now,
        zoneIdProvider = ZoneId::systemDefault,
        maxDaysPerBatch = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS,
        maxEncodedBytes = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES,
        nonLegacyUploadAttempts = DEFAULT_NON_LEGACY_UPLOAD_ATTEMPTS,
        operationStore = operationStore,
        foregroundTypeScriptShadowObserver = QualifiedForegroundApiTypeScriptShadow.productionObserver(context),
        scheduledTypeScriptShadowObserver = QualifiedScheduledApiTypeScriptShadow.productionObserver(context),
        scheduledMixedBodyComparison = QualifiedScheduledMixedBodyApiComparison.productionObserver(context),
        capturedTypeScriptPreviewObserver = QualifiedForegroundApiTypeScriptShadow.productionPreviewObserver(context),
        capturedTypeScriptPreviewPlanner = { QualifiedForegroundApiTypeScriptShadow.productionSyntheticPreviewPlanner(context) },
        syntheticPreviewCaptureSource = { SyntheticFrozenV4ApiPreviewCaptureSource(TestMode.healthAuthorized) },
    ) {
        nativeDetailService = rawSnapshotService
    }

    /** Focused JVM-test seam; credentials remain separate from every planner input. */
    internal constructor(
        captureSource: APIExportCaptureSource,
        envelopeBuilder: APIExportEnvelopeBuilder,
        uploader: APIExportUploader,
        credentialStore: APIExportCredentialStore,
        policyResolver: APIExportEnginePolicyResolver,
        nativePlanner: APIExportNativePlanBuilder,
        rustPlanner: APIExportRustPlanner,
        diagnosticSink: ShadowExportDiagnosticSink = ShadowExportDiagnosticSink { },
        comparator: ExportArtifactPlanComparator = ExportArtifactPlanComparator(),
        idSource: APIExportIdSource = DEFAULT_API_EXPORT_ID_SOURCE,
        clock: () -> Instant = Instant::now,
        zoneIdProvider: () -> ZoneId = ZoneId::systemDefault,
        maxDaysPerBatch: Int = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS,
        maxEncodedBytes: ULong = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES,
        nonLegacyUploadAttempts: Int = DEFAULT_NON_LEGACY_UPLOAD_ATTEMPTS,
        operationStore: APIExportOperationStore? = null,
        @Suppress("UNUSED_PARAMETER") testSeam: Unit = Unit,
        typeScriptShadowObserver: APITypeScriptShadowObserver? = null,
        foregroundTypeScriptShadowObserver: APITypeScriptShadowObserver? = null,
        scheduledTypeScriptShadowObserver: APITypeScriptShadowObserver? = null,
        scheduledMixedBodyComparison: QualifiedScheduledMixedBodyApiComparison? = null,
        capturedTypeScriptPreviewObserver: APITypeScriptShadowObserver? = null,
        capturedTypeScriptPreviewPlanner: APITypeScriptCandidatePlanner? = null,
    ) : this(
        captureSource = captureSource,
        envelopeBuilder = envelopeBuilder,
        uploader = uploader,
        credentialStore = credentialStore,
        policyResolver = policyResolver,
        nativePlanner = nativePlanner,
        rustPlanner = rustPlanner,
        diagnosticSink = diagnosticSink,
        comparator = comparator,
        idSource = idSource,
        clock = clock,
        zoneIdProvider = zoneIdProvider,
        maxDaysPerBatch = maxDaysPerBatch,
        maxEncodedBytes = maxEncodedBytes,
        nonLegacyUploadAttempts = nonLegacyUploadAttempts,
        operationStore = operationStore,
        typeScriptShadowObserver = typeScriptShadowObserver,
        foregroundTypeScriptShadowObserver = foregroundTypeScriptShadowObserver,
        scheduledTypeScriptShadowObserver = scheduledTypeScriptShadowObserver,
        scheduledMixedBodyComparison = scheduledMixedBodyComparison,
        capturedTypeScriptPreviewObserver = capturedTypeScriptPreviewObserver,
        capturedTypeScriptPreviewPlanner = { capturedTypeScriptPreviewPlanner },
    )

    /** Fresh compatibility upload from the manual Export action. */
    internal suspend fun exportForegroundDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult = exportDatesWithoutNativeDetails(
        dates = dates,
        settings = settings,
        onProgress = onProgress,
        foregroundObserver = foregroundTypeScriptShadowObserver?.takeIf {
            // The planner snapshot only keeps the ordinary metric selection.
            coroutineContext.allowsInteractiveRouteConsent() &&
                QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates, settings) &&
                settings.metricSelection.effectiveNativeDetailMetricIds.isEmpty()
        },
    ).withNativeMetricDetails(dates, settings, nativeDetailService, expectedDestinationFingerprint = null)

    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
        expectedDestinationFingerprint: String? = null,
        durableOperationId: String? = null,
        durableSettingsSnapshotJson: String? = null,
        requireExistingDurableOperation: Boolean = false,
    ): ExportResult = exportDatesWithoutNativeDetails(
        dates,
        settings,
        onProgress,
        expectedDestinationFingerprint,
        durableOperationId,
        durableSettingsSnapshotJson,
        requireExistingDurableOperation,
    ).withNativeMetricDetails(dates, settings, nativeDetailService, expectedDestinationFingerprint)

    internal suspend fun exportScheduledDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
        expectedDestinationFingerprint: String?,
        durableOperationId: String,
        snapshotJson: String,
        isFirstAttempt: Boolean,
        requireExistingDurableOperation: Boolean,
        owner: QualifiedScheduledApiTypeScriptShadow.FreshWorker?,
    ): ExportResult = exportDatesWithoutNativeDetails(
        dates = dates,
        settings = settings,
        onProgress = onProgress,
        expectedDestinationFingerprint = expectedDestinationFingerprint,
        durableOperationId = durableOperationId,
        durableSettingsSnapshotJson = snapshotJson,
        requireExistingDurableOperation = requireExistingDurableOperation,
        scheduledOwner = owner,
        freshScheduledComparison = isFirstAttempt && !requireExistingDurableOperation,
    ).withNativeMetricDetails(dates, settings, nativeDetailService, expectedDestinationFingerprint)

    private suspend fun exportDatesWithoutNativeDetails(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
        expectedDestinationFingerprint: String? = null,
        durableOperationId: String? = null,
        durableSettingsSnapshotJson: String? = null,
        requireExistingDurableOperation: Boolean = false,
        foregroundObserver: APITypeScriptShadowObserver? = null,
        scheduledOwner: QualifiedScheduledApiTypeScriptShadow.FreshWorker? = null,
        freshScheduledComparison: Boolean = false,
    ): ExportResult {
        val normalizedDates = dates.distinct().sorted()
        if (normalizedDates.isEmpty()) {
            return ExportResult(0, 0, target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT)
        }
        if (requireExistingDurableOperation && durableOperationId == null) return preparationFailure(normalizedDates)
        val frozenSettings = settings.frozenForAPIAction()
        if (frozenSettings.selectedExportFormats.isEmpty()) {
            return configurationFailure(normalizedDates, ExportFailureReason.UNKNOWN)
        }
        val endpoint = APIExportEndpoint.normalizedOrNull(frozenSettings.apiEndpointUrl)
            ?: return configurationFailure(normalizedDates, ExportFailureReason.INVALID_API_ENDPOINT)

        // Resolve exactly once, before the first provider call. A malformed/wrong-profile answer
        // fails closed to the byte-compatible legacy implementation.
        val resolvedMode = resolveModeOnce(normalizedDates, frozenSettings)
        val requestConfiguration = credentialStore.requestConfiguration(endpoint)?.frozenCopy()
            ?: return configurationFailure(normalizedDates, ExportFailureReason.INVALID_API_ENDPOINT)
        if (expectedDestinationFingerprint != null &&
            requestConfiguration.destinationFingerprint != expectedDestinationFingerprint
        ) {
            return configurationFailure(normalizedDates, ExportFailureReason.INVALID_API_ENDPOINT)
        }

        val enginePinJson = frozenSettings.executionEnginePin?.let(ExportEnginePinCodec::encodeCanonical)
        if (durableOperationId != null) {
            val store = operationStore ?: return preparationFailure(normalizedDates)
            val existing = try {
                store.load(durableOperationId)
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return preparationFailure(normalizedDates)
            }
            if (existing != null) {
                val unresolvedDates = existing.batches.drop(existing.acknowledgedBatchCount)
                    .flatMap { it.ownerDates }
                if ((existing.requestedDates != normalizedDates && unresolvedDates != normalizedDates) ||
                    existing.destinationFingerprint != requestConfiguration.destinationFingerprint ||
                    existing.mode != resolvedMode || existing.enginePinJson != enginePinJson ||
                    existing.settingsSnapshotJson != durableSettingsSnapshotJson
                ) {
                    return preparationFailure(normalizedDates)
                }
                return commitDurable(
                    operation = existing,
                    requestConfiguration = requestConfiguration,
                    invocationDates = normalizedDates,
                )
            }
            // Prepared-work retries never turn missing spool state into a new health capture.
            if (requireExistingDurableOperation) return preparationFailure(normalizedDates)
        }

        val snapshot = try {
            snapshotForCapture(frozenSettings, resolvedMode)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return preparationFailure(normalizedDates)
        }
        val operationSource = snapshot.source as? OperationScopedAPIExportCaptureSource
        val captureContext = snapshot.settings.executionSleepCaptureContext
        if (coroutineContext.allowsInteractiveRouteConsent() && !snapshot.source.isBeforeFirstUnlock()) {
            try {
                // Authorization sees the complete scope before owner dates are captured in their
                // canonical ascending order. Noninteractive capture sources intentionally no-op.
                if (operationSource != null && captureContext != null) {
                    operationSource.authorizeExerciseRouteConsent(normalizedDates, snapshot.settings, captureContext)
                } else {
                    snapshot.source.authorizeExerciseRouteConsent(normalizedDates, snapshot.settings)
                }
            } catch (_: CancellationException) {
                return cancelledResult(normalizedDates, emptyList())
            } catch (_: Exception) {
                // Consent is optional; preserve the established capture and failure behavior.
            }
        }
        val capture = captureDates(
            normalizedDates,
            snapshot.settings,
            ZoneId.of(snapshot.calendarTimeZone),
            onProgress,
            captureContext = captureContext,
            source = snapshot.source,
        )
        if (capture.wasCancelled) {
            return cancelledResult(normalizedDates, capture.failedDateDetails)
        }
        if (snapshot.mode == ExportEngineMode.legacy && capture.records.isEmpty()) {
            return noRecordResult(normalizedDates, capture.failedDateDetails)
        }

        val request = try {
            FrozenAPIExportRequest.capture(
                requestedDates = normalizedDates,
                records = capture.records,
                failedDateDetails = capture.failedDateDetails,
                settings = snapshot.settings,
                mode = snapshot.mode,
                ids = snapshot.ids,
                calendarTimeZone = snapshot.calendarTimeZone,
                exportedAt = snapshot.exportedAt,
                maxDaysPerBatch = maxDaysPerBatch,
                maxEncodedBytes = maxEncodedBytes,
            )
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return preparationFailure(normalizedDates)
        }
        val observer = foregroundObserver?.takeIf {
            QualifiedForegroundApiTypeScriptShadow.admits(request) ||
                QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinSummary(settings, request) ||
                QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinDetail(settings, request)
        } ?: typeScriptShadowObserver
        val scheduledObserver = scheduledTypeScriptShadowObserver?.takeIf {
            scheduledOwner != null && durableOperationId != null && !requireExistingDurableOperation &&
                operationStore is FileAPIExportOperationStore &&
                QualifiedScheduledApiTypeScriptShadow.admitsNativeRequest(
                    scheduledOwner, request, durableOperationId, durableSettingsSnapshotJson,
                )
        }
        val mixedBody = scheduledMixedBodyComparison?.takeIf {
            freshScheduledComparison && durableOperationId != null &&
                operationStore is FileAPIExportOperationStore &&
                QualifiedScheduledMixedBodyApiComparison.admits(
                    request, durableOperationId, durableSettingsSnapshotJson, endpoint,
                )
        }
        val prepared = prepare(request, retainForObserver = observer != null || scheduledObserver != null || mixedBody != null)
            ?: return preparationFailure(normalizedDates)
        val validated = try {
            validatePreparedPlan(prepared, request)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return preparationFailure(normalizedDates)
        }

        observePreparedPlanSafely(request, prepared, observer)
        if (durableOperationId != null) {
            val store = operationStore ?: return preparationFailure(normalizedDates)
            var created: APIExportCreationDisposition? = null
            val durable = try {
                DurableAPIExportOperation(
                    operationId = durableOperationId,
                    destinationFingerprint = requestConfiguration.destinationFingerprint,
                    mode = validated.mode,
                    enginePinJson = snapshot.settings.executionEnginePin?.let(ExportEnginePinCodec::encodeCanonical),
                    settingsSnapshotJson = durableSettingsSnapshotJson,
                    requestedDates = normalizedDates,
                    recordDates = capture.records.mapTo(linkedSetOf(), HealthData::date),
                    captureFailures = capture.failedDateDetails,
                    batches = validated.scopedBodies.mapIndexed { index, (body, ownerDates) ->
                        DurableAPIExportBatch(
                            index = index,
                            relativePath = body.relativePath,
                            ownerDates = ownerDates,
                            bytes = body.bytes,
                        )
                    },
                ).also {
                    if (store is FileAPIExportOperationStore && (
                            (scheduledObserver != null && prepared.nativeShadowMatched) ||
                                (mixedBody != null && prepared.hasBodyByteMismatch))) {
                        created = store.createWithDisposition(it)
                    } else {
                        store.create(it)
                    }
                }
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return preparationFailure(normalizedDates)
            }
            val compareBeforeFirstPost: (suspend () -> Unit)? = when {
                created != APIExportCreationDisposition.CREATED -> null
                scheduledObserver != null && scheduledOwner != null -> suspend {
                    QualifiedScheduledApiTypeScriptShadow.withCreatedJournal(
                        scheduledOwner, durableOperationId, durableSettingsSnapshotJson, durable.enginePinJson,
                    ) {
                        observePreparedPlanSafely(request, prepared, scheduledObserver)
                    }
                }
                mixedBody != null && prepared.hasBodyByteMismatch -> suspend {
                    observePreparedPlanSafely(request, prepared, APITypeScriptShadowObserver(mixedBody::observe))
                }
                else -> null
            }
            return commitDurable(durable, requestConfiguration, normalizedDates, compareBeforeFirstPost)
        }

        return commit(
            prepared = validated,
            requestConfiguration = requestConfiguration,
            requestedDates = normalizedDates,
            records = capture.records,
            failedDateDetails = capture.failedDateDetails,
        )
    }

    /** Deletes a fully acknowledged journal only after pending-state reconciliation succeeds. */
    suspend fun discardCompletedDurableOperation(operationId: String) {
        val store = operationStore ?: return
        try {
            val operation = store.load(operationId) ?: return
            if (operation.acknowledgedBatchCount == operation.batches.size) {
                store.delete(operationId)
            }
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            // Cleanup is post-reconciliation. Retaining a completed journal is safer than turning a
            // successful delivery into a new pending operation; a later cleanup may retry deletion.
        }
    }

    suspend fun previewDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        maxPreviewDays: Int = ExportOrchestrator.MAX_PREVIEW_DAYS,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportPreview {
        // Test mode is launch-scoped. Hold the selection for the whole captured preview.
        val previewPlanner = capturedTypeScriptPreviewPlanner()
        val previewSource = if (previewPlanner != null) syntheticPreviewCaptureSource?.invoke() ?: captureSource else captureSource
        val callerDates = dates.toList()
        val normalizedDates = callerDates.distinct().sortedDescending()
        val previewCandidates = normalizedDates.take(ExportOrchestrator.MAX_PREVIEW_FETCH_ATTEMPTS)
        if (previewCandidates.isEmpty()) {
            return ExportPreview(0, 0, false, emptyList())
        }
        val frozenSettings = settings.frozenForAPIAction()
        // Preview resolves the same authority before capture but intentionally never snapshots
        // credentials and never calls the uploader.
        val mode = resolveModeOnce(previewCandidates.sorted(), frozenSettings)
        val snapshot = try {
            snapshotForCapture(frozenSettings, mode, previewSource)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return preparationFailurePreview(normalizedDates, previewCandidates.first())
        }
        val capture = captureDates(
            dates = previewCandidates,
            settings = snapshot.settings,
            zoneId = ZoneId.of(snapshot.calendarTimeZone),
            onProgress = onProgress,
            stopAfterRecordCount = maxPreviewDays.coerceAtLeast(1),
            captureContext = snapshot.settings.executionSleepCaptureContext,
            source = snapshot.source,
        )
        coroutineContext.ensureActive()
        val attemptedDates = capture.attemptedDates.sorted()
        val sleepWindow = ExportPreviewSleepWindow.capture(normalizedDates, snapshot.settings,
            snapshot.settings.executionSleepCaptureContext)
        if (attemptedDates.isEmpty()) {
            return ExportPreview(
                requestedDateCount = normalizedDates.size,
                previewedDateCount = 0,
                isTruncated = normalizedDates.isNotEmpty(),
                days = emptyList(),
                sleepWindow = sleepWindow,
            )
        }
        if (snapshot.mode == ExportEngineMode.legacy && capture.records.isEmpty()) {
            return ExportPreview(
                requestedDateCount = normalizedDates.size,
                previewedDateCount = 0,
                isTruncated = normalizedDates.size > capture.attemptedDates.size,
                days = capture.failedDateDetails
                    .filter { it.reason != ExportFailureReason.NO_HEALTH_DATA }
                    .map { ExportPreviewDay(it.date, failureReason = it.reason) },
                sleepWindow = sleepWindow,
            )
        }
        val request = try {
            FrozenAPIExportRequest.capture(
                requestedDates = attemptedDates,
                records = capture.records.sortedBy(HealthData::date),
                failedDateDetails = capture.failedDateDetails.sortedBy(FailedDateDetail::date),
                settings = snapshot.settings,
                mode = snapshot.mode,
                ids = snapshot.ids,
                calendarTimeZone = snapshot.calendarTimeZone,
                exportedAt = snapshot.exportedAt,
                maxDaysPerBatch = maxDaysPerBatch,
                maxEncodedBytes = maxEncodedBytes,
            )
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return preparationFailurePreview(normalizedDates, attemptedDates.first())
        }
        val capturedRequest = if (capturedTypeScriptPreviewObserver != null || previewPlanner != null) {
            QualifiedForegroundApiTypeScriptShadow.capturedPreviewRequest(
                callerDates, frozenSettings, request, selectPreview = previewPlanner != null,
            )
        } else null
        val selectionAttempted = capturedRequest != null && previewPlanner != null
        val selected = if (capturedRequest != null && previewPlanner != null) {
            selectCapturedPreview(request.mode, capturedRequest, previewPlanner)
        } else null
        val validated = selected ?: prepareIncumbentPreview(
            callerDates, frozenSettings, request, capturedRequest, selectionAttempted,
        ) ?: return preparationFailurePreview(normalizedDates, attemptedDates.first())
        val days = validated.scopedBodies.map { (body, bodyDates) ->
            ExportPreviewDay(
                date = bodyDates.first(),
                files = listOf(
                    ExportPreviewFile(
                        format = ExportFormat.JSON,
                        relativePath = body.relativePath,
                        byteCount = body.bytes.size,
                        content = body.bytes.decodeToString(),
                    ),
                ),
                requestedDates = bodyDates,
            )
        }
        return ExportPreview(
            requestedDateCount = normalizedDates.size,
            previewedDateCount = capture.records.size,
            isTruncated = normalizedDates.size > capture.attemptedDates.size,
            days = days,
            sleepWindow = sleepWindow,
        )
    }

    private suspend fun selectCapturedPreview(
        incumbentMode: ExportEngineMode,
        request: FrozenAPIExportRequest,
        candidate: APITypeScriptCandidatePlanner,
    ): ValidatedPreparedAPIPlan? {
        coroutineContext.ensureActive()
        return try {
            val plan = candidate.plan(QualifiedForegroundApiTypeScriptShadow.withCandidateCaptureProfile(request))
            validateAPIPlan(plan, request)
            val prepared = if (incumbentMode == ExportEngineMode.legacy) {
                PreparedAPIPlan(ExportEngineMode.shadow, listOf(PreparedAPIBody("POST/api-v1.json", plan.items.single().content)))
            } else PreparedAPIPlan.fromArtifactPlan(ExportEngineMode.shadow, plan)
            val validated = validatePreparedPlan(prepared, request)
            // Qualified previews fit within the byte cap, so the default day cap determines the split.
            require(validated.scopedBodies.map { (_, dates) -> dates } == request.requestedDates.chunked(request.maxDaysPerBatch))
            coroutineContext.ensureActive()
            validated
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // A candidate-local failure returns the original captures to the incumbent path.
            coroutineContext.ensureActive()
            null
        }
    }

    private suspend fun prepareIncumbentPreview(
        callerDates: List<LocalDate>,
        callerSettings: ExportSettings,
        request: FrozenAPIExportRequest,
        capturedRequest: FrozenAPIExportRequest?,
        selectionAttempted: Boolean,
    ): ValidatedPreparedAPIPlan? {
        val capturedObserver = capturedTypeScriptPreviewObserver?.takeUnless { selectionAttempted }
        val previewObserver = foregroundTypeScriptShadowObserver?.takeIf {
            !selectionAttempted && (capturedObserver == null || capturedRequest == null) &&
                QualifiedForegroundApiTypeScriptShadow.admitsPreview(callerDates, callerSettings, request)
        }
        val observer = typeScriptShadowObserver?.takeUnless { selectionAttempted }
        val prepared = prepare(request, retainForObserver = previewObserver != null || observer != null) ?: return null
        val validated = try {
            validatePreparedPlan(prepared, request)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return null
        }
        if (capturedObserver != null && capturedRequest != null) {
            observeCapturedPreviewSafely(capturedRequest, prepared, capturedObserver)
        } else {
            observePreparedPlanSafely(request, prepared,
                previewObserver?.takeIf { prepared.freshPreviewIncumbentsMatch } ?: observer)
        }
        return validated
    }

    private suspend fun snapshotForCapture(
        settings: ExportSettings, historicalMode: ExportEngineMode, inputSource: APIExportCaptureSource = captureSource,
    ): OperationSnapshot {
        val zone = ZoneId.of(operationCalendarZone(settings))
        val context = resolveOperationCaptureContext(settings, zone, inputSource)
        val scopedSource = inputSource as? OperationScopedAPIExportCaptureSource
        check(scopedSource != null || (settings.executionProviderCaptureAuthority == null &&
            !settings.executionProviderCaptureAuthorityIsFrozen)) { "This source cannot restore accepted provider authority" }
        val source = scopedSource?.forCaptureOperation(settings) ?: inputSource
        var captured = if (context == null) settings else settings.copy(
            executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
        val wakeDate = context?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS
        if (wakeDate) {
            val pin = captured.executionEnginePin ?: if (captured.executionEngineAuthorityIsFrozen) null else
                withContext(Dispatchers.Default) {
                    ExportEnginePinPlanner().forScheduledExport(captured, ExportTarget.API_ENDPOINT, zone)
                }
            require(pin != null && pin.profile == AndroidExportProfile.android_sleep_v6 &&
                pin.engine == ExportEngineMode.rust && pin.ianaTimeZone == requireNotNull(context).zoneId.id &&
                ExportEnginePinCodec.isStructurallyValid(pin)) { "API successor renderer authority is unavailable" }
            captured = captured.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
        } else {
            require(captured.executionEnginePin?.profile != AndroidExportProfile.android_sleep_v6) {
                "API capture and renderer authority disagree"
            }
        }
        return OperationSnapshot(mode = if (wakeDate) ExportEngineMode.rust else historicalMode,
            settings = captured, calendarTimeZone = context?.zoneId?.id ?: zone.id,
            exportedAt = clock(), ids = idSource.next(), source = source)
    }

    private fun resolveModeOnce(
        dates: List<LocalDate>,
        settings: ExportSettings,
    ): ExportEngineMode {
        settings.executionEnginePin?.let { pin ->
            // Persisted authority never inherits a current rollout default. Structural/profile
            // incompatibility fails during precommit validation rather than downgrading authority.
            return pin.engine
        }
        if (settings.executionEngineAuthorityIsFrozen) {
            return ExportEngineMode.legacy
        }
        val policy = try {
            policyResolver.resolve()
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return ExportEngineMode.legacy
        }
        if (
            policy.profile != AndroidExportProfile.android_frozen_v4 ||
            policy.target != ExportEnginePolicyTarget.API_V1_FROZEN_V4
        ) {
            return ExportEngineMode.legacy
        }
        if (policy.mode != ExportEngineMode.legacy && !dates.areContiguous()) {
            // Render-input v1 describes one closed date range. Sparse history retries stay wholly
            // legacy rather than inventing outcomes for dates the user did not request.
            return ExportEngineMode.legacy
        }
        return policy.mode
    }

    private fun operationCalendarZone(settings: ExportSettings): String =
        settings.executionSleepCaptureContext?.zoneId?.id
            ?: settings.executionEnginePin?.ianaTimeZone
            ?: zoneIdProvider().id

    private suspend fun resolveOperationCaptureContext(settings: ExportSettings, zoneId: ZoneId,
        source: APIExportCaptureSource): AndroidCaptureContext? =
        if (settings.executionSleepCaptureAuthorityIsFrozen || settings.executionSleepCaptureContext != null) {
            AndroidCaptureContext.recovered(settings.executionSleepCaptureContext)
        } else {
            (source as? OperationScopedAPIExportCaptureSource)?.resolveCaptureContext(zoneId)
                ?.also { it.requireShippedProfile() }
        }

    private suspend fun captureDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        zoneId: ZoneId,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
        stopAfterRecordCount: Int? = null,
        captureContext: AndroidCaptureContext? = null,
        source: APIExportCaptureSource,
    ): CaptureResult {
        val operationSource = source as? OperationScopedAPIExportCaptureSource
        val resolvedCaptureContext = try {
            (captureContext ?: resolveOperationCaptureContext(settings, zoneId, source))?.also { it.requireShippedProfile() }
        } catch (error: SleepAttributionUnavailableException) {
            return CaptureResult(emptyList(), dates.map { FailedDateDetail(it, ExportFailureReason.UNKNOWN, error.message) }, dates, wasCancelled = false)
        }
        val records = mutableListOf<HealthData>()
        val failures = mutableListOf<FailedDateDetail>()
        val attempted = mutableListOf<LocalDate>()
        for ((index, date) in dates.withIndex()) {
            if (stopAfterRecordCount != null && records.size >= stopAfterRecordCount) break
            try {
                coroutineContext.ensureActive()
            } catch (_: CancellationException) {
                return CaptureResult(records, failures, attempted, wasCancelled = true)
            }
            attempted += date
            onProgress?.invoke(index + 1, dates.size, date.toString())
            if (source.isBeforeFirstUnlock()) {
                failures += FailedDateDetail(date, ExportFailureReason.DEVICE_LOCKED)
                continue
            }
            try {
                val record = if (operationSource != null && resolvedCaptureContext != null) {
                    operationSource.capture(date, settings, resolvedCaptureContext)
                } else {
                    source.capture(date, settings)
                }
                if (record.date != date) {
                    failures += FailedDateDetail(date, ExportFailureReason.UNKNOWN)
                } else if (record.hasAnyData) {
                    records += record
                } else {
                    failures += FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA)
                }
            } catch (_: CancellationException) {
                return CaptureResult(records, failures, attempted, wasCancelled = true)
            } catch (error: SecurityException) {
                failures += FailedDateDetail(date, classifySecurityException(error), error.message)
            } catch (error: Exception) {
                failures += FailedDateDetail(date, classifyException(error), error.message)
            }
        }
        return CaptureResult(
            records = records.sortedBy(HealthData::date),
            failedDateDetails = failures.sortedBy(FailedDateDetail::date),
            attemptedDates = attempted,
            wasCancelled = false,
        )
    }

    private suspend fun observePreparedPlanSafely(
        request: FrozenAPIExportRequest,
        prepared: PreparedAPIPlan,
        observer: APITypeScriptShadowObserver? = typeScriptShadowObserver,
    ) {
        if (observer == null) return
        val incumbent = prepared.observerPlan ?: return
        observePlanSafely(request, incumbent, observer)
    }

    private suspend fun observeCapturedPreviewSafely(
        request: FrozenAPIExportRequest, prepared: PreparedAPIPlan, observer: APITypeScriptShadowObserver,
    ) {
        val incumbent = try {
            // Bind the bytes already selected and validated for display to the diagnostic request IDs.
            apiArtifactPlanFromBodies(request, prepared.bodies.map { it.bytes })
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return
        }
        observePlanSafely(request, incumbent, observer)
    }

    private suspend fun observePlanSafely(
        request: FrozenAPIExportRequest, incumbent: ExportArtifactPlan, observer: APITypeScriptShadowObserver,
    ) {
        coroutineContext.ensureActive()
        try {
            observer.observe(request, incumbent)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // A diagnostic child's CancellationException cannot cancel a still-active operation.
            coroutineContext.ensureActive()
        }
        coroutineContext.ensureActive()
    }

    private suspend fun prepare(
        request: FrozenAPIExportRequest,
        retainForObserver: Boolean = typeScriptShadowObserver != null,
    ): PreparedAPIPlan? {
        if (request.mode == ExportEngineMode.legacy) {
            val payload = try {
                envelopeBuilder.build(
                    records = request.records,
                    failedDateDetails = request.failedDateDetails,
                    settings = request.settings,
                    dateRangeStart = request.dateRangeStart,
                    dateRangeEnd = request.dateRangeEnd,
                    exportedAt = request.exportedAt,
                    calendarTimeZone = request.calendarTimeZone,
                )
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return null
            }
            return PreparedAPIPlan(
                mode = ExportEngineMode.legacy,
                bodies = listOf(PreparedAPIBody("POST/api-v1.json", payload.encodeToByteArray())),
            )
        }

        val nativePlan = if (request.mode == ExportEngineMode.shadow) {
            try {
                nativePlanner.plan(request).also { validateAPIPlan(it, request) }
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return null
            }
        } else {
            null
        }
        val rust = try {
            rustPlanner.plan(request).also { result ->
                if (result.pin.engine != request.mode ||
                    result.pin.profile != request.profile
                ) {
                    throw ExportArtifactPlanValidationException(
                        com.healthmd.domain.exportengine.ExportArtifactPlanValidationIssue.PROFILE,
                    )
                }
                validateAPIPlan(result.plan, request)
            }
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            if (request.mode == ExportEngineMode.shadow) {
                emitSafely(
                    ShadowRustFailureDiagnostic(
                        profile = request.profile,
                        semanticProfileRevision = ExportEnginePin.EXPECTED_SEMANTIC_PROFILE_REVISION,
                        renderProfileRevision = HealthMdCoreServiceRevision.renderProfileRevision,
                        code = error.toShadowFailureCode(),
                    ),
                )
                return PreparedAPIPlan.fromArtifactPlan(
                    ExportEngineMode.shadow,
                    checkNotNull(nativePlan) { "shadow native API plan was not captured" },
                    retainForObserver = retainForObserver,
                )
            }
            // Rust authority fails closed before any HTTP side effect. There is no legacy fallback.
            return null
        }

        return when (request.mode) {
            ExportEngineMode.legacy -> null
            ExportEngineMode.rust -> PreparedAPIPlan.fromArtifactPlan(
                request.mode, rust.plan, retainForObserver = retainForObserver,
            )
            ExportEngineMode.shadow -> {
                val shadowNativePlan = checkNotNull(nativePlan) {
                    "shadow native API plan was not captured"
                }
                val comparison = comparator.compare(shadowNativePlan, rust.plan)
                emitSafely(
                    ShadowComparisonDiagnostic(
                        profile = request.profile,
                        semanticProfileRevision = rust.pin.semanticProfileRevision,
                        renderProfileRevision = rust.pin.renderProfileRevision,
                        comparison = comparison,
                    ),
                )
                PreparedAPIPlan.fromArtifactPlan(
                    request.mode, shadowNativePlan, retainForObserver = retainForObserver,
                    nativeShadowMatched = comparison.matches && rust.pin == request.suppliedPin,
                    hasBodyByteMismatch = rust.pin == request.suppliedPin && comparison.dimensions == setOf(
                        ExportArtifactMismatchDimension.ARTIFACT_ID, ExportArtifactMismatchDimension.BYTE_LENGTH,
                        ExportArtifactMismatchDimension.SHA256, ExportArtifactMismatchDimension.BYTES,
                    ),
                    freshPreviewIncumbentsMatch = comparison.matches && request.suppliedPin == null &&
                        rust.pin.ianaTimeZone == request.calendarTimeZone,
                )
            }
        }
    }

    private suspend fun commitDurable(
        operation: DurableAPIExportOperation,
        requestConfiguration: APIExportRequestConfiguration,
        invocationDates: List<LocalDate>,
        beforeFirstPost: (suspend () -> Unit)? = null,
    ): ExportResult {
        val store = operationStore ?: return preparationFailure(operation.requestedDates)
        var frontier = operation.acknowledgedBatchCount
        var lastStatusCode: Int? = null
        try {
            // Cancellation after native creation preserves this journal ID and frontier.
            beforeFirstPost?.invoke()
            while (frontier < operation.batches.size) {
                coroutineContext.ensureActive()
                val batch = operation.batches[frontier]
                val attempts = if (operation.mode == ExportEngineMode.legacy) {
                    1
                } else {
                    nonLegacyUploadAttempts.coerceAtLeast(1)
                }
                val upload = uploadPreparedBody(
                    body = PreparedAPIBody(batch.relativePath, batch.bytes),
                    requestConfiguration = requestConfiguration,
                    maxAttempts = attempts,
                )
                lastStatusCode = upload.statusCode
                // Acknowledgement is persisted before the next body. If the process dies after the
                // server response but before this commit, the exact same body is retransmitted;
                // arbitrary HTTP endpoints cannot provide stronger than at-least-once delivery.
                store.acknowledge(operation.operationId, frontier)
                frontier += 1
            }
            return durableResult(
                operation,
                frontier,
                invocationDates,
                lastStatusCode = lastStatusCode,
            )
        } catch (_: CancellationException) {
            return durableResult(
                operation = operation,
                frontier = frontier,
                invocationDates = invocationDates,
                unresolvedReason = ExportFailureReason.NETWORK_ERROR,
                unresolvedDetails = null,
                lastStatusCode = lastStatusCode,
                wasCancelled = true,
            )
        } catch (error: APIExportClientException) {
            val safeDetails = error.statusCode?.let { "HTTP $it" }
            return durableResult(
                operation = operation,
                frontier = frontier,
                invocationDates = invocationDates,
                unresolvedReason = error.failureReason,
                unresolvedDetails = safeDetails,
                lastStatusCode = error.statusCode,
            )
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            return durableResult(
                operation = operation,
                frontier = frontier,
                invocationDates = invocationDates,
                unresolvedReason = ExportFailureReason.NETWORK_ERROR,
                unresolvedDetails = null,
                lastStatusCode = lastStatusCode,
            )
        }
    }

    private fun durableResult(
        operation: DurableAPIExportOperation,
        frontier: Int,
        invocationDates: List<LocalDate>,
        unresolvedReason: ExportFailureReason = ExportFailureReason.NETWORK_ERROR,
        unresolvedDetails: String? = null,
        lastStatusCode: Int? = null,
        wasCancelled: Boolean = false,
    ): ExportResult {
        val invocationSet = invocationDates.toSet()
        val acknowledgedDates = operation.batches.take(frontier)
            .flatMapTo(linkedSetOf()) { it.ownerDates }
            .filterTo(linkedSetOf()) { it in invocationSet }
        val unresolvedDates = operation.batches.drop(frontier)
            .flatMapTo(linkedSetOf()) { it.ownerDates }
            .filterTo(linkedSetOf()) { it in invocationSet }
        val acknowledgedCaptureFailures = operation.captureFailures.filter {
            it.date in acknowledgedDates
        }.map { it.copy(errorDetails = null) }
        val unresolvedFailures = unresolvedDates.map {
            FailedDateDetail(it, unresolvedReason, unresolvedDetails)
        }
        return ExportResult(
            successCount = operation.recordDates.count { it in acknowledgedDates },
            totalCount = invocationDates.size,
            failedDateDetails = acknowledgedCaptureFailures + unresolvedFailures,
            wasCancelled = wasCancelled,
            target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
            httpStatusCode = lastStatusCode,
            retryOperationIds = unresolvedDates.associateWith { operation.operationId },
            freshCaptureRetryDates = acknowledgedCaptureFailures.mapTo(linkedSetOf()) { it.date },
            remainingDates = if (wasCancelled) {
                (unresolvedDates + acknowledgedCaptureFailures.map { it.date }).toSet()
            } else {
                emptySet()
            },
        )
    }

    private suspend fun commit(
        prepared: ValidatedPreparedAPIPlan,
        requestConfiguration: APIExportRequestConfiguration,
        requestedDates: List<LocalDate>,
        records: List<HealthData>,
        failedDateDetails: List<FailedDateDetail>,
    ): ExportResult {
        val barrier = ExportCommitBarrier()
        barrier.markMaterialized()
        var lastStatusCode: Int? = null
        try {
            coroutineContext.ensureActive()
            // Every body was rendered, validated, and defensively copied before this transition.
            barrier.markCommitting()
            for (body in prepared.bodies) {
                coroutineContext.ensureActive()
                val attempts = if (prepared.mode == ExportEngineMode.legacy) {
                    1
                } else {
                    nonLegacyUploadAttempts.coerceAtLeast(1)
                }
                val result = uploadPreparedBody(
                    body = body,
                    requestConfiguration = requestConfiguration,
                    maxAttempts = attempts,
                )
                lastStatusCode = result.statusCode
            }
            barrier.markCompleted()
            return ExportResult(
                successCount = records.size,
                totalCount = requestedDates.size,
                failedDateDetails = failedDateDetails.map { it.copy(errorDetails = null) },
                target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
                httpStatusCode = lastStatusCode,
            )
        } catch (_: CancellationException) {
            barrier.failIfOpen()
            return cancelledResult(requestedDates, failedDateDetails)
        } catch (error: APIExportClientException) {
            barrier.failIfOpen()
            val safeDetails = error.statusCode?.let { "HTTP $it" }
            return uploadFailure(
                requestedDates,
                error.failureReason,
                safeDetails,
                error.statusCode,
            )
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            barrier.failIfOpen()
            return uploadFailure(
                requestedDates,
                ExportFailureReason.NETWORK_ERROR,
                null,
            )
        }
    }

    private suspend fun uploadPreparedBody(
        body: PreparedAPIBody,
        requestConfiguration: APIExportRequestConfiguration,
        maxAttempts: Int,
    ): APIExportUploadResult {
        var attempt = 1
        while (true) {
            try {
                return uploader.upload(
                    endpointUrl = requestConfiguration.endpointUrl,
                    payload = body.bytes.decodeToString(),
                    authorizationHeader = requestConfiguration.authorizationHeader,
                    requestHeaders = requestConfiguration.requestHeaders,
                )
            } catch (error: APIExportClientException) {
                if (!error.retryable || attempt >= maxAttempts) throw error
                attempt += 1
                // Retry the same already-prepared immutable body; never invoke either planner.
            }
        }
    }

    /**
     * Validates the selected public envelopes once before preview, durable journal creation, or a
     * foreground POST can consume them. This is deliberately stricter than artifact-plan shape:
     * ranges must partition the exact captured scope and records/failures must represent every
     * captured outcome exactly once. It never logs payload-derived validation details.
     */
    private fun validatePreparedPlan(
        prepared: PreparedAPIPlan,
        request: FrozenAPIExportRequest,
    ): ValidatedPreparedAPIPlan {
        val expectedRecordDates = request.records.map(HealthData::date)
        val expectedFailures = request.failedDateDetails.associateBy(FailedDateDetail::date)
        val calendarZone = ZoneId.of(request.calendarTimeZone)
        var cursor = 0
        val scoped = prepared.bodies.map { body ->
            val bytes = body.bytes
            val content = bytes.decodeToString()
            require(content.encodeToByteArray().contentEquals(bytes)) {
                "API body is not canonical UTF-8"
            }
            val root = Json.parseToJsonElement(content).jsonObject
            require(root.getValue("schema").jsonPrimitive.content == APIExportEnvelopeBuilder.API_EXPORT_SCHEMA)
            require(
                root.getValue("schema_version").jsonPrimitive.int ==
                    request.envelopeVersion,
            )
            require(root.getValue("daily_record_schema").jsonPrimitive.content == HealthMdExportSchema.IDENTIFIER)
            require(
                root.getValue("daily_record_schema_version").jsonPrimitive.int ==
                    request.profile.publicSchemaVersion.toInt(),
            )
            if (request.profile == AndroidExportProfile.android_sleep_v6) {
                require(root["daily_record_schema_profile"]?.jsonPrimitive?.content == request.profile.publicProfileId)
                require(root["daily_record_time_context"] == WakeDateJsonDocument(requireNotNull(request.captureContext)).timeContext)
            }
            require(root.getValue("exported_at").jsonPrimitive.content == request.exportedAt.toString())
            require(root.getValue("source").jsonPrimitive.content == "android")

            val dateRange = root.getValue("date_range").jsonObject
            val start = LocalDate.parse(dateRange.getValue("start").jsonPrimitive.content)
            val end = LocalDate.parse(dateRange.getValue("end").jsonPrimitive.content)
            require(cursor < request.requestedDates.size && request.requestedDates[cursor] == start) {
                "API body range is not contiguous with the captured scope"
            }
            val endIndex = (cursor until request.requestedDates.size).firstOrNull {
                request.requestedDates[it] == end
            } ?: -1
            require(endIndex >= cursor) { "API body range is outside the captured scope" }
            val ownerDates = request.requestedDates.subList(cursor, endIndex + 1).toList()
            if (prepared.mode != ExportEngineMode.legacy) {
                require(ownerDates.size <= request.maxDaysPerBatch)
                require(bytes.size.toULong() <= request.maxEncodedBytes || ownerDates.size == 1) {
                    "API body exceeds the configured batch bound"
                }
            }

            val records = root.getValue("records").jsonArray
            require(root.getValue("record_count").jsonPrimitive.int == records.size)
            val recordDates = records.map { element ->
                val record = element.jsonObject
                require(record.getValue("schema").jsonPrimitive.content == HealthMdExportSchema.IDENTIFIER)
                require(
                    record.getValue("schema_version").jsonPrimitive.int ==
                        request.profile.publicSchemaVersion.toInt(),
                )
                if (request.profile == AndroidExportProfile.android_sleep_v6) {
                    require(record["schema_profile"]?.jsonPrimitive?.content == request.profile.publicProfileId)
                    require(record["time_context"] == WakeDateJsonDocument(requireNotNull(request.captureContext)).timeContext)
                    require(record["unit_system"]?.jsonPrimitive?.content == "metric")
                }
                val timeContext = record.getValue("time_context").jsonObject
                require(
                    timeContext.getValue("calendar_timezone").jsonPrimitive.content ==
                        request.calendarTimeZone,
                )
                LocalDate.parse(record.getValue("date").jsonPrimitive.content)
            }
            val failures = root.getValue("failed_date_details").jsonArray
            val failureDates = failures.map { element ->
                val failure = element.jsonObject
                val timestamp = Instant.parse(failure.getValue("date").jsonPrimitive.content)
                val ownerDate = timestamp.atZone(calendarZone).toLocalDate()
                val expected = requireNotNull(expectedFailures[ownerDate]) {
                    "API body contains an unexpected failed owner date"
                }
                require(
                    failure.getValue("date").jsonPrimitive.content ==
                        APIExportEnvelopeBuilder.failureTimestamp(
                            ownerDate,
                            request.calendarTimeZone,
                        ),
                )
                require(
                    failure.getValue("reason").jsonPrimitive.content ==
                        APIExportEnvelopeBuilder.failureReasonWireValue(expected.reason),
                )
                val expectedDetails = expected.errorDetails?.takeIf(String::isNotBlank)
                require(failure["errorDetails"]?.jsonPrimitive?.contentOrNull == expectedDetails)
                ownerDate
            }
            require(recordDates.distinct().size == recordDates.size)
            require(failureDates.distinct().size == failureDates.size)
            require(recordDates.toSet().intersect(failureDates.toSet()).isEmpty())
            require(
                recordDates == ownerDates.filter { it in expectedRecordDates },
            )
            require(
                failureDates == ownerDates.filter { it in expectedFailures },
            )
            require((recordDates + failureDates).sorted() == ownerDates)

            cursor = endIndex + 1
            body to ownerDates
        }
        require(cursor == request.requestedDates.size) {
            "API bodies do not cover the captured scope"
        }
        return ValidatedPreparedAPIPlan(prepared.mode, scoped)
    }

    private fun emitSafely(diagnostic: ShadowExportDiagnostic) {
        try {
            diagnosticSink.emit(diagnostic)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // Typed health-free diagnostics are strictly non-authoritative.
        }
    }

    private fun configurationFailure(
        dates: List<LocalDate>,
        reason: ExportFailureReason,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map { FailedDateDetail(it, reason) },
        target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
    )

    private fun preparationFailure(dates: List<LocalDate>): ExportResult = configurationFailure(
        dates = dates,
        reason = ExportFailureReason.UNKNOWN,
    )

    private fun preparationFailurePreview(
        requestedDates: List<LocalDate>,
        failureDate: LocalDate,
    ): ExportPreview = ExportPreview(
        requestedDateCount = requestedDates.size,
        previewedDateCount = 0,
        isTruncated = requestedDates.size > 1,
        days = listOf(
            ExportPreviewDay(
                date = failureDate,
                failureReason = ExportFailureReason.UNKNOWN,
                issues = listOf(ExportPreviewIssue(ExportPreviewIssueKind.API_PREPARATION_FAILED)),
            ),
        ),
    )

    private fun noRecordResult(
        normalizedDates: List<LocalDate>,
        failures: List<FailedDateDetail>,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = normalizedDates.size,
        failedDateDetails = failures.map { it.copy(errorDetails = null) }.ifEmpty {
            listOf(FailedDateDetail(normalizedDates.first(), ExportFailureReason.NO_HEALTH_DATA))
        },
        target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
    )

    private fun cancelledResult(
        dates: List<LocalDate>,
        failures: List<FailedDateDetail>,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = failures.map { it.copy(errorDetails = null) },
        wasCancelled = true,
        target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
        remainingDates = dates.toSet(),
    )

    private fun uploadFailure(
        dates: List<LocalDate>,
        reason: ExportFailureReason,
        details: String?,
        statusCode: Int? = null,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map { FailedDateDetail(it, reason, details) },
        target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT,
        httpStatusCode = statusCode,
    )

    private fun classifySecurityException(error: SecurityException): ExportFailureReason {
        val message = error.message.orEmpty()
        return when {
            message.contains("rate limit", ignoreCase = true) ||
                message.contains("too many requests", ignoreCase = true) ||
                message.contains("quota", ignoreCase = true) -> ExportFailureReason.RATE_LIMITED
            message.contains("background", ignoreCase = true) ->
                ExportFailureReason.BACKGROUND_PERMISSION_DENIED
            message.contains("permission", ignoreCase = true) ||
                message.contains("denied", ignoreCase = true) ||
                message.contains("access", ignoreCase = true) -> ExportFailureReason.ACCESS_DENIED
            else -> ExportFailureReason.DEVICE_LOCKED
        }
    }

    private fun classifyException(error: Exception): ExportFailureReason = when {
        error.isHealthConnectRateLimit() || error.isLikelyHealthConnectRateLimit() ->
            ExportFailureReason.RATE_LIMITED
        error.message.orEmpty().contains("Health Connect", ignoreCase = true) ->
            ExportFailureReason.HEALTH_CONNECT_ERROR
        else -> ExportFailureReason.UNKNOWN
    }

    private data class OperationSnapshot(
        val source: APIExportCaptureSource,
        val mode: ExportEngineMode,
        val settings: ExportSettings,
        val calendarTimeZone: String,
        val exportedAt: Instant,
        val ids: com.healthmd.domain.exportengine.APIExportIds,
    )

    private data class CaptureResult(
        val records: List<HealthData>,
        val failedDateDetails: List<FailedDateDetail>,
        val attemptedDates: List<LocalDate>,
        val wasCancelled: Boolean,
    )

    private class PreparedAPIBody(
        val relativePath: String,
        bytes: ByteArray,
    ) {
        private val storedBytes = bytes.copyOf()
        val bytes: ByteArray get() = storedBytes.copyOf()
    }

    private class PreparedAPIPlan(
        val mode: ExportEngineMode,
        bodies: List<PreparedAPIBody>,
        val observerPlan: ExportArtifactPlan? = null,
        val nativeShadowMatched: Boolean = false,
        val hasBodyByteMismatch: Boolean = false,
        val freshPreviewIncumbentsMatch: Boolean = false,
    ) {
        val bodies: List<PreparedAPIBody> = Collections.unmodifiableList(bodies.toList())

        init {
            require(this.bodies.isNotEmpty()) { "API export plan is empty" }
        }

        companion object {
            fun fromArtifactPlan(
                mode: ExportEngineMode,
                plan: ExportArtifactPlan,
                retainForObserver: Boolean = false,
                nativeShadowMatched: Boolean = false,
                hasBodyByteMismatch: Boolean = false,
                freshPreviewIncumbentsMatch: Boolean = false,
            ): PreparedAPIPlan = PreparedAPIPlan(
                mode = mode,
                bodies = plan.items.map { item ->
                    PreparedAPIBody(item.relativePath, item.content)
                },
                observerPlan = plan.takeIf { retainForObserver },
                nativeShadowMatched = nativeShadowMatched,
                hasBodyByteMismatch = hasBodyByteMismatch,
                freshPreviewIncumbentsMatch = freshPreviewIncumbentsMatch,
            )
        }
    }

    private class ValidatedPreparedAPIPlan(
        val mode: ExportEngineMode,
        scopedBodies: List<Pair<PreparedAPIBody, List<LocalDate>>>,
    ) {
        val scopedBodies: List<Pair<PreparedAPIBody, List<LocalDate>>> =
            Collections.unmodifiableList(
                scopedBodies.map { (body, ownerDates) ->
                    body to Collections.unmodifiableList(ownerDates.toList())
                },
            )
        val bodies: List<PreparedAPIBody> =
            Collections.unmodifiableList(this.scopedBodies.map { it.first })

        init {
            require(this.scopedBodies.isNotEmpty()) { "Validated API export plan is empty" }
        }
    }

    private object HealthMdCoreServiceRevision {
        const val renderProfileRevision: UInt = 2u
    }

    companion object {
        private const val DEFAULT_NON_LEGACY_UPLOAD_ATTEMPTS = 2
    }
}

private fun APIExportRequestConfiguration.frozenCopy(): APIExportRequestConfiguration = copy(
    requestHeaders = Collections.unmodifiableList(requestHeaders.map(APIExportRequestHeader::copy)),
)

private fun List<LocalDate>.areContiguous(): Boolean =
    zipWithNext().all { (left, right) -> left.plusDays(1) == right }

private fun ExportCommitBarrier.failIfOpen() {
    if (state == ExportCommitState.planned ||
        state == ExportCommitState.materialized ||
        state == ExportCommitState.committing
    ) {
        markFailed()
    }
}

private fun Throwable.toShadowFailureCode(): ShadowRustFailureCode = when (this) {
    is ExportEnginePinCompatibilityException -> ShadowRustFailureCode.PIN_INCOMPATIBLE
    is ExportArtifactPlanValidationException -> ShadowRustFailureCode.INVALID_PLAN
    is LinkageError -> ShadowRustFailureCode.CORE_UNAVAILABLE
    else -> ShadowRustFailureCode.RENDER_FAILED
}

private fun rethrowCancellationOrFatal(error: Throwable) {
    if (error is CancellationException || error.isFatalExportEngineFailure()) throw error
}
