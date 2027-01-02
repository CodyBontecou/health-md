package com.healthmd.domain.repository

import com.healthmd.domain.exportengine.RangeSummaryFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import java.io.File
import java.time.LocalDate

sealed interface DurableScheduledFolderOperationStart {
    data object New : DurableScheduledFolderOperationStart
    data class Resumed(val result: ExportResult) : DurableScheduledFolderOperationStart
    data object Failed : DurableScheduledFolderOperationStart
}

interface ExportRepository {
    /** @throws DailyNoteSkippedException in Daily notes only mode when the day's note was skipped, so nothing was written. */
    suspend fun exportHealthData(data: HealthData, settings: ExportSettings): Boolean
    suspend fun beginDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
        requireExistingJournal: Boolean,
    ): DurableScheduledFolderOperationStart = DurableScheduledFolderOperationStart.Failed
    suspend fun stageDurableScheduledFolderDay(
        operationId: String,
        data: HealthData,
        settings: ExportSettings,
    ): Boolean = false
    suspend fun finishDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        failedDateDetails: List<FailedDateDetail>,
        wasCancelled: Boolean,
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = failedDateDetails,
        wasCancelled = wasCancelled,
    )
    suspend fun hasResumableDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
    ): Boolean = false
    suspend fun discardDurableScheduledFolderOperation(operationId: String) = Unit
    /** Writes the run's data dictionary beside the exports, unless the same file is already there. */
    suspend fun writeDataDictionary(settings: ExportSettings): Boolean = true
    /** Writes one range summary file at a path relative to the export folder, replacing an earlier one. */
    suspend fun writeRangeSummary(file: RangeSummaryFile): Boolean = false
    /** Starts the zip file one run over [dates] writes, or null when this repository can't. */
    fun beginExportArchive(dates: List<LocalDate>, settings: ExportSettings): ExportArchive? = null
    suspend fun previewHealthData(data: HealthData, settings: ExportSettings): ExportPreviewDay =
        ExportPreviewDay(date = data.date)
    suspend fun hasExportFolder(): Boolean
    fun getExportFolderName(): String?
}

/**
 * One run's zip file. It is built in private storage from the same files a loose export writes, and
 * reaches the export folder only when [publish] finds it complete. Daily notes are still updated in place.
 */
interface ExportArchive {
    /** Path of the zip file in the export folder. */
    val relativePath: String
    suspend fun addDay(data: HealthData, settings: ExportSettings): Boolean
    suspend fun addDataDictionary(settings: ExportSettings): Boolean
    suspend fun addRangeSummary(file: RangeSummaryFile): Boolean = false
    /** Adds the bytes of [source] at a path relative to the export folder. */
    suspend fun addFile(relativePath: String, source: File): Boolean
    /** Replaces an earlier zip of the same dates. Cancelling before it is copied throws and leaves the folder as it was. */
    suspend fun publish(): Boolean
    /** Deletes the private copy. Safe to call after [publish]. */
    suspend fun discard()
}

/** The only output of a Daily notes only day was skipped; [message] says why. */
class DailyNoteSkippedException(noteIsMissing: Boolean, createIfMissing: Boolean) : Exception(
    if (noteIsMissing && !createIfMissing) "Daily note not found and creation is disabled"
    else "Nothing to add to the daily note",
)
