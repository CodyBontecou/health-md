package com.healthmd.data.export

import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.health.isLikelyHealthConnectRateLimit
import com.healthmd.domain.model.*
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.AnalyticalV7FolderOperation
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedForegroundSparseV5Shadow
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.QualifiedWakeDateV6PreviewShadow
import com.healthmd.domain.exportengine.V5ShadowRenderDecimalCompatibility
import com.healthmd.domain.exportengine.immutableWakeDateSource
import com.healthmd.domain.repository.DurableScheduledFolderOperationStart
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.data.isHealthConnectRateLimit
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.time.LocalDate
import kotlin.coroutines.coroutineContext

/** The isolated instrumentation can supply a frozen synthetic capture. */
internal interface SyntheticWakeDatePreviewCapture : HealthRepository
internal interface SyntheticAnalyticalV7PreviewCapture : HealthRepository

class ExportOrchestrator(
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    private val nativeDetailService: RawSnapshotService? = null,
) {
    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult = exportDatesInternal(
        dates = dates,
        settings = settings,
        onProgress = onProgress,
    ).withNativeMetricDetails(dates, settings, nativeDetailService)

    suspend fun exportDatesDurably(
        dates: List<LocalDate>,
        settings: ExportSettings,
        durableFolderOperationId: String,
        durableSettingsSnapshotJson: String,
        requireExistingJournal: Boolean = false,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult = exportDatesInternal(
        dates = dates,
        settings = settings,
        durableFolderOperationId = durableFolderOperationId,
        durableSettingsSnapshotJson = durableSettingsSnapshotJson,
        requireExistingJournal = requireExistingJournal,
        onProgress = onProgress,
    ).withNativeMetricDetails(dates, settings, nativeDetailService)

    private suspend fun exportDatesInternal(
        dates: List<LocalDate>,
        settings: ExportSettings,
        durableFolderOperationId: String? = null,
        durableSettingsSnapshotJson: String? = null,
        requireExistingJournal: Boolean = false,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult {
        val totalDays = dates.size
        // Recovery commits immutable journal bytes without consulting today's capture preferences.
        // Only a new capture needs to resolve and validate the device context below.
        if (durableFolderOperationId != null) {
            val snapshotJson = durableSettingsSnapshotJson
                ?: return folderFailure(dates, durableFolderOperationId)
            when (val start = exportRepository.beginDurableScheduledFolderOperation(
                operationId = durableFolderOperationId,
                dates = dates,
                settings = settings,
                settingsSnapshotJson = snapshotJson,
                requireExistingJournal = requireExistingJournal,
            )) {
                DurableScheduledFolderOperationStart.Failed ->
                    return folderFailure(dates, durableFolderOperationId)
                is DurableScheduledFolderOperationStart.Resumed -> return start.result
                DurableScheduledFolderOperationStart.New -> Unit
            }
        }

        suspend fun finalizeResult(result: ExportResult): ExportResult {
            if (durableFolderOperationId == null) return result
            return exportRepository.finishDurableScheduledFolderOperation(
                operationId = durableFolderOperationId,
                dates = dates,
                failedDateDetails = result.failedDateDetails,
                wasCancelled = result.wasCancelled,
            )
        }

        var successCount = 0
        val successfulDates = linkedSetOf<LocalDate>()
        val failedDateDetails = mutableListOf<FailedDateDetail>()
        var processedDays = 0
        val effectiveSelection = settings.effectiveDataTypeSelection()

        suspend fun cancelledResult(): ExportResult {
            val cancelled = ExportResult(
                successCount = successCount,
                totalCount = totalDays,
                failedDateDetails = failedDateDetails,
                wasCancelled = true,
                remainingDates = dates.filterNotTo(linkedSetOf()) { it in successfulDates },
            )
            return if (durableFolderOperationId == null) {
                cancelled
            } else {
                // Discard/finalize the staging journal after cancellation without allowing the
                // cancelled exporter child to strand an in-memory operation.
                withContext(NonCancellable) { finalizeResult(cancelled) }
            }
        }

        val (operationRepository, captureContext) = try {
            val context = resolveOperationCaptureContext(settings)
            healthRepository.forCaptureOperation(settings) to context
        } catch (_: CancellationException) {
            return cancelledResult()
        } catch (error: Exception) {
            val safeDetails = if (error is SleepAttributionUnavailableException) error.message else null
            return finalizeResult(
                ExportResult(
                    successCount = 0,
                    totalCount = totalDays,
                    failedDateDetails = dates.map {
                        FailedDateDetail(it, ExportFailureReason.UNKNOWN, safeDetails)
                    },
                ),
            )
        }

        val operationSettings = settings.withCaptureAuthority(captureContext)

        // Manual interactive runs select route-consent candidates across the complete date scope
        // before canonical chunk capture. The repository is a no-op for every noninteractive path.
        if (coroutineContext.allowsInteractiveRouteConsent() &&
            effectiveSelection.workouts &&
            !operationRepository.isBeforeFirstUnlock()
        ) {
            try {
                operationRepository.authorizeExerciseRouteConsent(
                    dates = dates,
                    dataTypes = effectiveSelection,
                    includeGranularData = settings.shouldFetchGranularData(),
                    detail = settings.captureDetailSelection(),
                    zoneId = captureContext.zoneId,
                )
            } catch (_: CancellationException) {
                return cancelledResult()
            } catch (_: Exception) {
                // Consent is optional; canonical capture retains the established failure behavior.
            }
        }

        val interactiveLocal = durableFolderOperationId == null &&
            operationSettings.exportTarget == ExportTarget.DEVICE_FOLDER && coroutineContext.allowsInteractiveRouteConsent()
        val freshCapture = settings.executionSleepCaptureContext == null && !settings.executionSleepCaptureAuthorityIsFrozen
        val foregroundShadow = totalDays in 1..3 && interactiveLocal && QualifiedForegroundTypeScriptShadow.isQualifiedBuild()
        val compareFreshV5Singleton = totalDays == 1 && interactiveLocal && freshCapture

        for (chunk in dates.chunked(chunkSize(settings))) {
            try {
                coroutineContext.ensureActive()
            } catch (_: CancellationException) {
                return cancelledResult()
            }

            if (operationRepository.isBeforeFirstUnlock()) {
                for ((index, date) in chunk.withIndex()) {
                    onProgress?.invoke(processedDays + index + 1, totalDays, date.toString())
                    failedDateDetails.add(FailedDateDetail(date, ExportFailureReason.DEVICE_LOCKED))
                }
                processedDays += chunk.size
                continue
            }

            val (capturedCount, healthDataByDate) = try {
                val capturedDays = operationRepository.fetchHealthDataRange(
                    dates = chunk,
                    dataTypes = effectiveSelection,
                    includeGranularData = settings.shouldFetchGranularData(),
                    detail = settings.captureDetailSelection(),
                    zoneId = captureContext.zoneId,
                    sleepDayAttributionOverride = captureContext.explicitSleepDayAttributionOverride,
                )
                capturedDays.size to capturedDays.associateBy { it.date }
            } catch (e: CancellationException) {
                return cancelledResult()
            } catch (e: SecurityException) {
                val reason = classifySecurityException(e)
                if (reason == ExportFailureReason.RATE_LIMITED) {
                    markRemainingRateLimited(
                        dates = dates,
                        startIndex = processedDays,
                        totalDays = totalDays,
                        error = e,
                        failedDateDetails = failedDateDetails,
                        onProgress = onProgress,
                    )
                    return finalizeResult(
                        ExportResult(
                            successCount = successCount,
                            totalCount = totalDays,
                            failedDateDetails = failedDateDetails,
                        ),
                    )
                }
                for ((index, date) in chunk.withIndex()) {
                    onProgress?.invoke(processedDays + index + 1, totalDays, date.toString())
                    failedDateDetails.add(FailedDateDetail(date, reason, e.message))
                }
                processedDays += chunk.size
                continue
            } catch (e: Exception) {
                val reason = if (e.isHealthConnectRateLimit() || e.isLikelyHealthConnectRateLimit()) {
                    ExportFailureReason.RATE_LIMITED
                } else {
                    classifyException(e)
                }
                if (reason == ExportFailureReason.RATE_LIMITED) {
                    markRemainingRateLimited(
                        dates = dates,
                        startIndex = processedDays,
                        totalDays = totalDays,
                        error = e,
                        failedDateDetails = failedDateDetails,
                        onProgress = onProgress,
                    )
                    return finalizeResult(
                        ExportResult(
                            successCount = successCount,
                            totalCount = totalDays,
                            failedDateDetails = failedDateDetails,
                        ),
                    )
                }

                for ((index, date) in chunk.withIndex()) {
                    onProgress?.invoke(processedDays + index + 1, totalDays, date.toString())
                    failedDateDetails.add(FailedDateDetail(date, reason, e.message))
                }
                processedDays += chunk.size
                continue
            }

            val preserveExistingForegroundOwner = foregroundShadow && (totalDays == 1 ||
                (totalDays == 2 && effectiveSelection.activity &&
                    admitsForegroundStepPair(chunk, healthDataByDate, operationSettings, captureContext)))
            val compareFreshStepRange = foregroundShadow && !preserveExistingForegroundOwner && totalDays in 2..3 &&
                (totalDays == 2 || capturedCount == healthDataByDate.size) &&
                freshCapture &&
                QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(chunk, healthDataByDate, operationSettings)
            // Each populated day can own a separate comparison from this one provider capture.
            val compareFreshV5Range = interactiveLocal && freshCapture && totalDays > 1 &&
                capturedCount == healthDataByDate.size &&
                healthDataByDate.keys.all { it in chunk }

            for ((index, date) in chunk.withIndex()) {
                try {
                    coroutineContext.ensureActive()
                } catch (_: CancellationException) {
                    return cancelledResult()
                }

                onProgress?.invoke(processedDays + index + 1, totalDays, date.toString())
                val healthData = healthDataByDate[date] ?: HealthData(date)
                val filteredData = healthData.filtered(effectiveSelection).filtered(settings.metricSelection, captureContext)

                // A second provider-native read cannot add evidence to the same
                // selected range contract. Treat an empty result as empty rather
                // than changing capture semantics during the operation.
                if (!filteredData.hasAnyData) {
                    failedDateDetails.add(FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA))
                    continue
                }

                suspend fun exportToNativeFolder(data: HealthData): Boolean {
                    if (interactiveLocal && freshCapture && totalDays == 1 && capturedCount == 1 &&
                        healthDataByDate.containsKey(date)
                    ) {
                        return QualifiedWakeDateV6PreviewShadow.withFreshFolderWriteOwner(settings, operationSettings, data) {
                            exportRepository.exportHealthData(data, operationSettings)
                        }
                    }
                    return exportRepository.exportHealthData(data, operationSettings)
                }
                val success = if (durableFolderOperationId == null) {
                    suspend fun exportDay(): Boolean = QualifiedAnalyticalV7FolderShadow.withFreshOwner(
                        totalDays, settings, operationSettings, filteredData, AnalyticalV7FolderOperation.WRITE,
                    ) { data ->
                        if (preserveExistingForegroundOwner) {
                            QualifiedForegroundTypeScriptShadow.withOwnerDay(
                                date,
                                freshSingleDay = totalDays == 1 && freshCapture,
                            ) {
                                exportToNativeFolder(data)
                            }
                        } else if (compareFreshStepRange) {
                            QualifiedForegroundTypeScriptShadow.withStepRangeDay(date) {
                                exportToNativeFolder(data)
                            }
                        } else {
                            exportToNativeFolder(data)
                        }
                    }
                    if (compareFreshV5Singleton || compareFreshV5Range) {
                        suspend fun exportWithSparseShadow() =
                            QualifiedForegroundSparseV5Shadow.withFreshOwner(filteredData, settings, ::exportDay)

                        QualifiedForegroundV5BoundShadow.withFreshOwner(filteredData, settings) {
                            if (compareFreshV5Singleton) {
                                V5ShadowRenderDecimalCompatibility.withFreshOwner(filteredData, settings, ::exportWithSparseShadow)
                            } else {
                                exportWithSparseShadow()
                            }
                        }
                    } else {
                        exportDay()
                    }
                } else {
                    exportRepository.stageDurableScheduledFolderDay(
                        operationId = durableFolderOperationId,
                        data = filteredData,
                        settings = operationSettings,
                    )
                }
                if (success) {
                    successCount++
                    successfulDates += date
                } else {
                    failedDateDetails.add(FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR))
                }
            }

            processedDays += chunk.size
        }

        return finalizeResult(
            ExportResult(
                successCount = successCount,
                totalCount = totalDays,
                failedDateDetails = failedDateDetails,
            ),
        )
    }

    private fun admitsForegroundStepPair(
        dates: List<LocalDate>,
        capturedByDate: Map<LocalDate, HealthData>,
        settings: ExportSettings,
        context: AndroidCaptureContext,
    ): Boolean {
        if (dates.size != 2 || dates[1].toEpochDay() - dates[0].toEpochDay() != 1L) return false
        if (context.zoneId.id != "UTC" || context.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            (context.exportProfileID != null && context.exportProfileID != AndroidExportProfile.android_frozen_v4.publicProfileId)) {
            return false
        }
        if (settings.executionEnginePin != null || settings.executionEngineAuthorityIsFrozen ||
            settings.executionProviderCaptureAuthority != null || settings.executionProviderCaptureAuthorityIsFrozen ||
            !AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings)) {
            return false
        }
        if (settings.selectedExportFormats != setOf(
                ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV) ||
            !settings.includeMetadata || !settings.groupByCategory || settings.formatCustomization != FormatCustomization() ||
            settings.subfolder != "health" || settings.folderOrganization != FolderOrganization.FLAT ||
            settings.folderStructure.isNotEmpty() || settings.filenameFormat != ExportSettings.DEFAULT_FILENAME_FORMAT ||
            settings.includeGranularData || settings.captureDetailSelection() != ExportDetailSelection() ||
            settings.metricSelection.effectiveNativeDetailMetricIds.isNotEmpty() ||
            !settings.metricSelection.isEnabled("steps")) {
            return false
        }
        // Require the existing range response to contain pure steps on both dates. Activity and
        // steps are selected, so native filtering preserves that shape. Keep filtering in the
        // native day loop and let the per-day observer validate the frozen request again.
        return dates.all { date ->
            val captured = capturedByDate[date] ?: return@all false
            val steps = captured.activity.steps ?: return@all false
            steps >= 0 && captured == HealthData(date, activity = ActivityData(steps = steps))
        }
    }

    suspend fun previewDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        maxPreviewDays: Int = MAX_PREVIEW_DAYS,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportPreview {
        val normalizedDates = dates.distinct().sortedDescending()
        val previewCandidates = normalizedDates.take(MAX_PREVIEW_FETCH_ATTEMPTS)
        val previewedByDate = linkedMapOf<LocalDate, ExportPreviewDay?>()
        var attemptedDateCount = 0
        val freshFolderPreview = settings.exportTarget == ExportTarget.DEVICE_FOLDER &&
            settings.executionSleepCaptureContext == null && !settings.executionSleepCaptureAuthorityIsFrozen
        val selectAnalyticalV7 = freshFolderPreview && dates.size == normalizedDates.size &&
            (QualifiedAnalyticalV7FolderShadow.admitsPreviewDates(dates.size, normalizedDates, maxPreviewDays) ||
                (maxPreviewDays in 2..MAX_PREVIEW_DAYS &&
                    QualifiedAnalyticalV7FolderShadow.admitsBoundedPreviewScan(previewCandidates, settings) &&
                    exportRepository.supportsAnalyticalV7FolderPreview()))
        val (operationRepository, captureContext, syntheticCapture) = try {
            val context = resolveOperationCaptureContext(settings)
            val synthetic = if (freshFolderPreview &&
                settings.executionProviderCaptureAuthority == null && !settings.executionProviderCaptureAuthorityIsFrozen &&
                settings.executionEnginePin == null && !settings.executionEngineAuthorityIsFrozen
            ) {
                val wakeDate = context.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
                    FolderPreviewPlanCandidate.canSelectSyntheticV6()
                val analytical = selectAnalyticalV7 && FolderPreviewPlanCandidate.canSelectSyntheticV7() &&
                    QualifiedAnalyticalV7FolderShadow.admitsSyntheticCapture(settings, context, dates.size)
                when {
                    (wakeDate || analytical) && healthRepository is HealthRepositoryImpl ->
                        healthRepository.forSyntheticFolderPreview()
                    wakeDate && healthRepository is SyntheticWakeDatePreviewCapture -> healthRepository
                    analytical && healthRepository is SyntheticAnalyticalV7PreviewCapture -> healthRepository
                    else -> null
                }
            } else null
            Triple((synthetic ?: healthRepository).forCaptureOperation(settings), context, synthetic != null)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return ExportPreview(requestedDateCount = normalizedDates.size, previewedDateCount = 0,
                isTruncated = false, days = previewCandidates.map { ExportPreviewDay(it, failureReason = ExportFailureReason.UNKNOWN) })
        }

        val operationSettings = settings.withCaptureAuthority(captureContext)
        val compareFreshFolderPreview = dates.size == 1 && freshFolderPreview && !syntheticCapture &&
            QualifiedForegroundTypeScriptShadow.isQualifiedBuild() && operationSettings.includeMetadata &&
            QualifiedForegroundTypeScriptShadow.usesDefaultFlatStepFormats(operationSettings)
        // The candidate emits incoming files. The original write mode is applied after the range is planned.
        val wakeDatePlanSettings = settings.copy(writeMode = WriteMode.OVERWRITE)
        val wakeDatePlanCapture = operationSettings.copy(writeMode = WriteMode.OVERWRITE)
        val wakeDatePreviewRange = if (freshFolderPreview && !compareFreshFolderPreview) {
            QualifiedWakeDateV6PreviewShadow.freshRange(
                dates.size, normalizedDates, maxPreviewDays, wakeDatePlanSettings, wakeDatePlanCapture,
                MAX_PREVIEW_FETCH_ATTEMPTS,
            )
        } else null
        var candidateRange = wakeDatePreviewRange?.takeIf {
            (it.admitsAggregateCandidate && exportRepository.supportsWakeDateFolderPreviewRange(aggregate = true)) ||
                (it.admitsSummaryCandidate && exportRepository.supportsWakeDateFolderPreviewRange(aggregate = false))
        }
        val capturedV5ScanWindow = normalizedDates.size > maxPreviewDays && maxPreviewDays in 2..MAX_PREVIEW_DAYS
        var selectCapturedV5Range = candidateRange == null && freshFolderPreview &&
            captureContext.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            dates.size == normalizedDates.size &&
            (capturedV5ScanWindow || normalizedDates.size in 2..minOf(maxPreviewDays, MAX_PREVIEW_DAYS)) &&
            previewCandidates.zipWithNext().all { (later, earlier) -> later.toEpochDay() - earlier.toEpochDay() == 1L } &&
            exportRepository.supportsCapturedV5FolderPreviewRange()
        val pendingRange = linkedMapOf<LocalDate, PendingPreviewDay>()

        fun scanHasNoCaptureFailures(): Boolean = previewedByDate.values.all {
            it?.failureReason == null || it.failureReason == ExportFailureReason.NO_HEALTH_DATA
        }

        suspend fun publishPendingRange(selected: List<ExportPreviewDay>) {
            coroutineContext.ensureActive()
            if (selected.size == pendingRange.size) {
                for ((date, day) in pendingRange.keys.zip(selected)) previewedByDate[date] = day
            } else {
                for ((date, pending) in pendingRange) {
                    coroutineContext.ensureActive()
                    previewedByDate[date] = previewDayOrFailure(date, pending.incumbent)
                }
            }
            pendingRange.clear()
        }

        suspend fun selectWakeDateRange(range: QualifiedWakeDateV6PreviewShadow.PreviewRange): List<ExportPreviewDay> {
            val complete = if (range.isScanWindow) scanHasNoCaptureFailures() else pendingRange.size == range.dayCount
            if (!complete || pendingRange.values.any { !it.exactCapture }) return emptyList()
            val plans = mutableListOf<Pair<HealthData, ExportArtifactPlan>>()
            for (pending in pendingRange.values) {
                coroutineContext.ensureActive()
                val plan = QualifiedWakeDateV6PreviewShadow.withFreshOwner(
                    dates.size, wakeDatePlanSettings, wakeDatePlanCapture, pending.data, range,
                    rangeCandidateIndex = pending.captureIndex,
                    syntheticCapture = syntheticCapture,
                ) {
                    exportRepository.planWakeDateFolderPreviewDay(pending.data, wakeDatePlanCapture)
                } ?: return emptyList()
                plans += pending.data to plan
            }
            val selected = exportRepository.composeWakeDateFolderPreviewRange(plans, operationSettings) ?: return emptyList()
            return selected.takeIf { days ->
                days.size == plans.size && pendingRange.values.zip(days).all { (pending, day) ->
                    range.admitsCandidate(pending.captureIndex, day)
                }
            }.orEmpty()
        }

        suspend fun finishCandidateRange(range: QualifiedWakeDateV6PreviewShadow.PreviewRange) {
            candidateRange = null
            if (pendingRange.isEmpty()) return
            val selected = try {
                selectWakeDateRange(range)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                emptyList()
            }
            publishPendingRange(selected)
        }

        suspend fun finishCapturedV5Range() {
            selectCapturedV5Range = false
            if (pendingRange.isEmpty()) return
            val complete = if (capturedV5ScanWindow) scanHasNoCaptureFailures() else pendingRange.size == normalizedDates.size
            val selected = if (complete && pendingRange.values.all { it.exactCapture }) {
                exportRepository.selectCapturedV5FolderPreviewRange(pendingRange.values.map { it.data }, settings, operationSettings)
            } else null
            publishPendingRange(selected.orEmpty())
        }

        // Match iOS: show the most recent days with data, rendering at most five while
        // checking a wider window so an empty today does not make the preview look empty.
        for (date in previewCandidates) {
            if (previewedByDate.values.count { it?.hasOutput == true } >= maxPreviewDays) break
            coroutineContext.ensureActive()
            attemptedDateCount++
            onProgress?.invoke(attemptedDateCount, previewCandidates.size, date.toString())

            val previewDay = if (operationRepository.isBeforeFirstUnlock()) {
                ExportPreviewDay(date = date, failureReason = ExportFailureReason.DEVICE_LOCKED)
            } else {
                previewDayOrFailure(date) {
                    val effectiveSelection = settings.effectiveDataTypeSelection()
                    val captured = operationRepository.fetchHealthDataRange(
                        dates = listOf(date),
                        dataTypes = effectiveSelection,
                        includeGranularData = settings.shouldFetchGranularData(),
                        detail = settings.captureDetailSelection(),
                        zoneId = captureContext.zoneId,
                        sleepDayAttributionOverride = captureContext.explicitSleepDayAttributionOverride,
                    )
                    val healthData = captured.firstOrNull() ?: HealthData(date)
                    val filtered = healthData.filtered(effectiveSelection).filtered(settings.metricSelection, captureContext)
                    val selectWakeDate = candidateRange != null
                    val filteredData = if (!selectWakeDate && !selectCapturedV5Range) filtered
                    else filtered.immutableWakeDateSource()
                    val exactCapture = captured.singleOrNull()?.date == date

                    if (!filteredData.hasAnyData) {
                        ExportPreviewDay(date = date, failureReason = ExportFailureReason.NO_HEALTH_DATA)
                    } else {
                        suspend fun nativePreview(): ExportPreviewDay = if (compareFreshFolderPreview) {
                            QualifiedForegroundTypeScriptShadow.withStepPreviewDay(date) {
                                exportRepository.previewHealthData(filteredData, operationSettings)
                            }
                        } else {
                            QualifiedWakeDateV6PreviewShadow.withFreshOwner(
                                dates.size, settings, operationSettings, filteredData,
                                wakeDatePreviewRange?.takeIf { exactCapture && it.dayCount > 1 },
                                freshSingleton = freshFolderPreview && exactCapture,
                                syntheticCapture = syntheticCapture,
                                allowPreviewSelection = !selectWakeDate,
                            ) {
                                QualifiedAnalyticalV7FolderShadow.withFreshOwner(
                                    normalizedDates.size, settings, operationSettings, filteredData,
                                    freshPreviewCandidate = selectAnalyticalV7 && exactCapture,
                                    syntheticCapture = syntheticCapture,
                                ) { data ->
                                    exportRepository.previewHealthData(data, operationSettings)
                                }
                            }
                        }
                        suspend fun incumbent(): ExportPreviewDay =
                            if (freshFolderPreview && exactCapture) {
                                QualifiedForegroundV5BoundShadow.withPreviewOwner(filteredData, settings, previewCandidate = dates.size == 1) {
                                    QualifiedForegroundSparseV5Shadow.withPreviewOwner(filteredData, settings,
                                        previewCandidate = dates.size == 1, block = ::nativePreview)
                                }
                            } else {
                                nativePreview()
                            }
                        if (!selectWakeDate && !selectCapturedV5Range) {
                            incumbent()
                        } else {
                            pendingRange[date] = PendingPreviewDay(filteredData, exactCapture, attemptedDateCount - 1, ::incumbent)
                            null
                        }
                    }
                }
            }
            previewedByDate[date] = previewDay
            val range = candidateRange
            if (range?.isScanWindow == true && pendingRange.size == maxPreviewDays) {
                finishCandidateRange(range)
            } else if (selectCapturedV5Range && capturedV5ScanWindow && pendingRange.size == maxPreviewDays) {
                finishCapturedV5Range()
            }
        }
        candidateRange?.let { finishCandidateRange(it) }
        if (selectCapturedV5Range) finishCapturedV5Range()

        // The iOS pane skips empty dates while looking for useful files. Keep all other
        // failures visible so Android users still get actionable diagnostics.
        val days = previewedByDate.values.filterNotNull().filter { it.failureReason != ExportFailureReason.NO_HEALTH_DATA }
        val preview = ExportPreview(
            requestedDateCount = normalizedDates.size,
            previewedDateCount = days.count { it.hasOutput },
            isTruncated = normalizedDates.size > attemptedDateCount,
            days = days,
            sleepWindow = ExportPreviewSleepWindow.capture(normalizedDates, operationSettings, captureContext),
        )
        wakeDatePreviewRange?.compareCompleted(preview)
        return preview
    }

    private data class PendingPreviewDay(
        val data: HealthData,
        val exactCapture: Boolean,
        val captureIndex: Int,
        val incumbent: suspend () -> ExportPreviewDay,
    )

    private suspend fun previewDayOrFailure(date: LocalDate, block: suspend () -> ExportPreviewDay?): ExportPreviewDay? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: SecurityException) {
        ExportPreviewDay(date = date, failureReason = classifySecurityException(e), warning = e.message)
    } catch (e: Exception) {
        val reason = if (e.isHealthConnectRateLimit() || e.isLikelyHealthConnectRateLimit()) {
            ExportFailureReason.RATE_LIMITED
        } else {
            classifyException(e)
        }
        ExportPreviewDay(date = date, failureReason = reason, warning = e.message)
    }

    private fun ExportSettings.withCaptureAuthority(context: AndroidCaptureContext): ExportSettings = copy(
        executionSleepCaptureContext = context,
        executionSleepCaptureAuthorityIsFrozen = true,
    )

    private suspend fun resolveOperationCaptureContext(settings: ExportSettings): AndroidCaptureContext =
        if (settings.executionSleepCaptureAuthorityIsFrozen || settings.executionSleepCaptureContext != null) {
            AndroidCaptureContext.recovered(settings.executionSleepCaptureContext)
        } else {
            healthRepository.resolveCaptureContext().also { it.requireShippedProfile() }
        }

    private fun folderFailure(
        dates: List<LocalDate>,
        operationId: String? = null,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map { date ->
            FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR)
        },
        target = ExportTarget.DEVICE_FOLDER,
        retryFolderOperationIds = operationId?.let { id ->
            dates.associateWith { id }
        }.orEmpty(),
        usesDurableFolderJournal = true,
    )

    private fun chunkSize(settings: ExportSettings): Int =
        if (settings.shouldFetchGranularData()) GRANULAR_RANGE_CHUNK_DAYS else RANGE_CHUNK_DAYS

    private fun markRemainingRateLimited(
        dates: List<LocalDate>,
        startIndex: Int,
        totalDays: Int,
        error: Exception,
        failedDateDetails: MutableList<FailedDateDetail>,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
    ) {
        for (index in startIndex until dates.size) {
            val date = dates[index]
            onProgress?.invoke(index + 1, totalDays, date.toString())
            failedDateDetails.add(
                FailedDateDetail(
                    date = date,
                    reason = ExportFailureReason.RATE_LIMITED,
                    errorDetails = error.message,
                )
            )
        }
    }

    companion object {
        private const val RANGE_CHUNK_DAYS = 30
        private const val GRANULAR_RANGE_CHUNK_DAYS = 7
        const val MAX_PREVIEW_DAYS = 5
        const val MAX_PREVIEW_FETCH_ATTEMPTS = 14

        fun dateRange(from: LocalDate, to: LocalDate): List<LocalDate> {
            val dates = mutableListOf<LocalDate>()
            var current = from
            while (!current.isAfter(to)) {
                dates.add(current)
                current = current.plusDays(1)
            }
            return dates
        }

        private fun classifySecurityException(e: SecurityException): ExportFailureReason {
            val message = e.message.orEmpty()
            return when {
                isRateLimitMessage(message) -> ExportFailureReason.RATE_LIMITED
                message.contains("background", ignoreCase = true) ->
                    ExportFailureReason.BACKGROUND_PERMISSION_DENIED
                message.contains("permission", ignoreCase = true) ||
                    message.contains("denied", ignoreCase = true) ||
                    message.contains("access", ignoreCase = true) ->
                    ExportFailureReason.ACCESS_DENIED
                else -> ExportFailureReason.DEVICE_LOCKED
            }
        }

        private fun classifyException(e: Exception): ExportFailureReason {
            val message = e.message.orEmpty()
            val className = e::class.qualifiedName.orEmpty()
            return when {
                isRateLimitMessage(message) -> ExportFailureReason.RATE_LIMITED
                message.contains("Health Connect", ignoreCase = true) ||
                    className.contains("health", ignoreCase = true) ->
                    ExportFailureReason.HEALTH_CONNECT_ERROR
                else -> ExportFailureReason.UNKNOWN
            }
        }

        private fun isRateLimitMessage(message: String): Boolean =
            listOf("rate limit", "rate-limit", "too many requests", "quota", "throttle")
                .any { message.contains(it, ignoreCase = true) }

        private fun markRemainingDates(
            dates: List<LocalDate>,
            fromIndex: Int,
            failedDateDetails: MutableList<FailedDateDetail>,
            reason: ExportFailureReason,
            errorDetails: String?,
        ) {
            for (i in fromIndex until dates.size) {
                failedDateDetails.add(FailedDateDetail(dates[i], reason, errorDetails))
            }
        }
    }
}

