package com.healthmd.presentation.export

import android.net.Uri
import com.google.common.truth.Truth.assertThat
import com.healthmd.BuildConfig
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportUploadResult
import com.healthmd.data.export.APIExportRequestHeader
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.health.HealthProviderDiagnosticsReporter
import com.healthmd.data.health.providers.HealthProviderCatalog
import com.healthmd.data.health.providers.HealthProviderConnectionManager
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.billing.FreemiumPolicy
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepDayAttributionOverride
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.review.ReviewPromptResult
import com.healthmd.domain.review.ReviewPrompter
import com.healthmd.presentation.common.HealthConnectActionError
import com.healthmd.presentation.settings.SettingsViewModel
import com.healthmd.rawexport.ExportMode
import com.healthmd.sharedsetup.SharedSetupV2ProfileExecutionAccess
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId

@OptIn(ExperimentalCoroutinesApi::class)
class ExportViewModelTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun permissionCheckFailureIsVisibleToTheUser() = runTest {
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(
                permissionError = IllegalStateException("Health Connect setup incomplete")
            )
        )

        advanceUntilIdle()

        assertThat(viewModel.uiState.value.hasPermissions).isFalse()
        assertThat(viewModel.uiState.value.healthConnectNeedsSetup).isTrue()
        assertThat(viewModel.uiState.value.healthConnectActionError)
            .isEqualTo(HealthConnectActionError.ACCESS_CHECK_FAILED)

        viewModel.clearHealthConnectActionError()
        assertThat(viewModel.uiState.value.healthConnectActionError).isNull()
    }

    @Test
    fun largeExportMissingHistoricalPermissionDoesNotExport() = runTest {
        val healthRepository = FakeHealthRepository(
            hasPermissions = true,
            hasHistoricalReadPermission = false,
        )
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()

        val today = LocalDate.now()
        viewModel.setStartDate(today.minusDays(89))
        viewModel.setEndDate(today)

        assertThat(viewModel.uiState.value.requiresHistoricalReadPermission).isTrue()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isTrue()

        viewModel.startExport()
        advanceUntilIdle()

        assertThat(healthRepository.fetchCalls).isEqualTo(0)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(historyRepository.entries).isEmpty()
        assertThat(viewModel.uiState.value.isExporting).isFalse()
    }

    @Test
    fun conflictingFrontmatterShowsActionableStateBeforeReadingOrWriting() = runTest {
        val configuration = com.healthmd.domain.model.FrontmatterConfiguration(
            fields = listOf(
                com.healthmd.domain.model.CustomFrontmatterField("workout_count", "same"),
                com.healthmd.domain.model.CustomFrontmatterField("workout_minutes", "same"),
            ),
        )
        val settings = FakeSettingsRepository(initialSettings = ExportSettings(
            formatCustomization = com.healthmd.domain.model.FormatCustomization(frontmatterConfig = configuration)))
        val health = FakeHealthRepository(hasPermissions = true)
        val exports = FakeExportRepository()
        val viewModel = createViewModel(healthRepository = health, exportRepository = exports, settingsRepository = settings)
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.frontmatterKeyConflict).isTrue()
        assertThat(viewModel.uiState.value.frontmatterConflicts.single().outputKey).isEqualTo("same")
        assertThat(viewModel.uiState.value.frontmatterConflicts.single().sources.map { it.originalKey })
            .containsExactly("workout_count", "workout_minutes").inOrder()
        assertThat(viewModel.uiState.value.isExporting).isFalse()
        assertThat(health.fetchCalls).isEqualTo(0)
        assertThat(exports.exportCalls).isEqualTo(0)
        viewModel.dismissFrontmatterKeyConflict()
        assertThat(viewModel.uiState.value.frontmatterKeyConflict).isFalse()
        assertThat(viewModel.uiState.value.frontmatterConflicts).isEmpty()
        viewModel.buildPreview()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.frontmatterKeyConflict).isTrue()
        assertThat(viewModel.uiState.value.isPreviewing).isFalse()
        assertThat(health.fetchCalls).isEqualTo(0)
        viewModel.dismissFrontmatterKeyConflict()
        val corrected = settings.getExportSettings().let { it.copy(formatCustomization = it.formatCustomization.copy(
            frontmatterConfig = configuration.copy(fields = configuration.fields.map { field -> field.copy(customKey = field.originalKey) }))) }
        settings.updateExportSettings(corrected)
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.frontmatterKeyConflict).isFalse()
        assertThat(exports.exportCalls).isEqualTo(1)
    }

    @Test
    fun unusedFrontmatterConflictsDoNotBlockJsonOnlyExports() = runTest {
        val config = com.healthmd.domain.model.FrontmatterConfiguration(fields = listOf(
            com.healthmd.domain.model.CustomFrontmatterField("workout_count", "same"),
            com.healthmd.domain.model.CustomFrontmatterField("workout_minutes", "same"),
        ))
        val settings = FakeSettingsRepository(initialSettings = ExportSettings(
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            formatCustomization = com.healthmd.domain.model.FormatCustomization(frontmatterConfig = config)))
        val exports = FakeExportRepository()
        val viewModel = createViewModel(healthRepository = FakeHealthRepository(hasPermissions = true),
            exportRepository = exports, settingsRepository = settings)
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.frontmatterKeyConflict).isFalse()
        assertThat(exports.exportCalls).isEqualTo(1)
    }

    @Test
    fun exportMomentStartsFromTheNewRunNotTheLastOne() = runTest {
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = FakeExportRepository(),
            exportHistoryRepository = FakeExportHistoryRepository(),
        )
        advanceUntilIdle()

        val today = LocalDate.now()
        viewModel.setStartDate(today)
        viewModel.setEndDate(today)
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.exportProgressDate).isEqualTo(today)

        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        healthRepository.fetchGate = gate
        viewModel.setStartDate(today.minusDays(6))
        viewModel.startExport()
        runCurrent()

        val state = viewModel.uiState.value
        assertThat(state.isExporting).isTrue()
        assertThat(state.exportProgress).isEqualTo(0)
        assertThat(state.exportTotal).isEqualTo(7)
        assertThat(state.exportProgressDate).isNull()
        gate.complete(Unit)
        advanceUntilIdle()
    }

    @Test
    fun cancellingAnAppendRunWithARangeSummaryLeavesOutTheDayBeingWritten() = runTest {
        val exportRepository = FakeExportRepository()
        val history = FakeExportHistoryRepository()
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            exportRepository = exportRepository,
            settingsRepository = FakeSettingsRepository(
                initialSettings = ExportSettings(generateRangeSummary = true, writeMode = WriteMode.APPEND),
            ),
            exportHistoryRepository = history,
        )
        advanceUntilIdle()
        val start = LocalDate.now().minusDays(3)
        viewModel.setStartDate(start)
        viewModel.setEndDate(start.plusDays(3))
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        exportRepository.writeGate = gate
        viewModel.startExport()
        runCurrent()
        assertThat(exportRepository.exportCalls).isEqualTo(1)

        viewModel.cancelExport()
        gate.complete(Unit)
        advanceUntilIdle()

        // The first day's write was finished, so a retry must not append it again.
        val unwritten = (1L..3L).map(start::plusDays)
        assertThat(exportRepository.exportCalls).isEqualTo(1)
        val result = viewModel.uiState.value.lastResult!!
        assertThat(ExportResultDays.retryRange(result)).isEqualTo(unwritten.first() to unwritten.last())
        assertThat(history.getAllEntries().first().single().failedDateDetails.map { it.date }).isEqualTo(unwritten)
    }

    @Test
    fun recentExportWithRegularPermissionsOnlyExports() = runTest {
        val healthRepository = FakeHealthRepository(
            hasPermissions = true,
            hasHistoricalReadPermission = false,
        )
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()

        val today = LocalDate.now()
        viewModel.setStartDate(today.minusDays(6))
        viewModel.setEndDate(today)

        assertThat(viewModel.uiState.value.requiresHistoricalReadPermission).isFalse()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isFalse()

        viewModel.startExport()
        advanceUntilIdle()

        assertThat(healthRepository.fetchCalls).isEqualTo(7)
        assertThat(exportRepository.exportCalls).isEqualTo(7)
        assertThat(historyRepository.entries).hasSize(1)
        assertThat(historyRepository.entries.single().successCount).isEqualTo(7)
        assertThat(historyRepository.entries.single().totalCount).isEqualTo(7)
    }

    @Test
    fun blockedImportedActiveProfileCannotPreviewOrExportUsingLiveSettings() = runTest {
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val profileRepository = mockk<ExportProfileRepository>()
        every { profileRepository.hasOpaqueProfileState } returns kotlinx.coroutines.flow.flowOf(false)
        coEvery { profileRepository.activeSharedSetupV2ExecutionAccess() } returns
            SharedSetupV2ProfileExecutionAccess.DestinationRebindRequired
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            exportHistoryRepository = historyRepository,
            exportProfileRepository = profileRepository,
        )
        advanceUntilIdle()

        viewModel.buildPreview()
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.profileExecutionIssue)
            .isEqualTo(ExportProfileExecutionIssue.DESTINATION_REBIND_REQUIRED)
        assertThat(viewModel.uiState.value.preview).isNull()
        assertThat(viewModel.uiState.value.lastResult?.isFailure).isTrue()
        assertThat(healthRepository.fetchCalls).isEqualTo(0)
        assertThat(exportRepository.previewCalls).isEqualTo(0)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(historyRepository.entries).isEmpty()
    }

    @Test
    fun previewDoesNotRequireAnExportDestination() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val exportRepository = FakeExportRepository()
        val settingsRepository = FakeSettingsRepository(initialFolderUri = null)
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
        )
        advanceUntilIdle()
        viewModel.setDateRange(today, today)

        viewModel.buildPreview()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.folderName).isNull()
        assertThat(viewModel.uiState.value.preview).isNotNull()
        assertThat(viewModel.uiState.value.preview?.totalFileCount).isEqualTo(1)
        assertThat(exportRepository.previewCalls).isEqualTo(1)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
    }

    @Test
    fun exportFromCompletedPreviewRunsOnceAndClearsPreview() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val settingsRepository = FakeSettingsRepository()
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()
        viewModel.setDateRange(today, today)

        viewModel.buildPreview()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.preview).isNotNull()

        viewModel.startExport()
        viewModel.startExport()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.preview).isNull()
        assertThat(exportRepository.previewCalls).isEqualTo(1)
        assertThat(exportRepository.exportCalls).isEqualTo(1)
        assertThat(historyRepository.entries).hasSize(1)
        assertThat(settingsRepository.getFreeExportsUsed()).isEqualTo(0)
    }

    @Test
    fun apiExportDoesNotRequireFolderAndRecordsApiHistoryAndAccounting() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val settingsRepository = FakeSettingsRepository(
            initialSettings = ExportSettings(
                exportTarget = ExportTarget.API_ENDPOINT,
                apiEndpointUrl = "https://api.example.com/healthmd",
            ),
            initialFolderUri = null,
        )
        var uploadCalls = 0
        val uploader = object : APIExportUploader {
            override suspend fun upload(
                endpointUrl: String,
                payload: String,
                authorizationHeader: String?,
                requestHeaders: List<APIExportRequestHeader>,
            ): APIExportUploadResult {
                uploadCalls++
                return APIExportUploadResult(202)
            }
        }
        val credentials = object : APIExportCredentialStore {
            override suspend fun authorizationHeader(): String? = null
            override suspend fun hasAuthorization(): Boolean = false
            override suspend fun saveAuthorization(value: String) = Unit
            override suspend fun clearAuthorization() = Unit
        }
        val jsonExporter = JsonExporter()
        val apiRunner = APIEndpointExportRunner(
            healthRepository = healthRepository,
            envelopeBuilder = APIExportEnvelopeBuilder(jsonExporter),
            jsonExporter = jsonExporter,
            uploader = uploader,
            credentialStore = credentials,
            // Keep envelope rendering on the virtual-time (Main) scheduler this test drives.
            renderDispatcher = Dispatchers.Main,
        )
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
            exportHistoryRepository = historyRepository,
            apiEndpointExportRunner = apiRunner,
        )
        advanceUntilIdle()
        viewModel.setDateRange(today, today)

        viewModel.startExport()
        advanceUntilIdle()

        assertThat(uploadCalls).isEqualTo(1)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(historyRepository.entries).hasSize(1)
        assertThat(historyRepository.entries.single().target).isEqualTo(ExportTarget.API_ENDPOINT)
        assertThat(historyRepository.entries.single().fileCount).isEqualTo(0)
        assertThat(settingsRepository.getFreeExportsUsed()).isEqualTo(0)
        assertThat(viewModel.uiState.value.exportedFolderUri).isNull()
    }

    @Test
    fun rawPreviewAndExportUseTheRawServiceWithoutCompatibilityHealthData() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(hasPermissions = true)
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val settingsRepository = FakeSettingsRepository(
            initialSettings = ExportSettings(exportMode = ExportMode.RAW_SNAPSHOT),
            initialFolderUri = null,
        )
        var rawExportCalls = 0
        var rawPreviewCalls = 0
        var rawExportInteractive: Boolean? = null
        var rawPreviewInteractive: Boolean? = null
        val rawService = object : RawSnapshotService {
            override suspend fun exportRange(
                startDate: LocalDate,
                endDate: LocalDate,
                settings: ExportSettings,
                target: ExportTarget,
                expectedDestinationFingerprint: String?,
                googleDriveDestinationId: String?,
                googleDriveProfileId: String?,
                googleDriveOperationId: String?,
                allowInteractiveRouteConsent: Boolean,
            ): ExportResult {
                rawExportCalls++
                rawExportInteractive = allowInteractiveRouteConsent
                return ExportResult(1, 1, target = target)
            }

            override suspend fun previewRange(
                startDate: LocalDate,
                endDate: LocalDate,
                settings: ExportSettings,
                allowInteractiveRouteConsent: Boolean,
            ): ExportPreview {
                rawPreviewCalls++
                rawPreviewInteractive = allowInteractiveRouteConsent
                return ExportPreview(
                    requestedDateCount = 3,
                    previewedDateCount = 3,
                    isTruncated = false,
                    days = listOf(
                        ExportPreviewDay(
                            date = startDate,
                            files = listOf(
                                ExportPreviewFile(
                                    format = ExportFormat.JSON,
                                    relativePath = "health/raw/snapshot.json",
                                    byteCount = 15,
                                    content = "{\"records\":[]}",
                                ),
                            ),
                            requestedDates = listOf(startDate, startDate.plusDays(1), endDate),
                        ),
                    ),
                    isRangeArtifact = true,
                )
            }
        }
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
            exportHistoryRepository = historyRepository,
            rawSnapshotService = rawService,
        )
        advanceUntilIdle()
        viewModel.setDateRange(today.minusDays(2), today)

        viewModel.buildPreview()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.folderName).isNull()
        assertThat(exportRepository.previewCalls).isEqualTo(0)
        assertThat(rawPreviewCalls).isEqualTo(1)
        assertThat(rawPreviewInteractive).isFalse()
        assertThat(viewModel.uiState.value.preview?.totalFileCount).isEqualTo(1)
        assertThat(viewModel.uiState.value.preview?.isRangeArtifact).isTrue()

        val folderUri = mockk<Uri>()
        every { folderUri.toString() } returns "content://health-md"
        viewModel.onFolderSelected(folderUri)
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()

        assertThat(rawExportCalls).isEqualTo(1)
        assertThat(rawExportInteractive).isTrue()
        assertThat(healthRepository.fetchCalls).isEqualTo(0)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(historyRepository.entries.single().totalCount).isEqualTo(1)
        assertThat(settingsRepository.getFreeExportsUsed()).isEqualTo(0)
    }

    @Test
    fun rangeInsideThirtyDaysFromTodayButOlderThanFirstGrantNeedsHistoricalPermission() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(
            hasPermissions = true,
            hasHistoricalReadPermission = false,
        )
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val settingsRepository = FakeSettingsRepository(
            initialFirstHealthPermissionGrantDate = today,
        )
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()

        viewModel.setStartDate(today.minusDays(30))
        viewModel.setEndDate(today.minusDays(26))

        assertThat(viewModel.uiState.value.requiresHistoricalReadPermission).isTrue()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isTrue()

        viewModel.startExport()
        advanceUntilIdle()

        assertThat(healthRepository.fetchCalls).isEqualTo(0)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(historyRepository.entries).isEmpty()
    }

    @Test
    fun allTimeStillNeedsHistoryAfterSwitchingToTodayAndBackWhenVisibleDataIsRecent() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(
            hasPermissions = true,
            hasHistoricalReadPermission = false,
            earliestDataDate = today.minusDays(6),
        )
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()

        viewModel.selectAllTime()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.allTimeSelected).isTrue()
        assertThat(viewModel.uiState.value.requiresHistoricalReadPermission).isTrue()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isTrue()

        viewModel.setDateRange(today, today)
        assertThat(viewModel.uiState.value.allTimeSelected).isFalse()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isFalse()

        viewModel.selectAllTime()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.startDate).isEqualTo(today.minusDays(6))
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isTrue()

        viewModel.buildPreview()
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()

        assertThat(healthRepository.fetchCalls).isEqualTo(0)
        assertThat(exportRepository.exportCalls).isEqualTo(0)
        assertThat(exportRepository.previewCalls).isEqualTo(0)
        assertThat(historyRepository.entries).isEmpty()
    }

    @Test
    fun allTimeWithHistoryPermissionExportsReadableData() = runTest {
        val today = LocalDate.now()
        val healthRepository = FakeHealthRepository(
            hasPermissions = true,
            hasHistoricalReadPermission = true,
            earliestDataDate = today.minusDays(6),
        )
        val exportRepository = FakeExportRepository()
        val historyRepository = FakeExportHistoryRepository()
        val viewModel = createViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            exportHistoryRepository = historyRepository,
        )
        advanceUntilIdle()

        viewModel.selectAllTime()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.allTimeSelected).isTrue()
        assertThat(viewModel.uiState.value.requiresHistoricalReadPermission).isTrue()
        assertThat(viewModel.uiState.value.historyPermissionNeeded).isFalse()

        viewModel.startExport()
        advanceUntilIdle()

        assertThat(healthRepository.fetchCalls).isEqualTo(7)
        assertThat(exportRepository.exportCalls).isEqualTo(7)
        assertThat(historyRepository.entries).hasSize(1)
    }

    @Test
    fun bothResetActionsUseNewInstallAnalyticalDefaults() = runTest {
        val frozen = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://example.test/raw",
            formatCustomization = FormatCustomization(
                compatibilitySchemaProfile = CompatibilitySchemaProfile.IOS_V4_FROZEN,
            ),
        )
        val exportSettings = FakeSettingsRepository(initialSettings = frozen)
        val exportViewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            settingsRepository = exportSettings,
        )
        advanceUntilIdle()

        exportViewModel.resetSettings()
        advanceUntilIdle()

        val exportReset = exportSettings.getExportSettings()
        assertThat(exportReset.formatCustomization.compatibilitySchemaProfile)
            .isEqualTo(CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5)
        assertThat(exportReset.formatCustomization.includeAndroidNativeFields).isTrue()
        assertThat(exportReset.exportTarget).isEqualTo(ExportTarget.API_ENDPOINT)
        assertThat(exportReset.apiEndpointUrl).isEqualTo("https://example.test/raw")
        // An existing install keeps its entry folders (#1117).
        assertThat(exportReset.individualTracking.iphoneCategoryNames).isFalse()

        val settingsRepository = FakeSettingsRepository(initialSettings = frozen)
        val settingsViewModel = SettingsViewModel(
            settingsRepository,
            mockk<HealthProviderCatalog>(relaxed = true),
            mockk<HealthProviderConnectionManager>(relaxed = true),
            mockk<HealthProviderDiagnosticsReporter>(relaxed = true),
            FakeBillingRepository(),
            DistributionPolicy.play(),
        )
        settingsViewModel.resetSettings()
        advanceUntilIdle()

        val settingsReset = settingsRepository.getExportSettings()
        assertThat(settingsReset.formatCustomization.compatibilitySchemaProfile)
            .isEqualTo(CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5)
        assertThat(settingsReset.formatCustomization.includeAndroidNativeFields).isTrue()
        assertThat(settingsReset.individualTracking.iphoneCategoryNames).isFalse()
    }

    /** Two earlier full successes on an earlier day: the next one meets the 3-on-2-days threshold. */
    private fun reviewReadySettings(
        initialLastReviewAttemptEpochMillis: Long? = null,
        initialLastReviewAttemptVersionCode: Long? = null,
        initialLastReviewFailureEpochMillis: Long? = null,
    ) = FakeSettingsRepository(
        initialSuccessfulExportCount = 2,
        initialFreeExportsUsed = 3,
        initialLastReviewAttemptEpochMillis = initialLastReviewAttemptEpochMillis,
        initialExtraSuccessDays = 1,
        initialLastReviewFailureEpochMillis = initialLastReviewFailureEpochMillis,
        initialLastReviewAttemptVersionCode = initialLastReviewAttemptVersionCode,
    )

    private suspend fun TestScope.reviewRequestsAfterExports(
        settingsRepository: FakeSettingsRepository,
        exports: Int = 1,
        collect: Boolean = true,
        afterEachExport: (ExportViewModel) -> Unit = {},
    ): List<Unit> {
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            settingsRepository = settingsRepository,
        )
        advanceUntilIdle()
        val reviewRequests = mutableListOf<Unit>()
        val collector = if (collect) {
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                viewModel.requestReview.toList(reviewRequests)
            }
        } else null
        repeat(exports) {
            viewModel.startExport()
            advanceUntilIdle()
            afterEachExport(viewModel)
            advanceUntilIdle()
        }
        collector?.cancel()
        return reviewRequests
    }

    @Test
    fun thirdFullSuccessOnSecondDayRequestsReview() = runTest {
        val settingsRepository = reviewReadySettings()
        assertThat(reviewRequestsAfterExports(settingsRepository)).hasSize(1)
        assertThat(settingsRepository.successfulExportCount).isEqualTo(3)
        assertThat(settingsRepository.lastReviewAttemptEpochMillis).isNull()
    }

    @Test
    fun manySuccessesOnOneDayDoNotRequestReview() = runTest {
        val settingsRepository = FakeSettingsRepository(initialSuccessfulExportCount = 5, initialFreeExportsUsed = 3)
        assertThat(reviewRequestsAfterExports(settingsRepository, exports = 2)).isEmpty()
        assertThat(settingsRepository.successDayCount).isEqualTo(1)
    }

    @Test
    fun noForegroundCollectorMeansNoRequestButSuccessStillCounts() = runTest {
        val settingsRepository = reviewReadySettings()
        assertThat(reviewRequestsAfterExports(settingsRepository, collect = false)).isEmpty()
        assertThat(settingsRepository.successfulExportCount).isEqualTo(3)
        assertThat(settingsRepository.lastReviewFailureEpochMillis).isNull()
    }

    @Test
    fun failedPlayRequestWaitsForShortRetryCooldown() = runTest {
        val settingsRepository = reviewReadySettings()
        val requests = reviewRequestsAfterExports(settingsRepository, exports = 2) { it.onReviewRequestFailed() }
        assertThat(requests).hasSize(1)
        assertThat(settingsRepository.lastReviewFailureEpochMillis).isNotNull()
        assertThat(settingsRepository.lastReviewAttemptEpochMillis).isNull()
    }

    @Test
    fun failedPlayRequestRetriesAfterRetryCooldown() = runTest {
        val oldFailure = System.currentTimeMillis() - Duration.ofDays(8).toMillis()
        val settingsRepository = reviewReadySettings(initialLastReviewFailureEpochMillis = oldFailure)
        assertThat(reviewRequestsAfterExports(settingsRepository)).hasSize(1)
    }

    @Test
    fun completedReviewFlowRecordsAttemptAndVersionAndStartsCooldown() = runTest {
        val settingsRepository = reviewReadySettings()
        val completedAt = System.currentTimeMillis()
        val requests = reviewRequestsAfterExports(settingsRepository, exports = 2) {
            it.onReviewFlowCompleted(completedAt)
        }
        assertThat(requests).hasSize(1)
        assertThat(settingsRepository.lastReviewAttemptEpochMillis).isEqualTo(completedAt)
        assertThat(settingsRepository.lastReviewAttemptVersionCode).isEqualTo(BuildConfig.VERSION_CODE.toLong())
    }

    @Test
    fun recentReviewAttemptSuppressesPrompt() = runTest {
        val recentAttempt = System.currentTimeMillis() - Duration.ofDays(1).toMillis()
        val settingsRepository = reviewReadySettings(initialLastReviewAttemptEpochMillis = recentAttempt)
        assertThat(reviewRequestsAfterExports(settingsRepository)).isEmpty()
    }

    @Test
    fun elapsedCooldownOnSameVersionDoesNotPrompt() = runTest {
        val oldAttempt = System.currentTimeMillis() - Duration.ofDays(121).toMillis()
        val settingsRepository = reviewReadySettings(
            initialLastReviewAttemptEpochMillis = oldAttempt,
            initialLastReviewAttemptVersionCode = BuildConfig.VERSION_CODE.toLong(),
        )
        assertThat(reviewRequestsAfterExports(settingsRepository)).isEmpty()
    }

    @Test
    fun elapsedCooldownOnNewVersionAllowsAnotherPrompt() = runTest {
        val oldAttempt = System.currentTimeMillis() - Duration.ofDays(121).toMillis()
        val settingsRepository = reviewReadySettings(
            initialLastReviewAttemptEpochMillis = oldAttempt,
            initialLastReviewAttemptVersionCode = BuildConfig.VERSION_CODE.toLong() - 1,
        )
        assertThat(reviewRequestsAfterExports(settingsRepository)).hasSize(1)
    }

    @Test
    fun unpaidUserCanCompleteFirstExportButCannotStartAnother() = runTest {
        val health = FakeHealthRepository(hasPermissions = true)
        val exports = FakeExportRepository()
        val viewModel = createViewModel(
            healthRepository = health,
            exportRepository = exports,
            entitlementRepository = FakeBillingRepository(initialUnlocked = false, verifiedAccess = true),
        )
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(exports.exportCalls).isEqualTo(1)
        assertThat(viewModel.uiState.value.freeExportsRemaining).isEqualTo(0)
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(exports.exportCalls).isEqualTo(1)
        assertThat(viewModel.uiState.value.isPurchased).isFalse()
    }

    @Test
    fun setupSaveLeavesOneFreeExportAndASecondSetupSaveSpendsIt() = runTest {
        val exports = FakeExportRepository()
        val settings = FakeSettingsRepository()
        settings.setOnboardingCompleted(false)
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            exportRepository = exports,
            settingsRepository = settings,
            entitlementRepository = FakeBillingRepository(initialUnlocked = false, verifiedAccess = true),
        )
        advanceUntilIdle()
        viewModel.startExport(fromSetup = true)
        advanceUntilIdle()
        assertThat(exports.exportCalls).isEqualTo(1)
        assertThat(viewModel.uiState.value.freeExportsRemaining).isEqualTo(1)

        viewModel.startExport(fromSetup = true)
        advanceUntilIdle()
        assertThat(exports.exportCalls).isEqualTo(2)
        assertThat(viewModel.uiState.value.freeExportsRemaining).isEqualTo(0)

        viewModel.startExport(fromSetup = true)
        advanceUntilIdle()
        assertThat(exports.exportCalls).isEqualTo(2)
    }

    @Test
    fun ordinaryExportNeverUsesTheSetupAllowance() = runTest {
        val settings = FakeSettingsRepository()
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            exportRepository = FakeExportRepository(),
            settingsRepository = settings,
            entitlementRepository = FakeBillingRepository(initialUnlocked = false, verifiedAccess = true),
        )
        advanceUntilIdle()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.freeExportsRemaining).isEqualTo(0)
    }

    @Test
    fun expiredSubscriptionIsRecheckedBeforeExportAndNeverPersistedAsLifetime() = runTest {
        val health = FakeHealthRepository(hasPermissions = true)
        val exports = FakeExportRepository()
        val settings = FakeSettingsRepository()
        val viewModel = createViewModel(
            healthRepository = health,
            exportRepository = exports,
            settingsRepository = settings,
            entitlementRepository = FakeBillingRepository(initialUnlocked = true, permanent = false, verifiedAccess = false),
        )
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.isPurchased).isTrue()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(settings.isPurchased.first()).isFalse()
        assertThat(health.fetchCalls).isEqualTo(0)
        assertThat(exports.exportCalls).isEqualTo(0)
    }

    @Test
    fun stalePersistedLifetimeFlagCannotBypassFreshExportAdmission() = runTest {
        val health = FakeHealthRepository(hasPermissions = true)
        val exports = FakeExportRepository()
        val settings = FakeSettingsRepository()
        settings.setPurchased(true)
        val viewModel = createViewModel(
            healthRepository = health,
            exportRepository = exports,
            settingsRepository = settings,
            entitlementRepository = FakeBillingRepository(initialUnlocked = true, permanent = false, verifiedAccess = false),
        )
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.isPurchased).isTrue()
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(health.fetchCalls).isEqualTo(0)
        assertThat(exports.exportCalls).isEqualTo(0)
        assertThat(viewModel.uiState.value.isPurchased).isFalse()
    }

    /** Onboarding's "Save 7 notes to Google Drive/…" is this manual export with a Drive-bound profile. */
    @Test
    fun driveBoundProfileExportsThroughTheDriveOrchestratorRecordsHistoryAndConsumesTheFreeExport() = runTest {
        io.mockk.mockkObject(com.healthmd.data.drive.GoogleDriveConfiguration)
        try {
            every { com.healthmd.data.drive.GoogleDriveConfiguration.isConfigured(any()) } returns true
            val today = LocalDate.now()
            val destination = com.healthmd.data.drive.GoogleDriveDestination(
                id = "drive-1", accountReferenceId = "account-1", permissionId = "perm", folderId = "folder",
                accountLabel = "Google account", folderLabel = "Health",
                capabilities = com.healthmd.data.drive.GoogleDriveFolderCapabilities(canAddChildren = true),
                lastValidatedAtEpochMillis = 0L,
            )
            val profile = com.healthmd.domain.model.ExportProfile(
                id = "daily", name = "Daily note", settingsSnapshotJson = "{}", target = ExportTarget.GOOGLE_DRIVE,
                destinationId = "drive-1", createdAtEpochMillis = 0L, updatedAtEpochMillis = 0L,
            )
            val profiles = mockk<ExportProfileRepository> {
                every { hasOpaqueProfileState } returns kotlinx.coroutines.flow.flowOf(false)
                coEvery { activeSharedSetupV2ExecutionAccess() } returns SharedSetupV2ProfileExecutionAccess.Allowed
                coEvery { getActiveProfile() } returns profile
            }
            val orchestrator = mockk<com.healthmd.data.drive.GoogleDriveExportOrchestrator>(relaxed = true)
            coEvery {
                orchestrator.exportDates(any(), any(), "drive-1", "daily", "manual", any(), any(), any())
            } answers {
                ExportResult(1, 1, target = ExportTarget.GOOGLE_DRIVE, artifactCount = 1,
                    retryDriveOperationIds = mapOf(today to arg<String>(5)))
            }
            val history = FakeExportHistoryRepository()
            val settings = FakeSettingsRepository(
                initialSettings = ExportSettings(exportTarget = ExportTarget.GOOGLE_DRIVE, scheduledExportTarget = ExportTarget.GOOGLE_DRIVE),
                initialFolderUri = null,
            )
            val viewModel = createViewModel(
                healthRepository = FakeHealthRepository(hasPermissions = true),
                settingsRepository = settings,
                exportProfileRepository = profiles,
                entitlementRepository = FakeBillingRepository(initialUnlocked = false, verifiedAccess = true),
                exportHistoryRepository = history,
                googleDriveExportOrchestrator = orchestrator,
                googleDriveSelectedId = "drive-1",
                googleDriveDestinationStore = mockk(relaxed = true) { coEvery { find("drive-1") } returns destination },
            )
            advanceUntilIdle()
            viewModel.setDateRange(today, today)

            viewModel.startExport()
            advanceUntilIdle()

            io.mockk.coVerify(exactly = 1) {
                orchestrator.exportDates(any(), any(), "drive-1", "daily", "manual", any(), any(), any())
            }
            assertThat(history.entries.single().target).isEqualTo(ExportTarget.GOOGLE_DRIVE)
            assertThat(history.entries.single().targetLabel).isEqualTo("Health")
            assertThat(settings.getFreeExportsUsed()).isEqualTo(1)
            io.mockk.coVerify { orchestrator.acknowledgeAfterHistory(any()) }
        } finally {
            io.mockk.unmockkObject(com.healthmd.data.drive.GoogleDriveConfiguration)
        }
    }

    @Test
    fun manualExportThatThrowsEndsAsAFailedRunInsteadOfCrashing() = runTest {
        // #339: an exception escaping the export coroutine used to crash the app. Before this
        // fix runTest failed here with the uncaught exception.
        val history = mockk<ExportHistoryRepository>(relaxed = true) {
            coEvery { insertEntry(any()) } throws IllegalStateException("history store unavailable")
        }
        val viewModel = createViewModel(
            healthRepository = FakeHealthRepository(hasPermissions = true),
            exportHistoryRepository = history,
        )
        advanceUntilIdle()
        val today = LocalDate.now()
        viewModel.setDateRange(today, today)

        viewModel.startExport()
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertThat(state.isExporting).isFalse()
        assertThat(state.lastResult?.successCount).isEqualTo(0)
        assertThat(state.lastResult?.failedDateDetails?.map { it.date }).containsExactly(today)

        // Run again: the guard is released, so a retry starts a new run rather than wedging.
        viewModel.startExport()
        advanceUntilIdle()
        assertThat(viewModel.uiState.value.isExporting).isFalse()
        io.mockk.coVerify(exactly = 4) { history.insertEntry(any()) }
    }

    private fun allowedProfileRepository() = mockk<ExportProfileRepository> {
        every { hasOpaqueProfileState } returns kotlinx.coroutines.flow.flowOf(false)
        coEvery { activeSharedSetupV2ExecutionAccess() } returns
            SharedSetupV2ProfileExecutionAccess.Allowed
    }

    private fun createViewModel(
        healthRepository: HealthRepository,
        exportRepository: ExportRepository = FakeExportRepository(),
        settingsRepository: SettingsRepository = FakeSettingsRepository(),
        exportProfileRepository: ExportProfileRepository = allowedProfileRepository(),
        entitlementRepository: EntitlementRepository = FakeBillingRepository(),
        exportHistoryRepository: ExportHistoryRepository = FakeExportHistoryRepository(),
        apiEndpointExportRunner: APIEndpointExportRunner? = null,
        rawSnapshotService: RawSnapshotService? = null,
        googleDriveExportOrchestrator: com.healthmd.data.drive.GoogleDriveExportOrchestrator = mockk(relaxed = true),
        googleDriveSelectedId: String? = null,
        googleDriveDestinationStore: com.healthmd.data.drive.GoogleDriveDestinationStore = mockk(relaxed = true),
    ): ExportViewModel {
        val fileExportManager = mockk<FileExportManager>(relaxed = true)
        every { fileExportManager.getFolderDisplayName(any()) } returns "Health.md"

        return ExportViewModel(
            healthRepository = healthRepository,
            exportRepository = exportRepository,
            settingsRepository = settingsRepository,
            exportProfileRepository = exportProfileRepository,
            entitlementRepository = entitlementRepository,
            distributionPolicy = DistributionPolicy.play(),
            reviewPrompter = FakeReviewPrompter(),
            exportHistoryRepository = exportHistoryRepository,
            fileExportManager = fileExportManager,
            apiEndpointExportRunner = apiEndpointExportRunner,
            rawSnapshotExportRunner = rawSnapshotService,
            googleDriveExportOrchestrator = googleDriveExportOrchestrator,
            googleDriveSelectionStore = mockk(relaxed = true) {
                every { destinationId } returns kotlinx.coroutines.flow.flowOf(googleDriveSelectedId)
            },
            googleDriveDestinationStore = googleDriveDestinationStore,
        )
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class MainDispatcherRule(
    private val testDispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) {
        Dispatchers.setMain(testDispatcher)
    }

    override fun finished(description: Description) {
        Dispatchers.resetMain()
    }
}

private class FakeHealthRepository(
    private val hasPermissions: Boolean = true,
    private val hasHistoricalReadPermission: Boolean = true,
    private val earliestDataDate: LocalDate? = null,
    private val permissionError: Throwable? = null,
) : HealthRepository {
    var fetchCalls = 0
        private set

    /** When set, each fetch waits on it, holding an export mid-run. */
    var fetchGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    override suspend fun resolveCaptureContext(
        zoneId: ZoneId,
        sleepDayAttributionOverride: SleepDayAttributionOverride,
    ) = AndroidCaptureContext(
        zoneId,
        (sleepDayAttributionOverride as? SleepDayAttributionOverride.Value)?.attribution
            ?: SleepDayAttribution.DEFAULT,
    )

    override suspend fun fetchHealthData(date: LocalDate): HealthData {
        fetchCalls++
        fetchGate?.await()
        return HealthData(
            date = date,
            activity = ActivityData(steps = 1),
        )
    }

    override suspend fun isAvailable(): Boolean = true

    override suspend fun hasPermissions(): Boolean =
        permissionError?.let { throw it } ?: hasPermissions

    override suspend fun hasHistoricalReadPermission(): Boolean = hasHistoricalReadPermission

    override suspend fun hasBackgroundReadPermission(): Boolean = true

    override suspend fun getEarliestDataDate(): LocalDate? = earliestDataDate

    override fun isBeforeFirstUnlock(): Boolean = false
}

private class FakeExportRepository : ExportRepository {
    /** When set, each day's write waits on it. */
    var writeGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    var exportCalls = 0
        private set
    var previewCalls = 0
        private set

    override suspend fun exportHealthData(data: HealthData, settings: ExportSettings): Boolean {
        exportCalls++
        writeGate?.await()
        return true
    }

    override suspend fun previewHealthData(data: HealthData, settings: ExportSettings): ExportPreviewDay {
        previewCalls++
        return ExportPreviewDay(
            date = data.date,
            files = listOf(
                ExportPreviewFile(
                    format = ExportFormat.MARKDOWN,
                    relativePath = "health/${data.date}.md",
                    byteCount = 7,
                    content = "preview",
                )
            ),
        )
    }

    override suspend fun hasExportFolder(): Boolean = true

    override fun getExportFolderName(): String? = "Health.md"
}

private class FakeSettingsRepository(
    initialFirstHealthPermissionGrantDate: LocalDate? = null,
    initialSettings: ExportSettings = ExportSettings(),
    initialFolderUri: String? = "content://health-md",
    initialSuccessfulExportCount: Int = 0,
    initialFreeExportsUsed: Int = 0,
    initialLastReviewAttemptEpochMillis: Long? = null,
    /** Distinct success days already behind the initial count (none by default). */
    private val initialExtraSuccessDays: Int = 0,
    initialLastReviewFailureEpochMillis: Long? = null,
    initialLastReviewAttemptVersionCode: Long? = null,
) : SettingsRepository {
    private val exportSettingsState = MutableStateFlow(initialSettings)
    private val exportFolderUriState = MutableStateFlow(initialFolderUri)
    private val freeExportsUsedState = MutableStateFlow(initialFreeExportsUsed)
    private val isPurchasedState = MutableStateFlow(false)
    private val hasCompletedOnboardingState = MutableStateFlow(true)
    private val selectedHealthProviderIdState = MutableStateFlow("health_connect")
    private val connectedHealthProviderIdsState = MutableStateFlow(setOf("health_connect"))
    private val firstHealthPermissionGrantDateState = MutableStateFlow(initialFirstHealthPermissionGrantDate)
    private val lastPresentedReleaseVersionState = MutableStateFlow<String?>(null)
    var successfulExportCount = initialSuccessfulExportCount
        private set
    var lastReviewAttemptEpochMillis = initialLastReviewAttemptEpochMillis
        private set
    var lastReviewAttemptVersionCode: Long? = initialLastReviewAttemptVersionCode
        private set
    var lastReviewFailureEpochMillis: Long? = initialLastReviewFailureEpochMillis
        private set
    private val reviewSuccessDays = mutableSetOf<Long>()
    var successDayCount = initialExtraSuccessDays
        private set

    override val exportSettings: Flow<ExportSettings> = exportSettingsState
    override val exportFolderUri: Flow<String?> = exportFolderUriState
    override val freeExportsUsed: Flow<Int> = freeExportsUsedState
    override val freeExportsRemaining: Flow<Int> = freeExportsUsedState.map { FreemiumPolicy.remainingExports(it) }
    override val isPurchased: Flow<Boolean> = isPurchasedState
    override val hasCompletedOnboarding: Flow<Boolean> = hasCompletedOnboardingState
    override val selectedHealthProviderId: Flow<String> = selectedHealthProviderIdState
    override val connectedHealthProviderIds: Flow<Set<String>> = connectedHealthProviderIdsState
    override val firstHealthPermissionGrantDate: Flow<LocalDate?> = firstHealthPermissionGrantDateState
    override val lastPresentedReleaseVersion: Flow<String?> = lastPresentedReleaseVersionState

    override suspend fun updateExportSettings(settings: ExportSettings) {
        exportSettingsState.value = settings
    }

    override suspend fun getExportSettings(): ExportSettings = exportSettingsState.value

    override suspend fun saveExportFolderUri(uri: String) {
        exportFolderUriState.value = uri
    }

    override suspend fun getExportFolderUri(): String? = exportFolderUriState.value

    override suspend fun recordFreeExportUse() {
        freeExportsUsedState.value = FreemiumPolicy.sanitizedUsedCount(freeExportsUsedState.value + 1)
    }

    private var setupExportUsed = false

    override suspend fun recordSetupExportUse() {
        if (FreemiumPolicy.isSetupExportAvailable(setupExportUsed, hasCompletedOnboardingState.value, getFreeExportsUsed())) {
            setupExportUsed = true
        } else {
            recordFreeExportUse()
        }
    }

    override suspend fun decrementFreeExports() {
        recordFreeExportUse()
    }

    override suspend fun resetFreeExports() {
        freeExportsUsedState.value = 0
    }

    override suspend fun getFreeExportsUsed(): Int = freeExportsUsedState.value

    override suspend fun getFreeExportsRemaining(): Int = FreemiumPolicy.remainingExports(freeExportsUsedState.value)

    override suspend fun setPurchased(purchased: Boolean) {
        isPurchasedState.value = purchased
    }

    override suspend fun resolveOnboardingCompletion(): Boolean =
        hasCompletedOnboardingState.value

    override suspend fun setOnboardingCompleted(completed: Boolean) {
        hasCompletedOnboardingState.value = completed
    }

    override suspend fun getSuccessfulExportCount(): Int = successfulExportCount

    private val successfulOperationIds = mutableSetOf<String>()
    override suspend fun recordSuccessfulExportOnce(operationId: String): Boolean {
        if (!successfulOperationIds.add(operationId)) return false
        recordReviewEligibleSuccess(java.time.LocalDate.now().toEpochDay())
        return true
    }

    override suspend fun recordReviewEligibleSuccess(epochDay: Long) {
        successfulExportCount++
        if (reviewSuccessDays.add(epochDay)) successDayCount = reviewSuccessDays.size + initialExtraSuccessDays
    }

    var scheduledReviewMomentPending: Boolean = false

    override suspend fun recordScheduledReviewSuccess(epochDay: Long) {
        recordReviewEligibleSuccess(epochDay)
        scheduledReviewMomentPending = true
    }

    override suspend fun takeScheduledReviewMoment(): Boolean =
        scheduledReviewMomentPending.also { scheduledReviewMomentPending = false }

    override suspend fun getReviewPromptState(migrationEpochMillis: Long) =
        com.healthmd.domain.export.ReviewPromptState(
            successfulExportCount = successfulExportCount,
            successDayCount = successDayCount,
            lastAttemptEpochMillis = lastReviewAttemptEpochMillis,
            lastAttemptAppVersionCode = lastReviewAttemptVersionCode,
            lastFailedRequestEpochMillis = lastReviewFailureEpochMillis,
        )

    override suspend fun recordReviewAttempt(epochMillis: Long, appVersionCode: Long) {
        lastReviewAttemptEpochMillis = epochMillis
        lastReviewAttemptVersionCode = appVersionCode
        lastReviewFailureEpochMillis = null
    }

    override suspend fun recordReviewRequestFailure(epochMillis: Long) {
        lastReviewFailureEpochMillis = epochMillis
    }

    override suspend fun getSelectedHealthProviderId(): String = selectedHealthProviderIdState.value

    override suspend fun setSelectedHealthProviderId(providerId: String) {
        selectedHealthProviderIdState.value = providerId
    }

    override suspend fun getConnectedHealthProviderIds(): Set<String> = connectedHealthProviderIdsState.value

    override suspend fun setHealthProviderConnected(providerId: String, connected: Boolean) {
        connectedHealthProviderIdsState.value = if (connected) {
            connectedHealthProviderIdsState.value + providerId
        } else {
            connectedHealthProviderIdsState.value - providerId
        }
    }

    override suspend fun getFirstHealthPermissionGrantDate(): LocalDate? = firstHealthPermissionGrantDateState.value

    override suspend fun recordHealthPermissionGrantDateIfAbsent(date: LocalDate) {
        if (firstHealthPermissionGrantDateState.value == null) {
            firstHealthPermissionGrantDateState.value = date
        }
    }

    override suspend fun getLastPresentedReleaseVersion(): String? = lastPresentedReleaseVersionState.value

    override suspend fun setLastPresentedReleaseVersion(version: String) {
        lastPresentedReleaseVersionState.value = version
    }
}

private class FakeBillingRepository(
    initialUnlocked: Boolean = true,
    permanent: Boolean = initialUnlocked,
    private val verifiedAccess: Boolean = initialUnlocked,
) : EntitlementRepository {
    override val isUnlocked: StateFlow<Boolean> = MutableStateFlow(initialUnlocked).asStateFlow()
    override val isPermanentlyUnlocked: StateFlow<Boolean> = MutableStateFlow(permanent).asStateFlow()
    override suspend fun verifyAccess(): Boolean = verifiedAccess
    override fun refresh() = Unit
    override fun debugSetUnlocked(unlocked: Boolean) = Unit
    override fun debugReset() = Unit
}

private class FakeReviewPrompter : ReviewPrompter {
    override val isAvailable: Boolean = true
    override suspend fun prompt(activity: android.app.Activity): ReviewPromptResult =
        ReviewPromptResult.Completed
}

private class FakeExportHistoryRepository : ExportHistoryRepository {
    val entries = mutableListOf<ExportHistoryEntry>()

    override fun getAllEntries(): Flow<List<ExportHistoryEntry>> = MutableStateFlow(entries)

    override suspend fun insertEntry(entry: ExportHistoryEntry) {
        entries += entry
    }

    override suspend fun deleteEntry(id: Long) = Unit

    override suspend fun clearAll() {
        entries.clear()
    }
}
