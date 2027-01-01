package com.healthmd.data.export

import com.healthmd.data.health.isLikelyHealthConnectRateLimit
import com.healthmd.domain.exportengine.RangeSummaryDay
import com.healthmd.domain.exportengine.RangeSummaryFile
import com.healthmd.domain.exportengine.RangeSummaryPlanner
import com.healthmd.domain.exportengine.RangeSummaryRequest
import com.healthmd.domain.exportengine.RustRangeSummaryPlanner
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.DailyNoteSkippedException
import com.healthmd.domain.repository.DurableScheduledFolderOperationStart
import com.healthmd.domain.repository.ExportArchive
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.data.isHealthConnectRateLimit
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.time.LocalDate
import kotlin.coroutines.coroutineContext

class ExportOrchestrator(
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    private val nativeDetailService: RawSnapshotService? = null,
    private val rangeSummaryPlanner: RangeSummaryPlanner = RustRangeSummaryPlanner(),
) {
    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult = if (settings.outputPlan.archive) {
        exportArchive(dates, settings, onProgress)
    } else {
        exportWithRangeSummary(dates, settings, archive = null, onProgress)
            .withNativeMetricDetails(dates, settings, nativeDetailService)
    }

    /** The days, then one summary of them when the settings ask for it. */
    private suspend fun exportWithRangeSummary(
        dates: List<LocalDate>,
        settings: ExportSettings,
        archive: ExportArchive?,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
    ): ExportResult {
        val summary = if (settings.outputPlan.rangeSummary && dates.isNotEmpty()) RangeSummaryCapture() else null
        val result = exportDatesInternal(
            dates, settings, archive = archive, rangeSummary = summary, onProgress = onProgress,
        )
        if (summary == null) return result
        return try {
            result.withRangeSummary(summary, dates, settings, archive)
        } catch (_: CancellationException) {
            result.cancelledRangeSummary(summary, dates, settings)
        }
    }

    /** The captured days of a run, kept as reduced values only. */
    private class RangeSummaryCapture {
        val days = mutableListOf<RangeSummaryDay>()
        lateinit var context: AndroidCaptureContext
        var writtenFiles = 0
    }

    private suspend fun planRangeSummary(
        capture: RangeSummaryCapture,
        dates: List<LocalDate>,
        settings: ExportSettings,
    ): List<RangeSummaryFile> = withContext(Dispatchers.Default) {
        // An appended run's retry holds only the days that were missing. Were it named after its first and last
        // day, it could replace the whole range's summary, so it covers the last days without a gap.
        val start = if (settings.outputPlan.appendsDaysBesideSummary) {
            val requested = dates.toSet()
            generateSequence(dates.max()) { it.minusDays(1) }.takeWhile { it in requested }.last()
        } else {
            dates.min()
        }
        rangeSummaryPlanner.plan(
            RangeSummaryRequest(
                startDate = start,
                endDate = dates.max(),
                days = capture.days.filter { it.date >= start },
                settings = settings,
                zoneId = capture.context.zoneId,
                sleepDayAttribution = capture.context.sleepDayAttribution,
            ),
        )
    }

    private suspend fun ExportResult.withRangeSummary(
        capture: RangeSummaryCapture,
        dates: List<LocalDate>,
        settings: ExportSettings,
        archive: ExportArchive?,
    ): ExportResult {
        if (wasCancelled) return cancelledRangeSummary(capture, dates, settings)
        val summaryOnly = settings.outputPlan.summaryOnly
        val appendsDays = settings.outputPlan.appendsDaysBesideSummary
        var failure: String? = null
        if (successCount > 0) {
            val files = try {
                planRangeSummary(capture, dates, settings)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                failure = "The range summary could not be written: ${error.message ?: error::class.simpleName}"
                emptyList()
            }
            for (file in files) {
                if (archive?.addRangeSummary(file) ?: exportRepository.writeRangeSummary(file)) capture.writtenFiles++
                else failure = "The range summary could not be written."
            }
            // Nothing selected belongs in a summary, and the summary was the only output.
            if (files.isEmpty() && failure == null && summaryOnly) {
                return copy(
                    successCount = 0,
                    failedDateDetails = dates.map {
                        FailedDateDetail(it, ExportFailureReason.NO_HEALTH_DATA, "No selected metric belongs in a range summary.")
                    },
                    artifactCount = 0,
                    rangeSummaryFileCount = 0,
                )
            }
        }
        val failed = failedDateDetails.mapTo(hashSetOf()) { it.date }
        val exported = dates.distinct().sorted().filter { it !in failed }
        // A missing summary fails every day when it was the only output, and the last one otherwise.
        val summaryFailures = failure?.let { details ->
            (if (summaryOnly) exported else exported.takeLast(1))
                .map { FailedDateDetail(it, ExportFailureReason.FILE_WRITE_ERROR, details, dayWritten = appendsDays) }
        }.orEmpty()
        val result = copy(
            successCount = successCount - summaryFailures.size,
            failedDateDetails = (failedDateDetails + summaryFailures).sortedBy { it.date },
            // Before the summary's own failures: those days' files were written.
            artifactCount = successCount * settings.outputPlan.estimatedFilesPerDay + capture.writtenFiles,
            rangeSummaryFileCount = capture.writtenFiles,
            appendsDaysBesideSummary = appendsDays,
        )
        return when {
            result.isFullSuccess -> result
            appendsDays -> result.copy(freshCaptureRetryDates = result.unwrittenDates())
            // Retrying only the failed days would replace the summary with one of fewer days.
            else -> result.copy(freshCaptureRetryDates = dates.toSet())
        }
    }

    private fun ExportResult.cancelledRangeSummary(
        capture: RangeSummaryCapture,
        dates: List<LocalDate>,
        settings: ExportSettings,
    ): ExportResult {
        val appendsDays = settings.outputPlan.appendsDaysBesideSummary
        val pending = if (appendsDays) unwrittenDates() else dates.toSet()
        return copy(
            successCount = if (settings.outputPlan.summaryOnly) 0 else successCount,
            wasCancelled = true,
            artifactCount = successCount * settings.outputPlan.estimatedFilesPerDay + capture.writtenFiles,
            rangeSummaryFileCount = capture.writtenFiles,
            appendsDaysBesideSummary = appendsDays,
            remainingDates = pending,
            freshCaptureRetryDates = pending,
        )
    }

    private fun ExportResult.unwrittenDates(): Set<LocalDate> =
        remainingDates + failedDateDetails.filter { it.needsRetry }.map { it.date }

    /** One zip for the whole run. The folder sees it only when every day has been handled. */
    private suspend fun exportArchive(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
    ): ExportResult {
        val archive = exportRepository.beginExportArchive(dates, settings) ?: return ExportResult(
            successCount = 0,
            totalCount = dates.size,
            failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.FILE_WRITE_ERROR) },
            isArchive = true,
        )
        return try {
            exportWithRangeSummary(dates, settings, archive, onProgress)
                .withNativeMetricDetails(dates, settings, nativeDetailService, archive = archive)
                .publishing(archive, dates)
        } finally {
            withContext(NonCancellable) { archive.discard() }
        }
    }

    private suspend fun ExportResult.publishing(archive: ExportArchive, dates: List<LocalDate>): ExportResult {
        val published = if (wasCancelled || successCount == 0) false else try {
            archive.publish()
        } catch (_: CancellationException) {
            null
        }
        return when {
            wasCancelled || published == null -> copy(
                successCount = 0,
                wasCancelled = true,
                artifactCount = 0,
                isArchive = true,
                remainingDates = dates.toSet(),
                freshCaptureRetryDates = dates.toSet(),
            )
            published -> copy(
                artifactCount = 1,
                isArchive = true,
                archiveRelativePath = archive.relativePath,
                // The zip is one file: retrying only the failed days would replace it with less.
                freshCaptureRetryDates = if (isFullSuccess) emptySet() else dates.toSet(),
            )
            else -> {
                val failed = failedDateDetails.mapTo(hashSetOf()) { it.date }
                copy(
                    successCount = 0,
                    artifactCount = 0,
                    isArchive = true,
                    failedDateDetails = (failedDateDetails + dates.filter { it !in failed }
                        .map { FailedDateDetail(it, ExportFailureReason.FILE_WRITE_ERROR) }).sortedBy { it.date },
                    freshCaptureRetryDates = dates.toSet(),
                )
            }
        }
    }

    /** A zip or range summary has no journal: it is one file written at the end, so a retry simply builds it again. */
    suspend fun exportDatesDurably(
        dates: List<LocalDate>,
        settings: ExportSettings,
        durableFolderOperationId: String,
        durableSettingsSnapshotJson: String,
        requireExistingJournal: Boolean = false,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportResult = if (settings.outputPlan.run { archive || rangeSummary }) exportDates(dates, settings, onProgress) else exportDatesInternal(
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
        archive: ExportArchive? = null,
        rangeSummary: RangeSummaryCapture? = null,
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
                is DurableScheduledFolderOperationStart.Resumed ->
                    return start.result.withDataDictionary(dates, settings, durableFolderOperationId)
                DurableScheduledFolderOperationStart.New -> Unit
            }
        }

        // As on Apple, the dictionary is written once per run, with the first exported day.
        var dataDictionaryPending = settings.outputPlan.dataDictionary
        var dictionarySettings = settings

        suspend fun finalizeResult(result: ExportResult): ExportResult {
            if (durableFolderOperationId == null) return result
            return exportRepository.finishDurableScheduledFolderOperation(
                operationId = durableFolderOperationId,
                dates = dates,
                failedDateDetails = result.failedDateDetails,
                wasCancelled = result.wasCancelled,
            ).withDataDictionary(dates, dictionarySettings, durableFolderOperationId)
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
                remainingDates = dates.filterNotTo(linkedSetOf()) {
                    it in successfulDates || it in failedDateDetails.finishedDates()
                },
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
        dictionarySettings = operationSettings
        rangeSummary?.context = captureContext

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

            val healthDataByDate = try {
                operationRepository.fetchHealthDataRange(
                    dates = chunk,
                    dataTypes = effectiveSelection,
                    includeGranularData = settings.shouldFetchGranularData(),
                    detail = settings.captureDetailSelection(),
                    zoneId = captureContext.zoneId,
                    sleepDayAttributionOverride = captureContext.explicitSleepDayAttributionOverride,
                ).associateBy { it.date }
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
                rangeSummary?.days?.add(RangeSummaryDay.capture(filteredData))
                if (!filteredData.hasAnyData) {
                    failedDateDetails.add(FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA))
                    continue
                }

                val success = if (settings.outputPlan.summaryOnly) {
                    true
                } else if (durableFolderOperationId == null) {
                    try {
                        finishingAppendedDay(settings) {
                            (archive?.addDay(filteredData, operationSettings)
                                ?: exportRepository.exportHealthData(filteredData, operationSettings)) &&
                                (!dataDictionaryPending || archive?.addDataDictionary(operationSettings)
                                    ?: exportRepository.writeDataDictionary(operationSettings))
                                    .also { written -> if (written) dataDictionaryPending = false }
                        }
                    } catch (skipped: DailyNoteSkippedException) {
                        failedDateDetails.add(
                            FailedDateDetail(date, ExportFailureReason.DAILY_NOTE_SKIPPED, skipped.message),
                        )
                        continue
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

    /** An appended day is finished even when the run is cancelled, so the result knows that it was written. */
    private suspend fun finishingAppendedDay(settings: ExportSettings, write: suspend () -> Boolean): Boolean =
        if (settings.outputPlan.appendsDaysBesideSummary) withContext(NonCancellable) { write() } else write()

    /**
     * A journaled run writes the dictionary after its days are committed. When that fails, the first
     * exported day keeps its journal, so the retry only verifies that day and writes the dictionary.
     */
    private suspend fun ExportResult.withDataDictionary(
        dates: List<LocalDate>,
        settings: ExportSettings,
        operationId: String,
    ): ExportResult {
        if (wasCancelled || successCount == 0 || !settings.outputPlan.dataDictionary) return this
        val failed = failedDateDetails.mapTo(mutableSetOf()) { it.date }
        val date = dates.sorted().firstOrNull { it !in failed } ?: return this
        if (exportRepository.writeDataDictionary(settings)) return this
        return copy(
            successCount = successCount - 1,
            failedDateDetails = (failedDateDetails + FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR))
                .sortedBy { it.date },
            retryFolderOperationIds = retryFolderOperationIds + (date to operationId),
        )
    }

    suspend fun previewDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        maxPreviewDays: Int = MAX_PREVIEW_DAYS,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
    ): ExportPreview {
        val normalizedDates = dates.distinct().sortedDescending()
        settings.unsupportedOutputPreview(settings.exportTarget, normalizedDates)?.let { return it }
        val writesRangeSummary = settings.exportTarget == ExportTarget.DEVICE_FOLDER && settings.outputPlan.rangeSummary &&
            normalizedDates.isNotEmpty()
        val summaryOnly = writesRangeSummary && settings.outputPlan.summaryOnly
        val previewCandidates = if (summaryOnly) emptyList() else normalizedDates.take(MAX_PREVIEW_FETCH_ATTEMPTS)
        val days = mutableListOf<ExportPreviewDay>()
        var attemptedDateCount = 0
        val (operationRepository, captureContext) = try {
            val context = resolveOperationCaptureContext(settings)
            healthRepository.forCaptureOperation(settings) to context
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return ExportPreview(requestedDateCount = normalizedDates.size, previewedDateCount = 0,
                isTruncated = false, days = previewCandidates.ifEmpty { normalizedDates.take(1) }.map { ExportPreviewDay(it, failureReason = ExportFailureReason.UNKNOWN) })
        }

        val operationSettings = settings.withCaptureAuthority(captureContext)

        // Match iOS: show the most recent days with data, rendering at most five while
        // checking a wider window so an empty today does not make the preview look empty.
        for (date in previewCandidates) {
            if (days.count { it.hasOutput } >= maxPreviewDays) break
            coroutineContext.ensureActive()
            attemptedDateCount++
            onProgress?.invoke(attemptedDateCount, previewCandidates.size, date.toString())

            val previewDay = if (operationRepository.isBeforeFirstUnlock()) {
                ExportPreviewDay(date = date, failureReason = ExportFailureReason.DEVICE_LOCKED)
            } else {
                try {
                    val effectiveSelection = settings.effectiveDataTypeSelection()
                    val healthData = operationRepository.fetchHealthDataRange(
                        dates = listOf(date),
                        dataTypes = effectiveSelection,
                        includeGranularData = settings.shouldFetchGranularData(),
                        detail = settings.captureDetailSelection(),
                        zoneId = captureContext.zoneId,
                        sleepDayAttributionOverride = captureContext.explicitSleepDayAttributionOverride,
                    ).firstOrNull() ?: HealthData(date)
                    val filteredData = healthData.filtered(effectiveSelection).filtered(settings.metricSelection, captureContext)

                    if (!filteredData.hasAnyData) {
                        ExportPreviewDay(date = date, failureReason = ExportFailureReason.NO_HEALTH_DATA)
                    } else {
                        exportRepository.previewHealthData(filteredData, operationSettings)
                    }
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
            }

            // The iOS pane skips empty dates while looking for useful files. Keep all other
            // failures visible so Android users still get actionable diagnostics.
            if (previewDay.failureReason != ExportFailureReason.NO_HEALTH_DATA) {
                days.add(previewDay)
            }
        }

        val previewedDateCount = days.count { it.hasOutput }
        if (writesRangeSummary) {
            days += previewRangeSummary(normalizedDates.reversed(), operationSettings, captureContext, operationRepository,
                onProgress.takeIf { summaryOnly })
        }

        val archivePath = if (settings.archivesFolderExport && days.any { it.files.isNotEmpty() }) {
            settings.exportArchiveRelativePath(normalizedDates)
        } else null
        return ExportPreview(
            requestedDateCount = normalizedDates.size,
            previewedDateCount = if (summaryOnly) normalizedDates.size else previewedDateCount,
            isTruncated = !summaryOnly && normalizedDates.size > attemptedDateCount,
            days = if (archivePath == null) days else days.map { it.insideArchive(archivePath, settings.subfolder) },
            isRangeArtifact = summaryOnly,
            archiveRelativePath = archivePath,
            sleepWindow = ExportPreviewSleepWindow.capture(normalizedDates, operationSettings, captureContext),
        )
    }

    /** The summary covers every requested day, so its preview reads all of them, not just the previewed ones. */
    private suspend fun previewRangeSummary(
        dates: List<LocalDate>,
        settings: ExportSettings,
        captureContext: AndroidCaptureContext,
        repository: HealthRepository,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
    ): ExportPreviewDay {
        fun day(files: List<ExportPreviewFile> = emptyList(), reason: ExportFailureReason? = null) =
            ExportPreviewDay(dates.last(), files, failureReason = reason, requestedDates = dates, isRangeSummary = true)
        if (repository.isBeforeFirstUnlock()) return day(reason = ExportFailureReason.DEVICE_LOCKED)
        return try {
            val selection = settings.effectiveDataTypeSelection()
            val capture = RangeSummaryCapture().apply { context = captureContext }
            for (chunk in dates.chunked(chunkSize(settings))) {
                coroutineContext.ensureActive()
                val byDate = repository.fetchHealthDataRange(
                    dates = chunk,
                    dataTypes = selection,
                    includeGranularData = settings.shouldFetchGranularData(),
                    detail = settings.captureDetailSelection(),
                    zoneId = captureContext.zoneId,
                    sleepDayAttributionOverride = captureContext.explicitSleepDayAttributionOverride,
                ).associateBy { it.date }
                chunk.mapTo(capture.days) { date ->
                    RangeSummaryDay.capture((byDate[date] ?: HealthData(date)).filtered(selection)
                        .filtered(settings.metricSelection, captureContext))
                }
                onProgress?.invoke(capture.days.size, dates.size, chunk.last().toString())
            }
            val files = planRangeSummary(capture, dates, settings).map {
                ExportPreviewFile(it.format, it.relativePath, it.content.size, it.content.decodeToString())
            }
            if (files.isEmpty()) day(reason = ExportFailureReason.NO_HEALTH_DATA) else day(files)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            day(reason = classifyReadFailure(error))
        }
    }

    /** Shows each file where it will be: in the zip. Daily notes stay in the folder. */
    private fun ExportPreviewDay.insideArchive(archivePath: String, subfolder: String): ExportPreviewDay {
        val prefix = subfolder.trim('/').let { if (it.isBlank()) "" else "$it/" }
        fun inside(path: String) = "$archivePath/${path.removePrefix(prefix)}"
        return copy(
            files = files.map { it.copy(relativePath = inside(it.relativePath)) },
            sideEffects = sideEffects.map {
                if (it.type == ExportPreviewSideEffectType.INDIVIDUAL_ENTRY) it.copy(relativePath = inside(it.relativePath)) else it
            },
        )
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

        /** The reason an export would record for a failed health read. */
        internal fun classifyReadFailure(e: Exception): ExportFailureReason = when {
            e is SecurityException -> classifySecurityException(e)
            e.isHealthConnectRateLimit() || e.isLikelyHealthConnectRateLimit() -> ExportFailureReason.RATE_LIMITED
            else -> classifyException(e)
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

