package com.healthmd.data.scheduler

import android.content.Context
import com.healthmd.data.drive.GoogleDriveErrorId
import com.healthmd.data.drive.GoogleDriveExportOrchestrator
import com.healthmd.data.drive.GoogleDriveRecoveryWorker
import com.healthmd.data.drive.serialId
import com.healthmd.domain.exportengine.QualifiedScheduledDriveTypeScriptShadow
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import java.time.LocalDate

internal class AndroidScheduledProfileDriveExports(
    private val context: Context,
    private val orchestrator: GoogleDriveExportOrchestrator,
) : ScheduledProfileDriveExports {
    override suspend fun exportCompatibility(
        dates: List<LocalDate>,
        settings: ExportSettings,
        destinationId: String,
        profileId: String,
        operationId: String,
        settingsSnapshotJson: String,
        isFirstAttempt: Boolean,
    ): ExportResult = QualifiedScheduledDriveTypeScriptShadow.withFreshWorker(
        context, operationId, profileId, dates, settings, settingsSnapshotJson, isFirstAttempt = isFirstAttempt,
    ) {
        orchestrator.exportDates(
            dates = dates, settings = settings.copy(exportTarget = ExportTarget.GOOGLE_DRIVE),
            destinationId = destinationId, profileId = profileId, source = "scheduled",
            operationId = operationId, settingsSnapshotJson = settingsSnapshotJson,
        )
    }

    override suspend fun acknowledgeAfterHistory(operationId: String) {
        orchestrator.acknowledgeAfterHistory(operationId)
    }

    override fun handleReauthorization(result: ExportResult): Boolean {
        if (result.target != ExportTarget.GOOGLE_DRIVE || result.failedDateDetails.none {
                it.errorDetails == GoogleDriveErrorId.REAUTHORIZATION_REQUIRED.serialId
            }) return false
        result.retryDriveOperationIds.values.firstOrNull()?.let { operationId ->
            GoogleDriveRecoveryWorker.enqueue(context, operationId)
        }
        return true
    }
}
