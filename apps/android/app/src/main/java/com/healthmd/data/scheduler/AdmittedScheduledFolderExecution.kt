package com.healthmd.data.scheduler

import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.domain.exportengine.QualifiedScheduledFolderTypeScriptShadow
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import java.time.LocalDate

/** Execute a durable folder occurrence after the worker has admitted it and adopted its folder. */
internal suspend fun runAdmittedDurableScheduledFolder(
    orchestrator: ExportOrchestrator,
    dates: List<LocalDate>,
    settings: ExportSettings,
    operationId: String,
    settingsSnapshotJson: String,
    isFirstAttempt: Boolean,
    requireExistingJournal: Boolean,
    onProgress: ((Int, Int, String) -> Unit)?,
): ExportResult = QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(
    operationId = operationId,
    dates = dates,
    settings = settings,
    isFirstAttempt = isFirstAttempt,
) {
    orchestrator.exportDatesDurably(
        dates = dates,
        settings = settings,
        durableFolderOperationId = operationId,
        durableSettingsSnapshotJson = settingsSnapshotJson,
        requireExistingJournal = requireExistingJournal,
        onProgress = onProgress,
    )
}
