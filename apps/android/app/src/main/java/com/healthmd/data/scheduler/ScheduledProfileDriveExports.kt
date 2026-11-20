package com.healthmd.data.scheduler

import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import java.time.LocalDate

/** Drive-only effects for a scheduled occurrence already admitted by the native Worker. */
interface ScheduledProfileDriveExports {
    suspend fun exportCompatibility(
        dates: List<LocalDate>,
        settings: ExportSettings,
        destinationId: String,
        profileId: String,
        operationId: String,
        settingsSnapshotJson: String,
        isFirstAttempt: Boolean,
    ): ExportResult

    suspend fun acknowledgeAfterHistory(operationId: String)

    fun handleReauthorization(result: ExportResult): Boolean
}
