package com.healthmd.data.export

import com.healthmd.data.health.isLikelyHealthConnectRateLimit
import com.healthmd.data.isHealthConnectRateLimit
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.SleepDayAttribution
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.ProductionDailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.model.AgentDataArtifactOutcome
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewSleepWindow
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.time.Clock
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive

/** One provider capture call for one requested owner date (mirrors [APIExportCaptureSource]). */
interface AgentDataGatewayCaptureSource {
    fun isBeforeFirstUnlock(): Boolean

    suspend fun authorizeExerciseRouteConsent(dates: List<LocalDate>, settings: ExportSettings) = Unit

    suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData
}

/** Resolve the device preference once, before consent or any provider capture. */
internal interface OperationScopedAgentDataGatewayCaptureSource : AgentDataGatewayCaptureSource {
    suspend fun forCaptureOperation(): AgentDataGatewayCaptureSource = this
    suspend fun forCaptureOperation(settings: ExportSettings): AgentDataGatewayCaptureSource {
        check(settings.executionProviderCaptureAuthority == null && !settings.executionProviderCaptureAuthorityIsFrozen) {
            "This source cannot restore accepted provider authority"
        }
        return forCaptureOperation()
    }
    suspend fun resolveCaptureContext(zoneId: ZoneId): AndroidCaptureContext
}

private class HealthRepositoryAgentDataGatewayCaptureSource(
    private val healthRepository: HealthRepository,
) : OperationScopedAgentDataGatewayCaptureSource {
    override suspend fun forCaptureOperation(): AgentDataGatewayCaptureSource =
        HealthRepositoryAgentDataGatewayCaptureSource(healthRepository.forCaptureOperation())
    override suspend fun forCaptureOperation(settings: ExportSettings): AgentDataGatewayCaptureSource =
        HealthRepositoryAgentDataGatewayCaptureSource(healthRepository.forCaptureOperation(settings))
    override suspend fun resolveCaptureContext(zoneId: ZoneId): AndroidCaptureContext =
        healthRepository.resolveCaptureContext(zoneId)

    override fun isBeforeFirstUnlock(): Boolean = healthRepository.isBeforeFirstUnlock()

    override suspend fun authorizeExerciseRouteConsent(dates: List<LocalDate>, settings: ExportSettings) {
        val effectiveSelection = settings.effectiveDataTypeSelection()
        if (effectiveSelection.workouts) {
            healthRepository.authorizeExerciseRouteConsent(
                dates = dates,
                dataTypes = effectiveSelection,
                includeGranularData = settings.shouldFetchGranularData(),
                detail = settings.captureDetailSelection(),
                zoneId = requireNotNull(settings.executionSleepCaptureContext).zoneId,
            )
        }
    }

    override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData {
        val context = AndroidCaptureContext.recovered(settings.executionSleepCaptureContext)
        val effectiveSelection = settings.effectiveDataTypeSelection()
        val captured = healthRepository.fetchHealthDataRange(
            dates = listOf(date),
            dataTypes = effectiveSelection,
            includeGranularData = settings.shouldFetchGranularData(),
            detail = settings.captureDetailSelection(),
            zoneId = context.zoneId,
            sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
        ).firstOrNull() ?: HealthData(date)
        // A successful empty range is valid absence, not permission to recapture under today's settings.
        return captured.filtered(effectiveSelection).filtered(settings.metricSelection, context)
    }
}

/**
 * Export runner for the Agent Data gateway destination (ingestion protocol v1).
 *
 * The runner produces the profile's per-day daily health-data JSON artifact EXACTLY as the
 * folder destination would — the same capture pipeline, the same local daily-aggregate
 * planner, and the same rendered bytes (including the legacy-engine fallback) — and then
 * uploads each artifact file individually to the gateway per the protocol. The bytes are
 * never re-encoded or wrapped in an envelope.
 *
 * Per-artifact outcomes are surfaced health-free (accepted / rejected-with-code /
 * upload-failed) on [ExportResult.agentDataOutcomes]. A failed upload never blocks the
 * remaining artifacts: each artifact upload is independent, and the bounded retry posture
 * lives inside [AgentDataGatewayUploadClient].
 */
@Singleton
class AgentDataGatewayExportRunner private constructor(
    private val captureSource: AgentDataGatewayCaptureSource,
    private val gatewayClient: AgentDataGatewayUploadClient,
    private val jsonExporter: JsonExporter,
    private val dailyAggregatePlanner: LocalDailyAggregateExportPlanner,
) {

    private var nativeDetailService: RawSnapshotService? = null

    /** Decides which days have ended (see [AgentDataIngestManifestBuilder.dailyCompleteness]). */
    internal var clock: Clock = Clock.systemUTC()

    /** Production/Dagger constructor builds the shared folder-parity planner. */
    @Inject
    constructor(
        healthRepository: HealthRepository,
        gatewayClient: AgentDataGatewayUploadClient,
        jsonExporter: JsonExporter,
        markdownExporter: MarkdownExporter,
        csvExporter: CsvExporter,
        obsidianBasesExporter: ObsidianBasesExporter,
        diagnosticSink: ShadowExportDiagnosticSink = ShadowExportDiagnosticSink { },
        rawSnapshotService: RawSnapshotService? = null,
    ) : this(
        captureSource = HealthRepositoryAgentDataGatewayCaptureSource(healthRepository),
        gatewayClient = gatewayClient,
        jsonExporter = jsonExporter,
        dailyAggregatePlanner = AndroidDailyAggregateExportPlanner(
            nativePlanner = ProductionDailyAggregateNativePlanBuilder(
                markdownExporter = markdownExporter,
                jsonExporter = jsonExporter,
                csvExporter = csvExporter,
                obsidianBasesExporter = obsidianBasesExporter,
            ),
            diagnosticSink = diagnosticSink,
        ),
    ) {
        nativeDetailService = rawSnapshotService
    }

    /** Focused JVM-test seam with an injected capture source and planner. */
    internal constructor(
        captureSource: AgentDataGatewayCaptureSource,
        gatewayClient: AgentDataGatewayUploadClient,
        jsonExporter: JsonExporter,
        dailyAggregatePlanner: LocalDailyAggregateExportPlanner,
        @Suppress("UNUSED_PARAMETER") testSeam: Unit = Unit,
    ) : this(
        captureSource = captureSource,
        gatewayClient = gatewayClient,
        jsonExporter = jsonExporter,
        dailyAggregatePlanner = dailyAggregatePlanner,
    )

    /**
     * A signed-in ingest endpoint (myself.md): uploads go to [baseUrl] with the upload credential,
     * and a 401/403 stops the run (cloud-sharing-v1). Null keeps the plain gateway behaviour.
     */
    class SignedInIngest(val baseUrl: String, val authorization: AgentDataIngestAuthorization) {
        override fun toString(): String = "SignedInIngest($baseUrl)"
    }

    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
        expectedDestinationFingerprint: String? = null,
        signedIn: SignedInIngest? = null,
    ): ExportResult = exportDatesWithoutNativeDetails(dates, settings, onProgress, expectedDestinationFingerprint, signedIn)
        .withNativeMetricDetails(dates, settings, nativeDetailService, expectedDestinationFingerprint)

    private suspend fun exportDatesWithoutNativeDetails(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
        expectedDestinationFingerprint: String? = null,
        signedIn: SignedInIngest? = null,
    ): ExportResult {
        val target = if (signedIn != null) ExportTarget.MYSELF_MD else ExportTarget.AGENT_DATA_GATEWAY
        val normalizedDates = dates.distinct().sorted()
        if (normalizedDates.isEmpty()) {
            return ExportResult(0, 0, target = target)
        }
        val endpoint = signedIn?.baseUrl ?: AgentDataGatewayEndpoint.normalizedOrNull(settings.agentDataGatewayUrl)
            ?: return configurationFailure(normalizedDates, ExportFailureReason.INVALID_API_ENDPOINT, target)
        if (signedIn == null && expectedDestinationFingerprint != null &&
            AgentDataGatewayEndpoint.fingerprint(settings.agentDataGatewayUrl) != expectedDestinationFingerprint
        ) {
            return configurationFailure(normalizedDates, ExportFailureReason.INVALID_API_ENDPOINT, target)
        }

        if (captureSource.isBeforeFirstUnlock()) {
            return configurationFailure(normalizedDates, ExportFailureReason.DEVICE_LOCKED, target)
        }
        val (capturedSettings, operationSource) = try {
            val frozen = snapshotForCapture(settings.frozenForAPIAction())
            val scopedSource = captureSource as? OperationScopedAgentDataGatewayCaptureSource
            check(scopedSource != null || (frozen.executionProviderCaptureAuthority == null &&
                !frozen.executionProviderCaptureAuthorityIsFrozen)) { "This source cannot restore accepted provider authority" }
            val source = scopedSource?.forCaptureOperation(frozen) ?: captureSource
            frozen to source
        } catch (_: CancellationException) {
            return cancelledResult(normalizedDates, emptyList(), target = target)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            return configurationFailure(normalizedDates, ExportFailureReason.UNKNOWN, target)
        }

        var successCount = 0
        val failures = mutableListOf<FailedDateDetail>()
        val outcomes = mutableListOf<AgentDataArtifactOutcome>()
        var lastStatusCode: Int? = null

        if (coroutineContext.allowsInteractiveRouteConsent() && !operationSource.isBeforeFirstUnlock()) {
            try {
                operationSource.authorizeExerciseRouteConsent(normalizedDates, capturedSettings)
            } catch (_: CancellationException) {
                return cancelledResult(normalizedDates, outcomes, target = target)
            } catch (_: Exception) {
                // Consent is optional; preserve the established capture and failure behavior.
            }
        }

        // Set when a signed-in endpoint answered 401/403: the run stops (never retried).
        var stoppedBy: AgentDataIngestStopException.Stop? = null

        for ((index, date) in normalizedDates.withIndex()) {
            stoppedBy?.let { stop ->
                outcomes += AgentDataArtifactOutcome(date, relativePath = "", state = AgentDataArtifactOutcome.State.NOT_ATTEMPTED)
                failures += FailedDateDetail(date, stop.failureReason())
                continue
            }
            try {
                coroutineContext.ensureActive()
            } catch (_: CancellationException) {
                val attempted = normalizedDates.subList(0, index + 1)
                return cancelledResult(attempted, outcomes, successCount, failures, target = target)
            }
            onProgress?.invoke(index + 1, normalizedDates.size, date.toString())

            if (operationSource.isBeforeFirstUnlock()) {
                failures += FailedDateDetail(date, ExportFailureReason.DEVICE_LOCKED)
                continue
            }

            val data = try {
                operationSource.capture(date, capturedSettings)
            } catch (error: CancellationException) {
                throw error
            } catch (error: SecurityException) {
                failures += FailedDateDetail(date, classifySecurityException(error), error.message)
                continue
            } catch (error: Exception) {
                failures += FailedDateDetail(date, classifyException(error), error.message)
                continue
            }

            if (!data.hasAnyData) {
                failures += FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA)
                continue
            }

            val artifacts = try {
                renderDailyJsonArtifacts(data, capturedSettings)
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                if (error.isFatalExportEngineFailure()) throw error
                failures += FailedDateDetail(date, ExportFailureReason.UNKNOWN)
                continue
            }
            if (artifacts.isEmpty()) {
                failures += FailedDateDetail(date, ExportFailureReason.GATEWAY_FORMAT_UNSUPPORTED)
                continue
            }

            var daySucceeded = true
            for (artifact in artifacts) {
                if (stoppedBy != null) {
                    outcomes += AgentDataArtifactOutcome(date, artifact.outcome.relativePath, AgentDataArtifactOutcome.State.NOT_ATTEMPTED)
                    continue
                }
                try {
                    coroutineContext.ensureActive()
                } catch (_: CancellationException) {
                    val attempted = normalizedDates.subList(0, index + 1)
                    return cancelledResult(attempted, outcomes, successCount, failures, target = target)
                }
                val outcome = try {
                    val receipt = gatewayClient.upload(endpoint, artifact.manifest, artifact.bytes, signedIn?.authorization)
                    lastStatusCode = receipt.httpStatusCode
                    when (receipt) {
                        is AgentDataUploadReceipt.Accepted -> AgentDataArtifactOutcome(
                            ownerDate = date,
                            relativePath = artifact.outcome.relativePath,
                            state = AgentDataArtifactOutcome.State.ACCEPTED,
                        )
                        is AgentDataUploadReceipt.Rejected -> {
                            daySucceeded = false
                            AgentDataArtifactOutcome(
                                ownerDate = date,
                                relativePath = artifact.outcome.relativePath,
                                state = AgentDataArtifactOutcome.State.REJECTED,
                                rejectionCode = receipt.code,
                            )
                        }
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: AgentDataIngestStopException) {
                    // Signed out or storage full: stop the run; the rest is not attempted.
                    daySucceeded = false
                    stoppedBy = error.stop
                    AgentDataArtifactOutcome(
                        ownerDate = date,
                        relativePath = artifact.outcome.relativePath,
                        state = when (error.stop) {
                            AgentDataIngestStopException.Stop.UNAUTHORIZED -> AgentDataArtifactOutcome.State.UNAUTHORIZED
                            AgentDataIngestStopException.Stop.CONSENT_REQUIRED -> AgentDataArtifactOutcome.State.CONSENT_REQUIRED
                            AgentDataIngestStopException.Stop.QUOTA_EXCEEDED -> AgentDataArtifactOutcome.State.QUOTA_EXCEEDED
                            AgentDataIngestStopException.Stop.HISTORY_LIMIT -> AgentDataArtifactOutcome.State.HISTORY_LIMIT
                        },
                    )
                } catch (error: AgentDataGatewayException) {
                    // A failed upload never blocks the remaining artifacts.
                    daySucceeded = false
                    AgentDataArtifactOutcome(
                        ownerDate = date,
                        relativePath = artifact.outcome.relativePath,
                        state = AgentDataArtifactOutcome.State.UPLOAD_FAILED,
                    )
                } catch (error: Throwable) {
                    if (error.isFatalExportEngineFailure()) throw error
                    daySucceeded = false
                    AgentDataArtifactOutcome(
                        ownerDate = date,
                        relativePath = artifact.outcome.relativePath,
                        state = AgentDataArtifactOutcome.State.UPLOAD_FAILED,
                    )
                }
                outcomes += outcome
                when (outcome.state) {
                    AgentDataArtifactOutcome.State.ACCEPTED -> Unit
                    AgentDataArtifactOutcome.State.REJECTED -> failures += FailedDateDetail(
                        date = date,
                        reason = ExportFailureReason.API_REJECTED,
                        errorDetails = outcome.rejectionCode,
                    )
                    AgentDataArtifactOutcome.State.UPLOAD_FAILED -> failures += FailedDateDetail(
                        date = date,
                        reason = ExportFailureReason.NETWORK_ERROR,
                    )
                    AgentDataArtifactOutcome.State.UNAUTHORIZED,
                    AgentDataArtifactOutcome.State.CONSENT_REQUIRED,
                    AgentDataArtifactOutcome.State.QUOTA_EXCEEDED,
                    AgentDataArtifactOutcome.State.HISTORY_LIMIT -> failures += FailedDateDetail(
                        date = date,
                        reason = requireNotNull(stoppedBy).failureReason(),
                    )
                    AgentDataArtifactOutcome.State.NOT_ATTEMPTED -> Unit
                }
            }
            if (daySucceeded) successCount += 1
        }

        return ExportResult(
            successCount = successCount,
            totalCount = normalizedDates.size,
            failedDateDetails = failures,
            target = target,
            httpStatusCode = lastStatusCode,
            agentDataOutcomes = outcomes.toList(),
        )
    }

    private fun AgentDataIngestStopException.Stop.failureReason(): ExportFailureReason = when (this) {
        AgentDataIngestStopException.Stop.UNAUTHORIZED -> ExportFailureReason.MYSELFMD_SIGNED_OUT
        AgentDataIngestStopException.Stop.CONSENT_REQUIRED -> ExportFailureReason.MYSELFMD_CONSENT_REQUIRED
        AgentDataIngestStopException.Stop.QUOTA_EXCEEDED -> ExportFailureReason.MYSELFMD_STORAGE_FULL
        AgentDataIngestStopException.Stop.HISTORY_LIMIT -> ExportFailureReason.MYSELFMD_HISTORY_LIMIT
    }

    /** Render-only preview mirroring the runner's artifact pipeline; never contacts the gateway. */
    suspend fun previewDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        maxPreviewDays: Int = ExportOrchestrator.MAX_PREVIEW_DAYS,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportPreview {
        val normalizedDates = dates.distinct().sortedDescending()
        val previewCandidates = normalizedDates.take(ExportOrchestrator.MAX_PREVIEW_FETCH_ATTEMPTS)
        if (previewCandidates.isEmpty()) {
            return ExportPreview(0, 0, false, emptyList())
        }
        if (captureSource.isBeforeFirstUnlock()) {
            return ExportPreview(normalizedDates.size, 0, normalizedDates.size > previewCandidates.size,
                previewCandidates.map { ExportPreviewDay(it, failureReason = ExportFailureReason.DEVICE_LOCKED) })
        }
        val (capturedSettings, operationSource) = try {
            val frozen = snapshotForCapture(settings.frozenForAPIAction())
            val scopedSource = captureSource as? OperationScopedAgentDataGatewayCaptureSource
            check(scopedSource != null || (frozen.executionProviderCaptureAuthority == null &&
                !frozen.executionProviderCaptureAuthorityIsFrozen)) { "This source cannot restore accepted provider authority" }
            val source = scopedSource?.forCaptureOperation(frozen) ?: captureSource
            frozen to source
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            return ExportPreview(normalizedDates.size, 0, false,
                previewCandidates.map { ExportPreviewDay(it, failureReason = ExportFailureReason.UNKNOWN) })
        }
        val days = mutableListOf<ExportPreviewDay>()
        var attemptedDateCount = 0
        for (date in previewCandidates) {
            if (days.count { it.hasOutput } >= maxPreviewDays) break
            coroutineContext.ensureActive()
            attemptedDateCount++
            onProgress?.invoke(attemptedDateCount, previewCandidates.size, date.toString())

            val previewDay = if (operationSource.isBeforeFirstUnlock()) {
                ExportPreviewDay(date = date, failureReason = ExportFailureReason.DEVICE_LOCKED)
            } else {
                try {
                    val data = operationSource.capture(date, capturedSettings)
                    if (!data.hasAnyData) {
                        ExportPreviewDay(date = date, failureReason = ExportFailureReason.NO_HEALTH_DATA)
                    } else {
                        val artifacts = renderDailyJsonArtifacts(data, capturedSettings)
                        if (artifacts.isEmpty()) {
                            ExportPreviewDay(
                                date = date,
                                failureReason = ExportFailureReason.GATEWAY_FORMAT_UNSUPPORTED,
                            )
                        } else {
                            ExportPreviewDay(
                                date = date,
                                files = artifacts.map { artifact ->
                                    ExportPreviewFile(
                                        format = ExportFormat.JSON,
                                        relativePath = artifact.outcome.relativePath,
                                        byteCount = artifact.bytes.size,
                                        content = artifact.bytes.decodeToString(),
                                    )
                                },
                            )
                        }
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: SecurityException) {
                    ExportPreviewDay(date = date, failureReason = classifySecurityException(error))
                } catch (_: Exception) {
                    ExportPreviewDay(date = date, failureReason = ExportFailureReason.UNKNOWN)
                }
            }
            if (previewDay.failureReason != ExportFailureReason.NO_HEALTH_DATA) {
                days.add(previewDay)
            }
        }
        return ExportPreview(
            requestedDateCount = normalizedDates.size,
            previewedDateCount = days.count { it.hasOutput },
            isTruncated = normalizedDates.size > attemptedDateCount,
            days = days,
            sleepWindow = ExportPreviewSleepWindow.capture(normalizedDates, capturedSettings,
                capturedSettings.executionSleepCaptureContext),
        )
    }

    /** The capture time zone a run renders in: the frozen capture context, the pin, or the device. */
    private fun captureZone(settings: ExportSettings): ZoneId = settings.executionSleepCaptureContext?.zoneId
        ?: settings.executionEnginePin?.ianaTimeZone?.let(ZoneId::of) ?: ZoneId.systemDefault()

    /** Today in the capture time zone: days from here on haven't ended and upload as partial. */
    internal fun today(settings: ExportSettings): LocalDate = LocalDate.now(clock.withZone(captureZone(settings)))

    private suspend fun snapshotForCapture(settings: ExportSettings): ExportSettings {
        val zone = captureZone(settings)
        val context = if (settings.executionSleepCaptureAuthorityIsFrozen || settings.executionSleepCaptureContext != null) {
            AndroidCaptureContext.recovered(settings.executionSleepCaptureContext)
        } else (captureSource as? OperationScopedAgentDataGatewayCaptureSource)?.resolveCaptureContext(zone)
            ?.also { it.requireShippedProfile() }
        var captured = if (context == null) settings else settings.copy(
            executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
        val planner = ExportEnginePinPlanner()
        captured.executionEnginePin?.let { pin ->
            require(ExportEnginePinCodec.isStructurallyValid(pin) && pin.ianaTimeZone == zone.id) {
                "Gateway renderer authority is incompatible"
            }
        }
        if (context?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS) {
            val pin = captured.executionEnginePin ?: if (captured.executionEngineAuthorityIsFrozen) null else
                withContext(Dispatchers.Default) { planner.forScheduledExport(captured, ExportTarget.AGENT_DATA_GATEWAY, zone) }
            require(pin != null && planner.persistedPinAppliesToScheduledExport(captured, ExportTarget.AGENT_DATA_GATEWAY, pin)) {
                "Gateway capture and renderer authority are incompatible"
            }
            captured = captured.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
        } else if (captured.executionEnginePin != null) {
            require(planner.persistedPinAppliesToScheduledExport(captured, ExportTarget.AGENT_DATA_GATEWAY, captured.executionEnginePin)) {
                "Gateway capture and renderer authority are incompatible"
            }
        }
        return captured
    }

    /**
     * Renders the per-day JSON artifact(s) the folder destination would write, using the same
     * planner and the same legacy fallback. Only the protocol-uploadable daily health-data
     * JSON artifact is returned; other selected formats remain folder-destination output.
     */
    private suspend fun renderDailyJsonArtifacts(
        data: HealthData,
        settings: ExportSettings,
    ): List<AgentDataPreparedArtifact> = withContext(Dispatchers.Default) {
        val ownerDate = data.date
        val completeness = AgentDataIngestManifestBuilder.dailyCompleteness(ownerDate, today(settings))
        when (val selection = dailyAggregatePlanner.plan(data, settings.copy(exportTarget = ExportTarget.DEVICE_FOLDER))) {
            LocalDailyAggregatePlanningResult.Legacy -> {
                require(settings.executionSleepCaptureContext?.sleepDayAttribution != SleepDayAttribution.MORNING_ENDS) {
                    "Gateway successor cannot use historical rendering"
                }
                legacyDailyJsonArtifact(data, settings, ownerDate)?.let { listOf(it) }.orEmpty()
            }
            is LocalDailyAggregatePlanningResult.Failed -> emptyList()
            is LocalDailyAggregatePlanningResult.Planned ->
                selection.plan.items.asSequence()
                    .zip(selection.formats.asSequence())
                    .filter { (_, format) -> format == ExportFormat.JSON }
                    .map { (item, _) ->
                        AgentDataPreparedArtifact(
                            manifest = AgentDataIngestManifestBuilder.dailyHealthData(
                                ownerDate = ownerDate,
                                artifactBytes = item.content,
                                completeness = completeness,
                            ),
                            bytes = item.content,
                            outcome = AgentDataArtifactOutcome(
                                ownerDate = ownerDate,
                                relativePath = item.relativePath,
                                state = AgentDataArtifactOutcome.State.ACCEPTED,
                            ),
                        )
                    }
                    .toList()
        }
    }

    /** Legacy-engine fallback mirroring the folder destination's per-format aggregate file. */
    private fun legacyDailyJsonArtifact(
        data: HealthData,
        settings: ExportSettings,
        ownerDate: LocalDate,
    ): AgentDataPreparedArtifact? {
        if (ExportFormat.JSON !in settings.selectedExportFormats) return null
        val bytes = jsonExporter.export(
            data = data,
            customization = settings.formatCustomization,
            includeGranularData = settings.includeGranularData,
            detail = settings.exportDetailSelection(),
        ).encodeToByteArray()
        val relativePath = settings.aggregateRelativePath(ownerDate, ExportFormat.JSON)
        return AgentDataPreparedArtifact(
            manifest = AgentDataIngestManifestBuilder.dailyHealthData(
                ownerDate = ownerDate,
                artifactBytes = bytes,
                completeness = AgentDataIngestManifestBuilder.dailyCompleteness(ownerDate, today(settings)),
            ),
            bytes = bytes,
            outcome = AgentDataArtifactOutcome(
                ownerDate = ownerDate,
                relativePath = relativePath,
                state = AgentDataArtifactOutcome.State.ACCEPTED,
            ),
        )
    }

    private fun configurationFailure(
        dates: List<LocalDate>,
        reason: ExportFailureReason,
        target: ExportTarget = ExportTarget.AGENT_DATA_GATEWAY,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map { FailedDateDetail(it, reason) },
        target = target,
    )

    private fun cancelledResult(
        dates: List<LocalDate>,
        outcomes: List<AgentDataArtifactOutcome>,
        successCount: Int = 0,
        failures: List<FailedDateDetail> = emptyList(),
        target: ExportTarget = ExportTarget.AGENT_DATA_GATEWAY,
    ): ExportResult = ExportResult(
        successCount = successCount,
        totalCount = dates.size,
        failedDateDetails = failures,
        wasCancelled = true,
        target = target,
        remainingDates = dates.toSet(),
        agentDataOutcomes = outcomes.toList(),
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
}
