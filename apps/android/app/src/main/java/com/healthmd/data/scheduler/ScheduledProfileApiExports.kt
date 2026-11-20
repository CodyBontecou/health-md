package com.healthmd.data.scheduler

import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import java.time.LocalDate

/** Native compatibility API destination for an already admitted scheduled occurrence. */
interface ScheduledProfileApiExports {
    suspend fun exportCompatibility(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: (Int, Int, String) -> Unit,
        expectedDestinationFingerprint: String?,
        durableOperationId: String,
        settingsSnapshotJson: String,
        isFirstAttempt: Boolean,
        requireExistingDurableOperation: Boolean,
    ): ExportResult
}
