package com.healthmd.data.scheduler

import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.domain.exportengine.QualifiedScheduledApiTypeScriptShadow
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import java.time.LocalDate

internal class AndroidScheduledProfileApiExports(
    private val runner: APIEndpointExportRunner,
) : ScheduledProfileApiExports {
    override suspend fun exportCompatibility(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: (Int, Int, String) -> Unit,
        expectedDestinationFingerprint: String?,
        durableOperationId: String,
        settingsSnapshotJson: String,
        isFirstAttempt: Boolean,
        requireExistingDurableOperation: Boolean,
    ): ExportResult {
        val scheduledOwner = QualifiedScheduledApiTypeScriptShadow.freshWorker(
            operationId = durableOperationId,
            dates = dates,
            settings = settings,
            snapshotJson = settingsSnapshotJson,
            isFirstAttempt = isFirstAttempt,
        )
        return if (scheduledOwner == null) {
            runner.exportDates(
                dates = dates,
                settings = settings,
                onProgress = onProgress,
                expectedDestinationFingerprint = expectedDestinationFingerprint,
                durableOperationId = durableOperationId,
                durableSettingsSnapshotJson = settingsSnapshotJson,
                requireExistingDurableOperation = requireExistingDurableOperation,
            )
        } else {
            runner.exportFreshScheduledDates(
                dates, settings, onProgress, expectedDestinationFingerprint, scheduledOwner,
            )
        }
    }
}
