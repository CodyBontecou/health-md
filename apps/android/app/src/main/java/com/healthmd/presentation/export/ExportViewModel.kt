package com.healthmd.presentation.export

import com.healthmd.domain.milestones.AppMilestones
import com.healthmd.domain.milestones.MilestoneName
import android.app.Activity
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.BuildConfig
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportHeaders
import com.healthmd.data.export.ExportAwakeCoordinator
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.scheduler.ExportScheduler
import com.healthmd.data.drive.GoogleDriveConfiguration
import com.healthmd.data.drive.GoogleDriveDestinationStore
import com.healthmd.data.drive.GoogleDriveExportOrchestrator
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.billing.FreemiumPolicy
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.export.ExportAccountingPolicy
import com.healthmd.domain.export.ReviewPromptPolicy
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.review.ReviewPromptResult
import com.healthmd.domain.review.ReviewPrompter
import com.healthmd.presentation.common.HealthConnectActionError
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.ExerciseRouteConsentCoordinator
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.rawexport.RawSnapshotScope
import com.healthmd.rawexport.withInteractiveRouteConsent
import com.healthmd.sharedsetup.SharedSetupV2ProfileExecutionAccess
import com.healthmd.util.runCatchingCancellable
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import timber.log.Timber
import java.net.URI
import java.time.LocalDate
import javax.inject.Inject

enum class APIConfigurationIssue {
    INVALID_ENDPOINT,
    INVALID_HEADERS,
    SECURE_SAVE_FAILED,
}

enum class ExportProfileExecutionIssue {
    DESTINATION_REBIND_REQUIRED,
}

private enum class ReviewRequestState {
    IDLE,
    PENDING,
    RECORDING,
}

private val RAW_SNAPSHOT_PROVIDER_IDS = setOf(
    "health_connect",
    "fitbit",
    "withings",
    "oura",
    "whoop",
    "all_connected",
)

data class ExportUiState(
    val startDate: LocalDate = LocalDate.now(),
    val endDate: LocalDate = LocalDate.now(),
    val exportFormat: ExportFormat = ExportFormat.MARKDOWN,
    val exportFormats: Set<ExportFormat> = setOf(ExportFormat.MARKDOWN),
    val settings: ExportSettings = ExportSettings(),
    val folderName: String? = null,
    val isExporting: Boolean = false,
    val isPreviewing: Boolean = false,
    val exportProgress: Int = 0,
    val exportTotal: Int = 0,
    val exportProgressDate: LocalDate? = null,
    val lastResult: ExportResult? = null,
    val postExportMilestone: Int? = null,
    val preview: ExportPreview? = null,
    val exportedFolderUri: String? = null,
    val healthConnectAvailable: Boolean = false,
    val healthConnectNeedsSetup: Boolean = false,
    val hasPermissions: Boolean = false,
    /** Categories the provider can grant but has no read access to, whether or not selected. */
    val blockedReadCategories: Set<HealthAccessCategory> = emptySet(),
    val hasHistoricalReadPermission: Boolean = false,
    val healthConnectActionError: HealthConnectActionError? = null,
    val firstHealthPermissionGrantDate: LocalDate? = null,
    val allTimeSelected: Boolean = false,
    val freeExportsRemaining: Int = FreemiumPolicy.FREE_EXPORT_LIMIT,
    val isPurchased: Boolean = false,
    val clinicDestinationAuthorized: Boolean = false,
    val apiAuthorizationConfigured: Boolean = false,
    val apiRequestHeadersConfigured: Boolean = false,
    val apiConfigurationError: APIConfigurationIssue? = null,
    val selectedHealthProviderId: String = "health_connect",
    val profileExecutionIssue: ExportProfileExecutionIssue? = null,
    val googleDriveDestinationId: String? = null,
    val googleDriveDestinationLabel: String? = null,
    val googleDriveConfigurationAvailable: Boolean = GoogleDriveConfiguration.isConfigured(),
    val profileStorageBlocked: Boolean = false,
    val frontmatterKeyConflict: Boolean = false,
    /** Local editor guidance only; never persisted to history, API errors, or diagnostics. */
    val frontmatterConflicts: List<FrontmatterKeyConflict> = emptyList(),
) {
    val requiresHistoricalReadPermission: Boolean
        // The earliest readable sample may already be clipped by Health Connect's
        // history window. It cannot establish the full range requested by All Time.
        get() = allTimeSelected || ExportHistoryAccess.requiresHistoricalReadPermission(
            startDate = startDate,
            endDate = endDate,
            firstPermissionGrantDate = firstHealthPermissionGrantDate,
        )

    val historyPermissionNeeded: Boolean
        get() = requiresHistoricalReadPermission && !hasHistoricalReadPermission

    /** Selected categories this export cannot read, though some Health Connect access exists. */
    val missingAccessCategories: Set<HealthAccessCategory>
        get() = if (!hasPermissions) {
            emptySet()
        } else {
            settings.dataTypes.accessCategories().filterTo(LinkedHashSet()) { it in blockedReadCategories }
        }

    val selectedTarget: ExportTarget
        get() = settings.exportTarget

    val apiEndpointConfigured: Boolean
        get() = APIExportEndpoint.isConfigured(settings.apiEndpointUrl)

    val agentDataGatewayConfigured: Boolean
        get() = AgentDataGatewayEndpoint.isConfigured(settings.agentDataGatewayUrl)

    val rawApiEndpointConfigured: Boolean
        get() = APIExportEndpoint.normalizedOrNull(settings.apiEndpointUrl)
            ?.let { runCatching { URI(it).scheme.equals("https", ignoreCase = true) }.getOrDefault(false) }
            ?: false

    val rawProviderSupported: Boolean
        get() = settings.exportMode != ExportMode.RAW_SNAPSHOT ||
            selectedHealthProviderId in RAW_SNAPSHOT_PROVIDER_IDS

    val hasSelectedFormat: Boolean
        get() = settings.exportMode == ExportMode.RAW_SNAPSHOT || exportFormats.isNotEmpty()

    val rawSelectionReady: Boolean
        get() = settings.exportMode != ExportMode.RAW_SNAPSHOT ||
            settings.rawSnapshot.scope == RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA ||
            settings.metricSelection.enabledMetrics.isNotEmpty()

    val previewEnabled: Boolean
        get() = settings.exportMode == ExportMode.COMPATIBILITY ||
            (rawProviderSupported && rawSelectionReady)

    val destinationReady: Boolean
        get() = !profileStorageBlocked && when (selectedTarget) {
            ExportTarget.DEVICE_FOLDER -> folderName != null
            ExportTarget.API_ENDPOINT -> if (settings.exportMode == ExportMode.RAW_SNAPSHOT) rawApiEndpointConfigured else apiEndpointConfigured
            ExportTarget.GOOGLE_DRIVE -> googleDriveConfigurationAvailable && googleDriveDestinationId != null
            ExportTarget.AGENT_DATA_GATEWAY -> agentDataGatewayConfigured
            // Signed out and storage full surface as failed runs with a fix, never a disabled button.
            ExportTarget.MYSELF_MD -> true
        }

    val destinationLabel: String?
        get() = when (selectedTarget) {
            ExportTarget.DEVICE_FOLDER -> folderName
            ExportTarget.API_ENDPOINT -> APIExportEndpoint.displayName(settings.apiEndpointUrl)
            ExportTarget.GOOGLE_DRIVE -> googleDriveDestinationLabel
            ExportTarget.AGENT_DATA_GATEWAY -> AgentDataGatewayEndpoint.displayName(settings.agentDataGatewayUrl)
            ExportTarget.MYSELF_MD -> MYSELF_MD_LABEL
        }
}

private const val MYSELF_MD_LABEL = "Health.md Cloud"

@HiltViewModel
class ExportViewModel @Inject constructor(
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    private val settingsRepository: SettingsRepository,
    private val exportProfileRepository: ExportProfileRepository,
    private val entitlementRepository: EntitlementRepository,
    private val distributionPolicy: DistributionPolicy,
    private val reviewPrompter: ReviewPrompter,
    private val exportHistoryRepository: ExportHistoryRepository,
    private val fileExportManager: FileExportManager,
    private val apiEndpointExportRunner: APIEndpointExportRunner? = null,
    private val agentDataGatewayExportRunner: AgentDataGatewayExportRunner? = null,
    private val myselfMdExportRunner: com.healthmd.data.myselfmd.MyselfMdExportRunner? = null,
    private val rawSnapshotExportRunner: RawSnapshotService? = null,
    private val apiCredentialStore: APIExportCredentialStore? = null,
    private val exportScheduler: ExportScheduler? = null,
    private val googleDriveExportOrchestrator: GoogleDriveExportOrchestrator,
    private val googleDriveSelectionStore: GoogleDriveSelectionStore,
    private val googleDriveDestinationStore: GoogleDriveDestinationStore,
    /** Anonymous setup counts (Play); F-Droid binds a no-op. */
    private val milestones: AppMilestones = AppMilestones.None,
    /** Attached by the export screen so manual runs can prompt Health Connect route consent. */
    val routeConsentCoordinator: ExerciseRouteConsentCoordinator = ExerciseRouteConsentCoordinator(),
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        ExportUiState(isPurchased = distributionPolicy.fullAccessIncluded),
    )
    val uiState: StateFlow<ExportUiState> = _uiState.asStateFlow()

    private val _requestReview = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val requestReview: SharedFlow<Unit> = _requestReview.asSharedFlow()

    private var exportJob: Job? = null
    private var dismissJob: Job? = null
    private var healthRefreshJob: Job? = null
    private var reviewRequestState = ReviewRequestState.IDLE

    init {
        entitlementRepository.refresh()

        viewModelScope.launch {
            combine(settingsRepository.exportSettings, entitlementRepository.sponsoredEndpoint) { settings, endpoint ->
                settings.exportTarget == ExportTarget.API_ENDPOINT &&
                    settings.exportMode == ExportMode.COMPATIBILITY && endpoint != null &&
                    com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(settings.apiEndpointUrl) ==
                    com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(endpoint)
            }.collect { authorized -> _uiState.update { it.copy(clinicDestinationAuthorized = authorized) } }
        }

        viewModelScope.launch {
            // Combine persisted purchase state with live billing state — user is considered
            // purchased if either source confirms it (handles offline / just-purchased cases)
            val isPurchasedFlow = combine(
                settingsRepository.isPurchased,
                entitlementRepository.isUnlocked,
            ) { persisted, live -> distributionPolicy.fullAccessIncluded || persisted || live }

            combine(
                settingsRepository.exportSettings,
                settingsRepository.exportFolderUri,
                settingsRepository.freeExportsRemaining,
                isPurchasedFlow,
                settingsRepository.firstHealthPermissionGrantDate,
            ) { settings, folderUri, freeExports, purchased, firstGrantDate ->
                _uiState.update {
                    it.copy(
                        exportFormat = settings.exportFormat,
                        exportFormats = settings.selectedExportFormats,
                        settings = settings,
                        folderName = folderUri?.let { uri -> fileExportManager.getFolderDisplayName(uri) },
                        freeExportsRemaining = freeExports,
                        isPurchased = purchased,
                        postExportMilestone = if (purchased) null else it.postExportMilestone,
                        firstHealthPermissionGrantDate = firstGrantDate,
                    )
                }
            }.collect()
        }

        viewModelScope.launch {
            settingsRepository.selectedHealthProviderId.collect { providerId ->
                _uiState.update { it.copy(selectedHealthProviderId = providerId) }
            }
        }
        exportProfileRepository?.let { repository ->
            viewModelScope.launch {
                repository.hasOpaqueProfileState.collect { blocked ->
                    _uiState.update { it.copy(profileStorageBlocked = blocked) }
                }
            }
        }
        viewModelScope.launch {
            googleDriveSelectionStore.destinationId.collect { id ->
                val destination = id?.let { googleDriveDestinationStore.find(it) }
                _uiState.update {
                    it.copy(
                        googleDriveDestinationId = destination?.id,
                        googleDriveDestinationLabel = destination?.folderLabel,
                    )
                }
            }
        }

        refreshAPIAuthorizationStatus()

        // Persist confirmed purchases to DataStore so the state survives offline / app restarts
        if (!distributionPolicy.fullAccessIncluded) {
            viewModelScope.launch {
                entitlementRepository.isPermanentlyUnlocked
                    .filter { it }
                    .collect { settingsRepository.setPurchased(true) }
            }
        }

        refreshPermissions()
    }

    fun performReviewPrompt(activity: Activity) {
        if (!reviewPrompter.isAvailable || reviewRequestState != ReviewRequestState.PENDING) {
            onReviewRequestFailed()
            return
        }
        viewModelScope.launch {
            when (reviewPrompter.prompt(activity)) {
                ReviewPromptResult.Completed -> onReviewFlowCompleted()
                ReviewPromptResult.Failed,
                ReviewPromptResult.Unavailable -> onReviewRequestFailed()
            }
        }
    }

    fun onReviewRequestFailed(atEpochMillis: Long = System.currentTimeMillis()) {
        if (reviewRequestState != ReviewRequestState.PENDING) return
        reviewRequestState = ReviewRequestState.RECORDING
        viewModelScope.launch {
            try {
                runCatchingCancellable {
                    settingsRepository.recordReviewRequestFailure(atEpochMillis)
                }.onFailure { error ->
                    Timber.e(error, "Failed to persist in-app review request failure")
                }
            } finally {
                reviewRequestState = ReviewRequestState.IDLE
            }
        }
    }

    fun onReviewFlowCompleted(atEpochMillis: Long = System.currentTimeMillis()) {
        if (reviewRequestState != ReviewRequestState.PENDING) return
        reviewRequestState = ReviewRequestState.RECORDING
        viewModelScope.launch {
            try {
                runCatchingCancellable {
                    settingsRepository.recordReviewAttempt(atEpochMillis, BuildConfig.VERSION_CODE.toLong())
                }.onFailure { error ->
                    Timber.e(error, "Failed to persist in-app review attempt")
                }
            } finally {
                reviewRequestState = ReviewRequestState.IDLE
            }
        }
    }

    fun setStartDate(date: LocalDate) {
        _uiState.update { it.copy(startDate = date, allTimeSelected = false) }
    }

    fun setEndDate(date: LocalDate) {
        _uiState.update { it.copy(endDate = date, allTimeSelected = false) }
    }

    fun setDateRange(startDate: LocalDate, endDate: LocalDate) {
        _uiState.update { it.copy(startDate = startDate, endDate = endDate, allTimeSelected = false) }
    }

    fun selectAllTime() {
        viewModelScope.launch {
            val earliest = healthRepository.getEarliestDataDate()
                ?: LocalDate.now().minusDays(365)
            val end = LocalDate.now()
            _uiState.update { it.copy(startDate = earliest, endDate = end, allTimeSelected = true) }
        }
    }

    fun setExportFormat(format: ExportFormat) {
        viewModelScope.launch {
            settingsRepository.updateExportSettingsAtomically { settings ->
                settings.copy(exportFormat = format, exportFormats = setOf(format))
            }
        }
    }

    fun toggleExportFormat(format: ExportFormat) {
        updateSettings { settings ->
            val newFormats = if (format in settings.selectedExportFormats) {
                settings.selectedExportFormats - format
            } else {
                settings.selectedExportFormats + format
            }
            settings.copy(
                exportFormats = newFormats,
                exportFormat = newFormats.firstOrNull() ?: settings.exportFormat,
            )
        }
    }

    fun setExportMode(mode: ExportMode) = updateSettings { it.copy(exportMode = mode) }
    fun setRawExportFormat(format: RawExportFormat) = updateSettings {
        it.copy(rawSnapshot = it.rawSnapshot.copy(format = format))
    }
    fun setRawSnapshotScope(scope: RawSnapshotScope) = updateSettings {
        it.copy(rawSnapshot = it.rawSnapshot.copy(scope = scope))
    }
    fun setRawIncludeExerciseRoutes(include: Boolean) = updateSettings {
        it.copy(rawSnapshot = it.rawSnapshot.copy(includeExerciseRoutes = include))
    }

    fun updateWriteMode(mode: WriteMode) = updateSettings { it.copy(writeMode = mode) }
    fun updateFilenameFormat(format: String) = updateSettings { it.copy(filenameFormat = format) }
    fun updateSubfolder(subfolder: String) = updateSettings { it.copy(subfolder = subfolder) }
    fun updateFolderOrganization(org: FolderOrganization) = updateSettings { it.copy(folderOrganization = org) }
    fun updateFolderStructure(structure: String) = updateSettings { it.copy(folderStructure = structure) }
    fun updateIncludeMetadata(include: Boolean) = updateSettings { it.copy(includeMetadata = include) }
    fun updateGroupByCategory(group: Boolean) = updateSettings { it.copy(groupByCategory = group) }
    fun updateUseEmoji(use: Boolean) = updateFormatCustomization {
        it.copy(markdownTemplate = it.markdownTemplate.copy(useEmoji = use))
    }
    fun updateUnitPreference(pref: UnitPreference) = updateFormatCustomization { it.copy(unitPreference = pref) }

    fun setExportTarget(target: ExportTarget) = updateSettings { it.copy(exportTarget = target) }

    fun saveAPIExportConfiguration(
        endpointUrl: String,
        authorization: String?,
        requestHeaders: String?,
    ) {
        viewModelScope.launch {
            val normalized = APIExportEndpoint.normalizedOrNull(endpointUrl)
            if (normalized == null) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.INVALID_ENDPOINT) }
                return@launch
            }
            val headersInvalid = requestHeaders
                ?.takeIf { it.isNotBlank() }
                ?.let { raw -> runCatching { APIExportHeaders.parse(raw) }.isFailure }
                ?: false
            if (headersInvalid) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.INVALID_HEADERS) }
                return@launch
            }
            try {
                authorization?.takeIf { it.isNotBlank() }?.let { apiCredentialStore?.saveAuthorization(it) }
                requestHeaders?.takeIf { it.isNotBlank() }?.let { apiCredentialStore?.saveRequestHeaders(it) }
                settingsRepository.updateExportSettingsAtomically { current ->
                    current.copy(apiEndpointUrl = normalized, exportTarget = ExportTarget.API_ENDPOINT)
                }
                _uiState.update { it.copy(apiConfigurationError = null) }
                refreshAPIAuthorizationStatus()
                rescheduleAPIExportIfNeeded()
            } catch (_: IllegalArgumentException) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.INVALID_HEADERS) }
            } catch (_: Exception) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.SECURE_SAVE_FAILED) }
            }
        }
    }

    fun clearAPIAuthorization() {
        viewModelScope.launch {
            apiCredentialStore?.clearAuthorization()
            refreshAPIAuthorizationStatus()
            rescheduleAPIExportIfNeeded()
        }
    }

    fun clearAPIRequestHeaders() {
        viewModelScope.launch {
            apiCredentialStore?.clearRequestHeaders()
            refreshAPIAuthorizationStatus()
            rescheduleAPIExportIfNeeded()
        }
    }

    fun clearAPIConfigurationError() {
        _uiState.update { it.copy(apiConfigurationError = null) }
    }

    /** Persists the non-secret gateway base URL and selects the gateway destination. */
    fun saveAgentDataGatewayConfiguration(endpointUrl: String) {
        viewModelScope.launch {
            val normalized = AgentDataGatewayEndpoint.normalizedOrNull(endpointUrl)
            if (normalized == null) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.INVALID_ENDPOINT) }
                return@launch
            }
            try {
                settingsRepository.updateExportSettingsAtomically { current ->
                    current.copy(
                        agentDataGatewayUrl = normalized,
                        exportTarget = ExportTarget.AGENT_DATA_GATEWAY,
                    )
                }
                _uiState.update { it.copy(apiConfigurationError = null) }
            } catch (_: Exception) {
                _uiState.update { it.copy(apiConfigurationError = APIConfigurationIssue.SECURE_SAVE_FAILED) }
            }
        }
    }

    fun resetSettings() {
        viewModelScope.launch {
            settingsRepository.updateExportSettingsAtomically { current ->
                ExportSettings.newInstallDefaults().copy(
                    exportTarget = current.exportTarget,
                    scheduledExportTarget = current.scheduledExportTarget,
                    apiEndpointUrl = current.apiEndpointUrl,
                    agentDataGatewayUrl = current.agentDataGatewayUrl,
                    pendingScheduledRetryDates = current.pendingScheduledRetryDates,
                    pendingScheduledExportRequests = current.pendingScheduledExportRequests,
                )
            }
        }
    }

    private fun updateSettings(transform: (ExportSettings) -> ExportSettings) {
        viewModelScope.launch {
            settingsRepository.updateExportSettingsAtomically(transform)
        }
    }

    private fun updateFormatCustomization(transform: (FormatCustomization) -> FormatCustomization) {
        updateSettings { it.copy(formatCustomization = transform(it.formatCustomization)) }
    }

    fun onFolderSelected(uri: Uri) {
        fileExportManager.takePersistablePermission(uri)
        viewModelScope.launch {
            settingsRepository.saveExportFolderUri(uri.toString())
            _uiState.update {
                it.copy(folderName = fileExportManager.getFolderDisplayName(uri.toString()))
            }
        }
    }

    /** [fromSetup]: onboarding's save, which has its own one-time allowance on top of the free export. */
    fun startExport(fromSetup: Boolean = false) {
        val currentState = _uiState.value
        if (currentState.isExporting || currentState.isPreviewing || exportJob?.isActive == true ||
            currentState.profileStorageBlocked
        ) return

        // Block export if free tier is exhausted
        if (!currentState.isPurchased && !currentState.clinicDestinationAuthorized && currentState.freeExportsRemaining <= 0) return

        if (!ExportTargetReadiness.canExport(
                hasHealthPermissions = currentState.hasPermissions,
                historicalPermissionNeeded = currentState.historyPermissionNeeded,
                hasSelectedFormat = currentState.hasSelectedFormat,
                target = currentState.selectedTarget,
                hasExportFolder = currentState.folderName != null,
                apiEndpointConfigured = if (currentState.settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                    currentState.rawApiEndpointConfigured
                } else {
                    currentState.apiEndpointConfigured
                },
                exportMode = currentState.settings.exportMode,
                rawProviderSupported = currentState.rawProviderSupported,
                rawSelectionReady = currentState.rawSelectionReady,
                agentDataGatewayConfigured = currentState.agentDataGatewayConfigured,
                myselfMdConnected = true,
                // Without this a Drive target was never ready and manual Drive export was a no-op.
                googleDriveReady = currentState.googleDriveConfigurationAvailable && currentState.googleDriveDestinationId != null,
            )) return

        dismissJob?.cancel()
        val awakeActivityId = ExportAwakeCoordinator.shared.beginActivity()
        exportJob = viewModelScope.launch {
            try {
                runManualExport(fromSetup)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                // An escaped exception here used to take the whole app down (#339). Report the
                // run as failed instead, so the user sees an error and can try again.
                Timber.e(error, "Manual export failed unexpectedly")
                finishFailedManualExport()
            }
        }.also { job ->
            job.invokeOnCompletion {
                ExportAwakeCoordinator.shared.endActivity(awakeActivityId)
            }
        }
    }

    /** True once the current manual run has written its History entry. */
    private var manualRunRecorded = false

    private suspend fun runManualExport(fromSetup: Boolean) {
        manualRunRecorded = false
        val settings = settingsRepository.getExportSettings()
        if (rejectConflictingFrontmatter(settings)) return
        if (!distributionPolicy.fullAccessIncluded &&
            !entitlementRepository.verifyExportAccess(
                settings.exportTarget, settings.apiEndpointUrl.takeIf { settings.exportMode == ExportMode.COMPATIBILITY })) {
            _uiState.update { it.copy(isPurchased = false) }
            return
        }
        _uiState.update {
            it.copy(
                isExporting = true,
                // The moment opens on this run, not the last run's "1 / 1 day".
                exportProgress = 0,
                exportTotal = (java.time.temporal.ChronoUnit.DAYS.between(it.startDate, it.endDate).toInt() + 1)
                    .coerceAtLeast(1),
                exportProgressDate = null,
                lastResult = null,
                preview = null,
                exportedFolderUri = null,
                profileExecutionIssue = null,
            )
        }

        val dates = ExportOrchestrator.dateRange(_uiState.value.startDate, _uiState.value.endDate)
        if (activeProfileRequiresRebind()) {
            val failedDates = if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                listOf(_uiState.value.startDate)
            } else {
                dates
            }
            _uiState.update {
                it.copy(
                    isExporting = false,
                    lastResult = ExportResult(
                        successCount = 0,
                        totalCount = failedDates.size,
                        failedDateDetails = failedDates.map { date ->
                            FailedDateDetail(date, ExportFailureReason.UNKNOWN)
                        },
                        target = settings.exportTarget,
                        exportMode = settings.exportMode,
                    ),
                    profileExecutionIssue =
                        ExportProfileExecutionIssue.DESTINATION_REBIND_REQUIRED,
                )
            }
            return
        }

        val progress: (Int, Int, String) -> Unit = { current, total, dateStr ->
            _uiState.update {
                it.copy(
                    exportProgress = current,
                    exportTotal = total,
                    exportProgressDate = dateStr.toLocalDateOrNull(),
                )
            }
        }
        val activeDriveProfile = if (settings.exportTarget == ExportTarget.GOOGLE_DRIVE) {
            exportProfileRepository.getActiveProfile()?.takeIf { it.target == ExportTarget.GOOGLE_DRIVE }
        } else null
        // A bound profile remains authority even if Settings selected another Drive account.
        // An unbound Drive profile must never inherit the process-global selection.
        val frozenDriveDestinationId = if (activeDriveProfile != null) {
            activeDriveProfile.destinationId
        } else _uiState.value.googleDriveDestinationId
        val googleDriveOperationId = if (settings.exportTarget == ExportTarget.GOOGLE_DRIVE) {
            java.util.UUID.randomUUID().toString()
        } else null
        val result = if (settings.exportTarget == ExportTarget.MYSELF_MD) {
            // myself.md stores records, so it takes the records path in every export mode, for
            // the active automation (its connection and Recent runs belong to that automation).
            myselfMdExportRunner?.exportDates(
                dates = dates,
                settings = settings,
                profileId = exportProfileRepository.getActiveProfile()
                    ?.takeIf { it.target == ExportTarget.MYSELF_MD }?.id,
                trigger = com.healthmd.domain.automationrun.AutomationRun.Trigger.MANUAL,
                onProgress = progress,
            ) ?: ExportResult(
                successCount = 0,
                totalCount = dates.size,
                failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.MYSELFMD_SIGNED_OUT) },
                target = ExportTarget.MYSELF_MD,
            )
        } else if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
            _uiState.update { it.copy(exportProgress = 0, exportTotal = 1, exportProgressDate = _uiState.value.startDate) }
            // Manual export runs are interactive: Health Connect may show per-session exercise
            // route consent prompts for third-party sessions during the read.
            (rawSnapshotExportRunner?.exportRange(
                startDate = _uiState.value.startDate,
                endDate = _uiState.value.endDate,
                settings = settings,
                allowInteractiveRouteConsent = true,
                googleDriveDestinationId = frozenDriveDestinationId,
                googleDriveProfileId = activeDriveProfile?.id,
                googleDriveOperationId = googleDriveOperationId,
            ) ?: ExportResult(
                successCount = 0,
                totalCount = 1,
                failedDateDetails = listOf(FailedDateDetail(_uiState.value.startDate, ExportFailureReason.UNKNOWN, "Raw snapshot service unavailable")),
                target = settings.exportTarget,
                exportMode = ExportMode.RAW_SNAPSHOT,
            )).also { _uiState.update { state -> state.copy(exportProgress = 1) } }
        } else when (settings.exportTarget) {
            ExportTarget.DEVICE_FOLDER -> withInteractiveRouteConsent {
                ExportOrchestrator(healthRepository, exportRepository, rawSnapshotExportRunner)
                    .exportDates(dates, settings, progress)
                    .copy(target = ExportTarget.DEVICE_FOLDER)
            }
            ExportTarget.API_ENDPOINT -> withInteractiveRouteConsent {
                apiEndpointExportRunner?.exportDates(dates, settings, progress)
                    ?: ExportResult(
                        successCount = 0,
                        totalCount = dates.size,
                        failedDateDetails = dates.map {
                            FailedDateDetail(it, ExportFailureReason.NETWORK_ERROR, "API export service unavailable")
                        },
                        target = ExportTarget.API_ENDPOINT,
                    )
            }
            ExportTarget.GOOGLE_DRIVE -> withInteractiveRouteConsent {
                frozenDriveDestinationId?.let { destinationId ->
                    googleDriveExportOrchestrator.exportDates(
                        dates = dates, settings = settings, destinationId = destinationId,
                        profileId = activeDriveProfile?.id,
                        source = "manual", operationId = requireNotNull(googleDriveOperationId),
                        onProgress = progress,
                    )
                } ?: ExportResult(0, dates.size,
                    dates.map { FailedDateDetail(it, ExportFailureReason.NO_FOLDER_SELECTED) },
                    target = ExportTarget.GOOGLE_DRIVE)
            }
            ExportTarget.AGENT_DATA_GATEWAY -> withInteractiveRouteConsent {
                agentDataGatewayExportRunner?.exportDates(dates, settings, progress)
                    ?: ExportResult(
                        successCount = 0,
                        totalCount = dates.size,
                        failedDateDetails = dates.map {
                            FailedDateDetail(it, ExportFailureReason.NETWORK_ERROR, "Agent Data gateway service unavailable")
                        },
                        target = ExportTarget.AGENT_DATA_GATEWAY,
                    )
            }
        }

        // UI and local history consume typed failure reasons, never arbitrary producer text.
        // The original result remains available above for canonical API envelope/accounting work.
        val presentationResult = result.withoutProducerDiagnostics()

        // `first_export` counts an install's first success: an earlier successful entry in the
        // history (an upgrade from a version without milestones) rules it out.
        val firstSuccess = presentationResult.successCount > 0 && runCatchingCancellable {
            exportHistoryRepository.getAllEntries().first().none { it.successCount > 0 }
        }.getOrDefault(false)

        // Record in history
        exportHistoryRepository.insertEntry(
            ExportHistoryEntry(
                timestamp = System.currentTimeMillis(),
                source = ExportSource.MANUAL,
                dateRangeStart = _uiState.value.startDate,
                dateRangeEnd = _uiState.value.endDate,
                successCount = presentationResult.successCount,
                totalCount = presentationResult.totalCount,
                failureReason = presentationResult.primaryFailureReason,
                failedDateDetails = presentationResult.failedDateDetails,
                target = settings.exportTarget,
                targetLabel = when (settings.exportTarget) {
                    ExportTarget.DEVICE_FOLDER -> _uiState.value.folderName
                    ExportTarget.API_ENDPOINT -> APIExportEndpoint.redactedDescription(settings.apiEndpointUrl)
                    ExportTarget.GOOGLE_DRIVE -> _uiState.value.googleDriveDestinationLabel
                    ExportTarget.AGENT_DATA_GATEWAY -> AgentDataGatewayEndpoint.redactedDescription(settings.agentDataGatewayUrl)
                    ExportTarget.MYSELF_MD -> MYSELF_MD_LABEL
                },
                fileCount = when (settings.exportTarget) {
                    ExportTarget.DEVICE_FOLDER -> if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                        presentationResult.artifactCount
                    } else {
                        estimatedFileCount(presentationResult.successCount, settings)
                    }
                    ExportTarget.GOOGLE_DRIVE -> presentationResult.artifactCount
                    ExportTarget.API_ENDPOINT, ExportTarget.AGENT_DATA_GATEWAY, ExportTarget.MYSELF_MD -> 0
                },
                warningSummary = null,
                exportMode = presentationResult.exportMode,
                driveOperationId = presentationResult.retryDriveOperationIds.values.firstOrNull(),
            )
        )
        manualRunRecorded = true
        if (firstSuccess) milestones.record(MilestoneName.FIRST_EXPORT)

        // Successful manual export actions consume one free-tier use.
        var postExportMilestone: Int? = null
        if (ExportAccountingPolicy.shouldConsumeFreeExport(result, _uiState.value.isPurchased)) {
            if (fromSetup) settingsRepository.recordSetupExportUse() else settingsRepository.recordFreeExportUse()
            if (result.isFullSuccess) {
                postExportMilestone = FreemiumPolicy.guidanceMilestone(
                    usedCount = settingsRepository.getFreeExportsUsed(),
                    isUnlocked = _uiState.value.isPurchased,
                )
            }
        }
        if (presentationResult.isFullSuccess && presentationResult.target == ExportTarget.GOOGLE_DRIVE) {
            presentationResult.retryDriveOperationIds.values.toSet().forEach { operationId ->
                googleDriveExportOrchestrator.acknowledgeAfterHistory(operationId)
            }
        }

        // Review prompts use their own counter, separate from free-tier quota. Scheduled
        // workers count too; only this foreground success may ask Play. A failed Play
        // request starts a short retry cooldown; completion is reported by the UI.
        if (reviewPrompter.isAvailable && ExportAccountingPolicy.shouldCountForReviewPrompt(result)) {
            settingsRepository.recordReviewEligibleSuccess(LocalDate.now().toEpochDay())
            val insideFreeExportFlow = !_uiState.value.isPurchased &&
                FreemiumPolicy.remainingExports(settingsRepository.getFreeExportsUsed()) <= 0
            if (
                postExportMilestone == null &&
                !insideFreeExportFlow &&
                reviewRequestState == ReviewRequestState.IDLE &&
                _requestReview.subscriptionCount.value > 0
            ) {
                val nowEpochMillis = System.currentTimeMillis()
                val reviewState = settingsRepository.getReviewPromptState(nowEpochMillis)
                if (
                    ReviewPromptPolicy.shouldRequestReview(
                        state = reviewState,
                        currentAppVersionCode = BuildConfig.VERSION_CODE.toLong(),
                        nowEpochMillis = nowEpochMillis,
                    )
                ) {
                    reviewRequestState = ReviewRequestState.PENDING
                    if (_requestReview.tryEmit(Unit)) {
                        Timber.d("In-app review requested after ${reviewState.successfulExportCount} successful exports")
                    } else {
                        reviewRequestState = ReviewRequestState.IDLE
                    }
                }
            }
        }

        val folderUri = if (settings.exportTarget == ExportTarget.DEVICE_FOLDER) {
            settingsRepository.getExportFolderUri()
        } else null
        _uiState.update {
            it.copy(
                isExporting = false,
                lastResult = presentationResult,
                postExportMilestone = postExportMilestone,
                exportedFolderUri = if (presentationResult.artifactCount > 0) folderUri else null,
                profileExecutionIssue = null,
            )
        }

        if (result.toDiagnosticsSummary().shouldAutoDismiss) {
            // Auto-dismiss successful result badges after 5 seconds. Partial and failed
            // exports stay visible so users can inspect the diagnostics.
            dismissJob = viewModelScope.launch {
                delay(5_000)
                _uiState.update { it.copy(lastResult = null, exportedFolderUri = null) }
            }
        }
    }

    /** Ends a manual run that threw: the sheet shows a failed result and History records it. */
    private suspend fun finishFailedManualExport() {
        val state = _uiState.value
        if (manualRunRecorded) {
            // The run itself finished and is in History; only follow-up bookkeeping failed.
            _uiState.update { it.copy(isExporting = false) }
            return
        }
        val dates = if (state.settings.exportMode == ExportMode.RAW_SNAPSHOT) {
            listOf(state.startDate)
        } else {
            runCatching { ExportOrchestrator.dateRange(state.startDate, state.endDate) }
                .getOrNull()?.takeIf { it.isNotEmpty() } ?: listOf(state.startDate)
        }
        val failed = ExportResult(
            successCount = 0,
            totalCount = dates.size,
            failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.UNKNOWN) },
            target = state.settings.exportTarget,
            exportMode = state.settings.exportMode,
        )
        _uiState.update { it.copy(isExporting = false, lastResult = failed, profileExecutionIssue = null) }
        try {
            exportHistoryRepository.insertEntry(
                ExportHistoryEntry(
                    timestamp = System.currentTimeMillis(),
                    source = ExportSource.MANUAL,
                    dateRangeStart = state.startDate,
                    dateRangeEnd = state.endDate,
                    successCount = 0,
                    totalCount = failed.totalCount,
                    failureReason = failed.primaryFailureReason,
                    failedDateDetails = failed.failedDateDetails,
                    target = state.settings.exportTarget,
                    exportMode = state.settings.exportMode,
                ),
            )
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Timber.e(error, "Could not record failed manual export")
        }
    }

    fun buildPreview() {
        dismissJob?.cancel()
        val currentState = _uiState.value
        if (!currentState.previewEnabled) return
        // Preview is a dry run. Like iOS, it only needs readable health data and at least
        // one format; users can inspect output before choosing or configuring a destination.
        if (!currentState.hasPermissions || currentState.historyPermissionNeeded ||
            !currentState.hasSelectedFormat || !currentState.rawProviderSupported ||
            !currentState.rawSelectionReady) {
            return
        }

        exportJob = viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isPreviewing = true,
                    preview = null,
                    lastResult = null,
                    exportedFolderUri = null,
                    profileExecutionIssue = null,
                )
            }

            try {
                val settings = settingsRepository.getExportSettings()
                if (rejectConflictingFrontmatter(settings)) return@launch
                if (activeProfileRequiresRebind()) {
                    _uiState.update {
                        it.copy(
                            profileExecutionIssue =
                                ExportProfileExecutionIssue.DESTINATION_REBIND_REQUIRED,
                        )
                    }
                    return@launch
                }
                val dates = ExportOrchestrator.dateRange(_uiState.value.startDate, _uiState.value.endDate)
                val progress: (Int, Int, String) -> Unit = { current, total, dateStr ->
                    _uiState.update {
                        it.copy(
                            exportProgress = current,
                            exportTotal = total,
                            exportProgressDate = dateStr.toLocalDateOrNull(),
                        )
                    }
                }
                val preview = if (settings.exportMode == ExportMode.RAW_SNAPSHOT && settings.exportTarget != ExportTarget.MYSELF_MD) {
                    _uiState.update {
                        it.copy(
                            exportProgress = 0,
                            exportTotal = 1,
                            exportProgressDate = _uiState.value.startDate,
                        )
                    }
                    (rawSnapshotExportRunner?.previewRange(
                        startDate = _uiState.value.startDate,
                        endDate = _uiState.value.endDate,
                        settings = settings,
                        // Preview must not persist a precise-route grant without an explicit
                        // disclosure/authorization step. Consent remains export-only.
                        allowInteractiveRouteConsent = false,
                    ) ?: ExportPreview(
                        requestedDateCount = dates.size,
                        previewedDateCount = 0,
                        isTruncated = false,
                        days = listOf(
                            ExportPreviewDay(
                                date = _uiState.value.startDate,
                                failureReason = ExportFailureReason.UNKNOWN,
                                issues = listOf(
                                    ExportPreviewIssue(ExportPreviewIssueKind.RAW_PREVIEW_SERVICE_UNAVAILABLE),
                                ),
                                requestedDates = dates,
                            ),
                        ),
                        isRangeArtifact = true,
                    )).also { _uiState.update { state -> state.copy(exportProgress = 1) } }
                } else when (settings.exportTarget) {
                    ExportTarget.DEVICE_FOLDER -> ExportOrchestrator(healthRepository, exportRepository, rawSnapshotExportRunner)
                        .previewDates(dates, settings, onProgress = progress)
                    ExportTarget.API_ENDPOINT -> apiEndpointExportRunner?.previewDates(
                        dates = dates,
                        settings = settings,
                        onProgress = progress,
                    ) ?: ExportPreview(
                        requestedDateCount = dates.size,
                        previewedDateCount = 0,
                        isTruncated = false,
                        days = emptyList(),
                    )
                    // Renderer preview is destination-neutral and performs no Drive request.
                    ExportTarget.GOOGLE_DRIVE -> ExportOrchestrator(healthRepository, exportRepository)
                        .previewDates(dates, settings, onProgress = progress)
                    ExportTarget.AGENT_DATA_GATEWAY, ExportTarget.MYSELF_MD -> agentDataGatewayExportRunner?.previewDates(
                        dates = dates,
                        settings = settings,
                        onProgress = progress,
                    ) ?: ExportPreview(
                        requestedDateCount = dates.size,
                        previewedDateCount = 0,
                        isTruncated = false,
                        days = emptyList(),
                    )
                }

                _uiState.update { it.copy(preview = preview) }
            } finally {
                _uiState.update { it.copy(isPreviewing = false) }
            }
        }
    }

    private fun rejectConflictingFrontmatter(settings: ExportSettings): Boolean {
        val usesFrontmatter = settings.dailyNoteInjection.enabled ||
            settings.exportFormats.any { it == ExportFormat.MARKDOWN || it == ExportFormat.OBSIDIAN_BASES }
        val conflicts = settings.formatCustomization.frontmatterConfig.keyConflicts(settings.metricSelection.enabledMetrics)
        val conflict = settings.exportMode == ExportMode.COMPATIBILITY && usesFrontmatter && conflicts.isNotEmpty()
        if (conflict) _uiState.update {
            it.copy(frontmatterKeyConflict = true, frontmatterConflicts = conflicts,
                lastResult = null, preview = null, exportedFolderUri = null)
        }
        return conflict
    }

    fun dismissFrontmatterKeyConflict() {
        _uiState.update { it.copy(frontmatterKeyConflict = false, frontmatterConflicts = emptyList()) }
    }

    fun dismissPreview() {
        _uiState.update { it.copy(preview = null) }
    }

    fun dismissPostExportGuidance() {
        _uiState.update { it.copy(postExportMilestone = null) }
    }

    fun dismissResult() {
        dismissJob?.cancel()
        _uiState.update {
            it.copy(
                lastResult = null,
                exportedFolderUri = null,
                profileExecutionIssue = null,
            )
        }
    }

    private suspend fun activeProfileRequiresRebind(): Boolean =
        runCatchingCancellable {
            exportProfileRepository.activeSharedSetupV2ExecutionAccess() ==
                SharedSetupV2ProfileExecutionAccess.DestinationRebindRequired
        }.getOrDefault(true)

    fun cancelExport() {
        val state = _uiState.value
        if (!state.isExporting && !state.isPreviewing) return
        exportJob?.cancel()
        if (state.isPreviewing) {
            _uiState.update { it.copy(isPreviewing = false, preview = null) }
            return
        }
        val isRaw = state.settings.exportMode == ExportMode.RAW_SNAPSHOT
        val reason = if (isRaw) ExportFailureReason.RAW_CANCELLED else ExportFailureReason.UNKNOWN
        val total = if (isRaw) 1 else ExportOrchestrator.dateRange(state.startDate, state.endDate).size
        val cancelled = ExportResult(
            successCount = 0,
            totalCount = total,
            failedDateDetails = listOf(FailedDateDetail(state.startDate, reason)),
            wasCancelled = true,
            target = state.selectedTarget,
            exportMode = state.settings.exportMode,
        )
        _uiState.update { it.copy(isExporting = false, lastResult = cancelled) }
        viewModelScope.launch {
            exportHistoryRepository.insertEntry(
                ExportHistoryEntry(
                    timestamp = System.currentTimeMillis(),
                    source = ExportSource.MANUAL,
                    dateRangeStart = state.startDate,
                    dateRangeEnd = state.endDate,
                    successCount = 0,
                    totalCount = total,
                    failureReason = reason,
                    failedDateDetails = cancelled.failedDateDetails,
                    target = state.selectedTarget,
                    targetLabel = state.destinationLabel,
                    fileCount = 0,
                    warningSummary = null,
                    exportMode = state.settings.exportMode,
                ),
            )
        }
    }

    private fun estimatedFileCount(successCount: Int, settings: ExportSettings): Int =
        successCount * settings.selectedExportFormats.size

    private fun ExportResult.withoutProducerDiagnostics(): ExportResult = copy(
        failedDateDetails = failedDateDetails.map { it.copy(errorDetails = null) },
    )

    private fun String.toLocalDateOrNull(): LocalDate? =
        runCatching { LocalDate.parse(this) }.getOrNull()

    private suspend fun rescheduleAPIExportIfNeeded() {
        val settings = settingsRepository.getExportSettings()
        if (!settings.scheduleEnabled || settings.scheduledExportTarget != ExportTarget.API_ENDPOINT) return
        exportScheduler?.reconcile()
    }

    private fun refreshAPIAuthorizationStatus() {
        viewModelScope.launch {
            val authorizationConfigured = apiCredentialStore?.hasAuthorization() ?: false
            val requestHeadersConfigured = apiCredentialStore?.hasRequestHeaders() ?: false
            _uiState.update {
                it.copy(
                    apiAuthorizationConfigured = authorizationConfigured,
                    apiRequestHeadersConfigured = requestHeadersConfigured,
                )
            }
        }
    }

    fun refreshPermissions() {
        healthRefreshJob?.cancel()
        healthRefreshJob = viewModelScope.launch {
            val available = runCatchingCancellable { healthRepository.isAvailable() }
                .getOrElse {
                    _uiState.update { state ->
                        state.copy(
                            hasPermissions = false,
                            healthConnectActionError = HealthConnectActionError.ACCESS_CHECK_FAILED,
                        )
                    }
                    return@launch
                }

            if (!available) {
                _uiState.update {
                    it.copy(
                        healthConnectAvailable = false,
                        healthConnectNeedsSetup = false,
                        hasPermissions = false,
                        hasHistoricalReadPermission = false,
                        healthConnectActionError = it.healthConnectActionError
                            .takeUnless { error -> error == HealthConnectActionError.ACCESS_CHECK_FAILED },
                    )
                }
                return@launch
            }

            val hasPerms = runCatchingCancellable { healthRepository.hasPermissions() }
                .getOrElse {
                    _uiState.update { state ->
                        state.copy(
                            healthConnectAvailable = true,
                            healthConnectNeedsSetup = true,
                            hasPermissions = false,
                            healthConnectActionError = HealthConnectActionError.ACCESS_CHECK_FAILED,
                        )
                    }
                    return@launch
                }
            if (hasPerms) {
                settingsRepository.recordHealthPermissionGrantDateIfAbsent(LocalDate.now())
            }

            // A failed category check falls back to the any-permission status rather than an error.
            val blockedCategories = if (hasPerms) {
                runCatchingCancellable { healthRepository.blockedReadCategories() }.getOrDefault(emptySet())
            } else {
                emptySet()
            }

            val historicalResult = runCatchingCancellable {
                healthRepository.hasHistoricalReadPermission()
            }
            val hasHistoricalPerms = historicalResult.getOrDefault(false)
            val firstGrantDate = settingsRepository.getFirstHealthPermissionGrantDate()
            val refreshedAllTimeStart = if (hasHistoricalPerms && _uiState.value.allTimeSelected) {
                runCatchingCancellable { healthRepository.getEarliestDataDate() }.getOrNull()
            } else {
                null
            }
            _uiState.update {
                it.copy(
                    startDate = refreshedAllTimeStart ?: it.startDate,
                    healthConnectAvailable = true,
                    healthConnectNeedsSetup = false,
                    hasPermissions = hasPerms,
                    blockedReadCategories = blockedCategories,
                    hasHistoricalReadPermission = hasHistoricalPerms,
                    healthConnectActionError = if (historicalResult.isFailure) {
                        HealthConnectActionError.ACCESS_CHECK_FAILED
                    } else {
                        it.healthConnectActionError
                            .takeUnless { error -> error == HealthConnectActionError.ACCESS_CHECK_FAILED }
                    },
                    firstHealthPermissionGrantDate = firstGrantDate,
                )
            }
        }
    }

    fun reportHealthConnectActionError(error: HealthConnectActionError) {
        _uiState.update { it.copy(healthConnectActionError = error) }
    }

    fun clearHealthConnectActionError() {
        _uiState.update { it.copy(healthConnectActionError = null) }
    }
}
