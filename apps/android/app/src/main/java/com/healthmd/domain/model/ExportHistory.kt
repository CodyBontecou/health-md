package com.healthmd.domain.model

import com.healthmd.rawexport.ExportMode
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

/**
 * Stable persisted marker for the selected export folder root.
 * Presentation replaces this prefix with the current locale's folder-root label.
 */
const val EXPORT_FOLDER_ROOT_TARGET_LABEL = "Export folder"

@Serializable
enum class ExportSource {
    MANUAL,
    SCHEDULED,
    RETRY,
    SHORTCUT,
    REMOTE,
}

@Serializable
enum class ExportFailureReason {
    NO_FOLDER_SELECTED,
    NO_HEALTH_DATA,
    ACCESS_DENIED,
    FILE_WRITE_ERROR,
    RATE_LIMITED,
    HEALTH_CONNECT_ERROR,
    DEVICE_LOCKED,
    BACKGROUND_PERMISSION_DENIED,
    PAYWALL_REQUIRED,
    INVALID_API_ENDPOINT,
    GATEWAY_FORMAT_UNSUPPORTED,
    NETWORK_ERROR,
    API_REJECTED,
    RAW_UNSUPPORTED_PROVIDER,
    RAW_PARTIAL,
    RAW_CANCELLED,
    /** Daily notes only: the note was missing with creation off, or there was nothing to add to it. */
    DAILY_NOTE_SKIPPED,
    /** Clinic sends only: the lab results message failed. The daily upload has its own outcome. */
    LAB_RESULTS_NOT_SENT,
    /** Clinic sends of lab results only: the phone holds none, or may not read them. */
    LAB_RESULTS_NONE,
    UNKNOWN,
}

@Serializable
data class FailedDateDetail(
    @Serializable(with = LocalDateSerializer::class)
    val date: java.time.LocalDate,
    val reason: ExportFailureReason,
    val errorDetails: String? = null,
    /** The day's own files were appended and only the run's range summary is missing. A retry would append them again. */
    val dayWritten: Boolean = false,
) {
    /**
     * A skipped daily note is the user's setting, not a fault: like iOS, the day is finished and never
     * retried. Lab results aren't either: the next clinic send carries the same 90 days.
     */
    val needsRetry: Boolean get() = !dayWritten && reason !in NEVER_RETRIED
}

private val NEVER_RETRIED = setOf(ExportFailureReason.DAILY_NOTE_SKIPPED, ExportFailureReason.LAB_RESULTS_NOT_SENT,
    ExportFailureReason.LAB_RESULTS_NONE)

/** Every day may have been uploaded and the run still isn't a full success. */
internal val List<FailedDateDetail>.missesLabResults: Boolean
    get() = any { it.reason == ExportFailureReason.LAB_RESULTS_NOT_SENT }

/** Days with nothing left to retry, so no scheduler keeps them pending. */
internal fun List<FailedDateDetail>.finishedDates(): Set<java.time.LocalDate> =
    filterNot { it.needsRetry }.mapTo(hashSetOf()) { it.date }

data class ExportHistoryEntry(
    val id: Long = 0,
    val timestamp: Long, // epoch millis
    val source: ExportSource,
    val dateRangeStart: java.time.LocalDate,
    val dateRangeEnd: java.time.LocalDate,
    val successCount: Int,
    val totalCount: Int,
    val failureReason: ExportFailureReason? = null,
    val failedDateDetails: List<FailedDateDetail> = emptyList(),
    val target: ExportTarget = ExportTarget.DEVICE_FOLDER,
    val targetLabel: String? = null,
    val fileCount: Int = 0,
    val warningSummary: String? = null,
    val exportMode: ExportMode = ExportMode.COMPATIBILITY,
    /** Internal idempotency key for one durable scheduled reconciliation attempt. */
    val reconciliationKey: String? = null,
    /** Export profile display name when this run executed under a profile (phase 6). */
    val profileName: String? = null,
    /** Local recovery handle. Excluded from automation/shared serialization and ordinary UI. */
    @Transient
    val driveOperationId: String? = null,
) {
    val isFullSuccess: Boolean get() = successCount == totalCount && totalCount > 0 &&
        failedDateDetails.isEmpty() && failureReason == null
    val isPartialSuccess: Boolean get() = successCount in 1 until totalCount ||
        (successCount > 0 && failedDateDetails.missesLabResults)
    val isFailure: Boolean get() = successCount == 0 && totalCount > 0
}
