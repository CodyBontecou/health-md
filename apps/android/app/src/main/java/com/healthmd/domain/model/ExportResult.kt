package com.healthmd.domain.model

import com.healthmd.rawexport.ExportMode
import java.time.LocalDate

data class ExportResult(
    val successCount: Int,
    val totalCount: Int,
    val failedDateDetails: List<FailedDateDetail> = emptyList(),
    val wasCancelled: Boolean = false,
    val target: ExportTarget = ExportTarget.DEVICE_FOLDER,
    val httpStatusCode: Int? = null,
    val exportMode: ExportMode = ExportMode.COMPATIBILITY,
    /** Number of durable local artifacts produced, including a diagnosable partial raw snapshot. */
    val artifactCount: Int = successCount,
    /** Internal durable retry identity for unresolved API owner dates; never serialized publicly. */
    val retryOperationIds: Map<LocalDate, String> = emptyMap(),
    /** Acknowledged failure-only API/folder dates that must be recaptured as a new operation. */
    val freshCaptureRetryDates: Set<LocalDate> = emptySet(),
    /** Durable exact-plan journal for unresolved scheduled folder owner dates. */
    val retryFolderOperationIds: Map<LocalDate, String> = emptyMap(),
    /** Durable private Drive journal for unresolved owner dates. */
    val retryDriveOperationIds: Map<LocalDate, String> = emptyMap(),
    /** Internal accounting marker; durable folder history uses exact acknowledged artifact count. */
    val usesDurableFolderJournal: Boolean = false,
    /** Exact owner dates left unresolved by cooperative cancellation; never serialized publicly. */
    val remainingDates: Set<LocalDate> = emptySet(),
    /** Per-artifact Agent Data gateway upload outcomes (health-free); empty for other targets. */
    val agentDataOutcomes: List<AgentDataArtifactOutcome> = emptyList(),
    /** The run's days go into one zip file, so a retry has to cover every one of them again. */
    val isArchive: Boolean = false,
    /** The written zip file, relative to the export folder; null when none was written. */
    val archiveRelativePath: String? = null,
    /** Range summary files written beside the days (or alone); null when the run asked for none. */
    val rangeSummaryFileCount: Int? = null,
    /** The days beside the range summary were appended, so a retry must leave the written ones out. */
    val appendsDaysBesideSummary: Boolean = false,
) {
    /** One file describes the whole run, so a retry has to cover every date again. */
    val retriesWholeRange: Boolean get() = isArchive || (rangeSummaryFileCount != null && !appendsDaysBesideSummary)

    val isFullSuccess: Boolean get() = successCount == totalCount && totalCount > 0 && !wasCancelled &&
        !failedDateDetails.missesLabResults
    val isPartialSuccess: Boolean get() = (successCount in 1 until totalCount) || (successCount > 0 && wasCancelled) ||
        (successCount > 0 && failedDateDetails.missesLabResults)
    val isFailure: Boolean get() = successCount == 0 && totalCount > 0
    val primaryFailureReason: ExportFailureReason?
        get() = failedDateDetails.firstOrNull { it.reason == ExportFailureReason.RATE_LIMITED }?.reason
            ?: failedDateDetails.firstOrNull()?.reason

    /** Files a folder run left behind, for history. */
    fun folderFileCount(settings: ExportSettings): Int =
        if (isArchive || rangeSummaryFileCount != null) artifactCount
        else successCount * settings.outputPlan.estimatedFilesPerDay

    /** The dates a scheduler keeps pending. An incomplete [retriesWholeRange] run keeps all of them, so its file is rewritten whole. */
    fun retryDetails(dates: List<LocalDate>): List<FailedDateDetail> {
        if (!retriesWholeRange || isFullSuccess) return failedDateDetails
        val fallback = failedDateDetails.firstOrNull { it.needsRetry } ?: return failedDateDetails
        val byDate = failedDateDetails.associateBy { it.date }
        return dates.map { byDate[it] ?: fallback.copy(date = it) }
    }

    /** A cancelled run has no failures, but History retries the whole range when it lists no days. */
    fun forCancelledHistory(unwritten: Set<LocalDate>): ExportResult = copy(
        failedDateDetails = if (appendsDaysBesideSummary) {
            unwritten.sorted().map { FailedDateDetail(it, ExportFailureReason.UNKNOWN) }
        } else {
            emptyList()
        },
    )

    /** History's destination line names the zip file after the folder it is in. */
    fun historyTargetLabel(folderLabel: String?): String? = when {
        archiveRelativePath == null -> folderLabel
        folderLabel.isNullOrBlank() -> archiveRelativePath
        else -> "$folderLabel/$archiveRelativePath"
    }
}
