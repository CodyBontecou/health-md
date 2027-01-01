package com.healthmd.presentation.history

import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.domain.model.outputPlan
import com.healthmd.R
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.ExportAwakeCoordinator
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.drive.GoogleDriveDestinationRunner
import com.healthmd.data.drive.GoogleDriveExportOrchestrator
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.EXPORT_FOLDER_ROOT_TARGET_LABEL
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import javax.inject.Inject
import timber.log.Timber

@HiltViewModel
class HistoryViewModel @Inject constructor(
    private val exportHistoryRepository: ExportHistoryRepository,
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    private val settingsRepository: SettingsRepository,
    private val fileExportManager: FileExportManager,
    private val apiEndpointExportRunner: APIEndpointExportRunner? = null,
    private val agentDataGatewayExportRunner: AgentDataGatewayExportRunner? = null,
    private val rawSnapshotService: RawSnapshotService? = null,
    private val googleDriveDestinationRunner: GoogleDriveDestinationRunner,
    private val googleDriveSelectionStore: GoogleDriveSelectionStore,
    private val googleDriveExportOrchestrator: GoogleDriveExportOrchestrator,
) : ViewModel() {

    val entries: StateFlow<List<ExportHistoryEntry>> = exportHistoryRepository.getAllEntries()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _uiState = MutableStateFlow(HistoryUiState())
    val uiState: StateFlow<HistoryUiState> = _uiState.asStateFlow()

    fun selectEntry(entry: ExportHistoryEntry) {
        _uiState.update { it.copy(selectedEntry = entry, retryMessage = null) }
    }

    fun dismissEntryDetails() {
        _uiState.update { it.copy(selectedEntry = null, retryMessage = null) }
    }

    fun requestClearHistory() {
        _uiState.update { it.copy(showClearConfirmation = true) }
    }

    fun dismissClearHistory() {
        _uiState.update { it.copy(showClearConfirmation = false) }
    }

    fun clearHistory() {
        viewModelScope.launch {
            exportHistoryRepository.clearAll()
            _uiState.update { it.copy(showClearConfirmation = false, selectedEntry = null) }
        }
    }

    fun retry(entry: ExportHistoryEntry) {
        if (_uiState.value.isRetrying) return

        viewModelScope.launch {
            val awakeActivityId = ExportAwakeCoordinator.shared.beginActivity()
            _uiState.update { it.copy(isRetrying = true, retryMessage = null) }
            try {
                val settings = settingsRepository.getExportSettings().copy(exportMode = entry.exportMode)
                val folderUri = if (entry.target == ExportTarget.DEVICE_FOLDER) {
                    settingsRepository.getExportFolderUri()
                } else {
                    null
                }
                if (entry.target == ExportTarget.DEVICE_FOLDER && folderUri == null) {
                    _uiState.update {
                        it.copy(retryMessage = HistoryUiMessage.Text(R.string.history_retry_folder_required))
                    }
                    return@launch
                }
                if (entry.target == ExportTarget.API_ENDPOINT && !APIExportEndpoint.isConfigured(settings.apiEndpointUrl)) {
                    _uiState.update {
                        it.copy(retryMessage = HistoryUiMessage.Text(R.string.history_retry_api_required))
                    }
                    return@launch
                }
                if (entry.target == ExportTarget.AGENT_DATA_GATEWAY &&
                    !AgentDataGatewayEndpoint.isConfigured(settings.agentDataGatewayUrl)
                ) {
                    _uiState.update {
                        it.copy(retryMessage = HistoryUiMessage.Text(R.string.history_retry_api_required))
                    }
                    return@launch
                }
                val resumesDriveJournal = entry.target == ExportTarget.GOOGLE_DRIVE &&
                    entry.exportMode != ExportMode.RAW_SNAPSHOT && entry.driveOperationId != null
                if (!resumesDriveJournal && !healthRepository.hasPermissions()) {
                    _uiState.update {
                        it.copy(retryMessage = HistoryUiMessage.Text(R.string.history_retry_permissions_required))
                    }
                    return@launch
                }

                // A zip file or range summary holds the whole range, so a retry writes all of it again.
                val rewritesWholeRange = entry.target == ExportTarget.DEVICE_FOLDER && settings.outputPlan.retriesWholeRange
                // Every day was appended and only the summary is missing, so write just that.
                val onlySummaryMissing = entry.failedDateDetails.isNotEmpty() && entry.failedDateDetails.all { it.dayWritten }
                val retryDates = if (settings.exportMode == ExportMode.RAW_SNAPSHOT || rewritesWholeRange || onlySummaryMissing) {
                    ExportOrchestrator.dateRange(entry.dateRangeStart, entry.dateRangeEnd)
                } else {
                    retryDatesFor(entry)
                }
                val result = if (resumesDriveJournal) {
                    googleDriveExportOrchestrator.retryFromHistory(
                        retryDates, requireNotNull(entry.driveOperationId), settings,
                    ).copy(exportMode = entry.exportMode)
                } else if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                    rawSnapshotService?.exportRange(
                        startDate = retryDates.first(),
                        endDate = retryDates.last(),
                        settings = settings,
                        target = entry.target,
                        googleDriveDestinationId = if (entry.target == ExportTarget.GOOGLE_DRIVE) {
                            googleDriveSelectionStore.get()
                        } else null,
                        googleDriveOperationId = entry.driveOperationId,
                    ) ?: ExportResult(
                        successCount = 0,
                        totalCount = 1,
                        failedDateDetails = listOf(
                            FailedDateDetail(retryDates.first(), ExportFailureReason.UNKNOWN),
                        ),
                        target = entry.target,
                        exportMode = ExportMode.RAW_SNAPSHOT,
                    ).also {
                        Timber.w("Raw snapshot service unavailable while retrying export history")
                    }
                } else when (entry.target) {
                    ExportTarget.DEVICE_FOLDER -> ExportOrchestrator(healthRepository, exportRepository, rawSnapshotService)
                        .exportDates(
                            retryDates,
                            if (onlySummaryMissing) settings.copy(generateRangeSummary = true, summaryOnlyExport = true) else settings,
                        )
                        .copy(target = ExportTarget.DEVICE_FOLDER)
                    ExportTarget.API_ENDPOINT -> apiEndpointExportRunner?.exportDates(
                        retryDates,
                        settings.copy(exportTarget = ExportTarget.API_ENDPOINT),
                    ) ?: ExportResult(
                        successCount = 0,
                        totalCount = retryDates.size,
                        failedDateDetails = retryDates.map {
                            FailedDateDetail(it, ExportFailureReason.NETWORK_ERROR)
                        },
                        target = ExportTarget.API_ENDPOINT,
                    ).also {
                        Timber.w("API export service unavailable while retrying export history")
                    }
                    ExportTarget.GOOGLE_DRIVE -> ExportResult(
                        0,
                        retryDates.size,
                        retryDates.map { FailedDateDetail(it, ExportFailureReason.FILE_WRITE_ERROR) },
                        target = ExportTarget.GOOGLE_DRIVE,
                    )
                    ExportTarget.AGENT_DATA_GATEWAY -> agentDataGatewayExportRunner?.exportDates(
                        retryDates,
                        settings.copy(exportTarget = ExportTarget.AGENT_DATA_GATEWAY),
                    ) ?: ExportResult(
                        successCount = 0,
                        totalCount = retryDates.size,
                        failedDateDetails = retryDates.map {
                            FailedDateDetail(it, ExportFailureReason.NETWORK_ERROR)
                        },
                        target = ExportTarget.AGENT_DATA_GATEWAY,
                    ).also {
                        Timber.w("Agent Data gateway service unavailable while retrying export history")
                    }
                }

                exportHistoryRepository.insertEntry(
                    ExportHistoryEntry(
                        timestamp = System.currentTimeMillis(),
                        source = ExportSource.RETRY,
                        dateRangeStart = retryDates.first(),
                        dateRangeEnd = retryDates.last(),
                        successCount = result.successCount,
                        totalCount = result.totalCount,
                        failureReason = result.primaryFailureReason,
                        failedDateDetails = result.failedDateDetails,
                        target = entry.target,
                        targetLabel = when (entry.target) {
                            ExportTarget.API_ENDPOINT ->
                                APIExportEndpoint.redactedDescription(settings.apiEndpointUrl)
                            ExportTarget.AGENT_DATA_GATEWAY ->
                                AgentDataGatewayEndpoint.redactedDescription(settings.agentDataGatewayUrl)
                            ExportTarget.DEVICE_FOLDER ->
                                result.historyTargetLabel(
                                    folderUri?.let(fileExportManager::getFolderDisplayName)
                                        ?.trim()
                                        ?.takeIf { it.isNotEmpty() }
                                        ?: EXPORT_FOLDER_ROOT_TARGET_LABEL,
                                )
                            ExportTarget.GOOGLE_DRIVE -> entry.targetLabel
                        },
                        fileCount = when (entry.target) {
                            ExportTarget.DEVICE_FOLDER -> if (settings.exportMode == ExportMode.RAW_SNAPSHOT) result.artifactCount else result.folderFileCount(settings)
                            ExportTarget.GOOGLE_DRIVE -> result.artifactCount
                            ExportTarget.API_ENDPOINT, ExportTarget.AGENT_DATA_GATEWAY -> 0
                        },
                        // The UI derives a localized warning from the typed result fields.
                        warningSummary = null,
                        exportMode = result.exportMode,
                        driveOperationId = result.retryDriveOperationIds.values.firstOrNull()
                            ?: entry.driveOperationId.takeIf { entry.target == ExportTarget.GOOGLE_DRIVE },
                    )
                )
                if (result.isFullSuccess && entry.target == ExportTarget.GOOGLE_DRIVE) {
                    (result.retryDriveOperationIds.values.toSet() + listOfNotNull(entry.driveOperationId)).forEach {
                        googleDriveDestinationRunner.acknowledgeAfterHistory(it)
                    }
                }
                _uiState.update {
                    it.copy(
                        selectedEntry = null,
                        retryMessage = if (result.isFullSuccess) {
                            HistoryUiMessage.Text(R.string.history_retry_complete)
                        } else if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                            HistoryUiMessage.Text(R.string.history_retry_raw_failed)
                        } else {
                            HistoryUiMessage.Plural(
                                resourceId = R.plurals.history_retry_failed_dates,
                                quantity = result.failedDateDetails.size,
                                arguments = listOf(result.failedDateDetails.size),
                            )
                        },
                    )
                }
            } catch (error: Exception) {
                Timber.e(error, "Export history retry failed")
                _uiState.update {
                    it.copy(retryMessage = HistoryUiMessage.Text(R.string.history_retry_failed))
                }
            } finally {
                ExportAwakeCoordinator.shared.endActivity(awakeActivityId)
                _uiState.update { it.copy(isRetrying = false) }
            }
        }
    }

    private fun retryDatesFor(entry: ExportHistoryEntry): List<LocalDate> {
        val failedDates = entry.failedDateDetails.filterNot { it.dayWritten }.map { it.date }.distinct().sorted()
        if (failedDates.isNotEmpty()) return failedDates
        return ExportOrchestrator.dateRange(entry.dateRangeStart, entry.dateRangeEnd)
    }
}

sealed interface HistoryUiMessage {
    data class Text(
        @StringRes val resourceId: Int,
        val arguments: List<Any> = emptyList(),
    ) : HistoryUiMessage

    data class Plural(
        @PluralsRes val resourceId: Int,
        val quantity: Int,
        val arguments: List<Any> = emptyList(),
    ) : HistoryUiMessage
}

data class HistoryUiState(
    val selectedEntry: ExportHistoryEntry? = null,
    val showClearConfirmation: Boolean = false,
    val isRetrying: Boolean = false,
    val retryMessage: HistoryUiMessage? = null,
)
