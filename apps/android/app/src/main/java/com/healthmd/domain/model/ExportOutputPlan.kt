package com.healthmd.domain.model

import com.healthmd.rawexport.ExportMode
import java.time.LocalDate

/**
 * What one export run may produce, derived from the saved [ExportSettings]. Every path that plans,
 * writes or uploads output reads this instead of the raw format, entry and native-detail choices,
 * so Daily notes only is decided here and nowhere else.
 *
 * Derived, never saved: the user's formats and other choices stay in [ExportSettings] and apply
 * again as soon as Daily notes only is turned off. Android writes no roll-up files.
 */
data class ExportOutputPlan(
    /** Only the daily-note injection runs. */
    val dailyNotesOnly: Boolean,
    val aggregateFormats: Set<ExportFormat>,
    /** Individual entry notes and their route sidecars. */
    val individualEntries: Boolean,
    /** Metrics that also get a native-detail raw snapshot file. */
    val nativeDetailMetricIds: Set<String>,
    /** One data dictionary file per run, for folder and Google Drive destinations only. */
    val dataDictionary: Boolean = false,
    /** Folder exports go into one zip file per run. Other destinations take the same files as ever. */
    val archive: Boolean = false,
) {
    /** A run needs at least one aggregate format, unless it writes daily notes only. */
    val hasOutput: Boolean
        get() = dailyNotesOnly || aggregateFormats.isNotEmpty()

    /** Files per exported day for history counts: the daily note, or one per format. */
    val estimatedFilesPerDay: Int
        get() = if (dailyNotesOnly) 1 else aggregateFormats.size

    /** Daily notes only updates notes in the export folder; receivers only take aggregate output. */
    fun supportsDestination(target: ExportTarget): Boolean =
        !dailyNotesOnly || target == ExportTarget.DEVICE_FOLDER
}

val ExportSettings.outputPlan: ExportOutputPlan
    get() {
        val notesOnly = exportMode != ExportMode.RAW_SNAPSHOT &&
            dailyNoteInjection.enabled && dailyNoteInjection.dailyNotesOnly
        return ExportOutputPlan(
            dailyNotesOnly = notesOnly,
            aggregateFormats = if (notesOnly) emptySet() else exportFormats,
            individualEntries = !notesOnly && individualTracking.globalEnabled,
            nativeDetailMetricIds = if (notesOnly || exportMode != ExportMode.COMPATIBILITY) emptySet()
            else metricSelection.effectiveNativeDetailMetricIds,
            dataDictionary = includeDataDictionary && !notesOnly && exportMode == ExportMode.COMPATIBILITY &&
                exportFormats.isNotEmpty(),
            archive = archiveExportFiles && !notesOnly && exportMode == ExportMode.COMPATIBILITY &&
                exportFormats.isNotEmpty(),
        )
    }

/** The chosen destination is a folder and its files go into a zip. */
val ExportSettings.archivesFolderExport: Boolean
    get() = exportTarget == ExportTarget.DEVICE_FOLDER && outputPlan.archive

private const val UNSUPPORTED_DESTINATION_DETAILS =
    "Daily notes only writes to the export folder. Turn it off to export to this destination."

/**
 * The failed result for a [target] that cannot receive this run's output, or null when it can.
 * Runners return it before any health read or upload.
 */
internal fun ExportSettings.unsupportedOutputResult(target: ExportTarget, dates: List<LocalDate>): ExportResult? =
    if (outputPlan.supportsDestination(target)) null else ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map {
            FailedDateDetail(it, ExportFailureReason.UNKNOWN, UNSUPPORTED_DESTINATION_DETAILS)
        },
        target = target,
    )

/** Preview counterpart of [unsupportedOutputResult], so a preview never shows files a run refuses. */
internal fun ExportSettings.unsupportedOutputPreview(target: ExportTarget, dates: List<LocalDate>): ExportPreview? =
    if (dates.isEmpty() || outputPlan.supportsDestination(target)) null else ExportPreview(
        requestedDateCount = dates.size,
        previewedDateCount = 0,
        isTruncated = false,
        days = listOf(ExportPreviewDay(dates.max(), failureReason = ExportFailureReason.UNKNOWN,
            warning = UNSUPPORTED_DESTINATION_DETAILS)),
    )
