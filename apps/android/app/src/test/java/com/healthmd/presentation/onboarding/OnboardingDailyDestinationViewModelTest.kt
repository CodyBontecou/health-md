package com.healthmd.presentation.onboarding

import android.app.Activity
import android.app.Application
import android.net.Uri
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.drive.GoogleDriveAuthorizationManager
import com.healthmd.data.drive.GoogleDriveDestination
import com.healthmd.data.drive.GoogleDriveErrorId
import com.healthmd.data.drive.GoogleDriveFolderCapabilities
import com.healthmd.data.drive.GoogleDriveReadiness
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.data.settings.SavedAPIEndpointCoordinator
import com.healthmd.domain.billing.SubscriptionStatus
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.SavedAPIEndpoint
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.MainDispatcherRule
import com.healthmd.presentation.common.HealthConnectActionError
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** #1172: Make it daily turns the schedule on only when the Daily note has somewhere to go. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class OnboardingDailyDestinationViewModelTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private val folderUri = "content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FVault"
    private val endpoint = mockk<SavedAPIEndpoint>(relaxed = true) { every { name } returns "Home" }
    private val drive = GoogleDriveDestination(
        id = "drive-1", accountReferenceId = "account-1", permissionId = "perm", folderId = "folder",
        accountLabel = "Google account", folderLabel = "Health",
        capabilities = GoogleDriveFolderCapabilities(canAddChildren = true), lastValidatedAtEpochMillis = 0L,
    )

    private val unlocked = MutableStateFlow(true)
    private val folderState = MutableStateFlow<String?>(null)
    private val profileCoordinator = mockk<ExportProfileCoordinator>(relaxed = true) {
        coEvery { googleDriveDestinationWasSelected(any()) } returns true
    }
    private val profileRepository = mockk<ExportProfileRepository>(relaxed = true) {
        coEvery { getActiveProfile() } returns ExportProfile(
            id = "daily", name = "Daily note", settingsSnapshotJson = "{}", target = ExportTarget.DEVICE_FOLDER,
            createdAtEpochMillis = 0L, updatedAtEpochMillis = 0L,
        )
    }
    private val entryStore = mockk<ScheduledProfileEntryStore>(relaxed = true) { coEvery { entry(any()) } returns null }
    private val purchaseRepository = mockk<PurchaseRepository>(relaxed = true) {
        every { isAvailable } returns true
        every { offers } returns MutableStateFlow(
            listOf(PurchaseOffer(PurchasePlan.YEARLY.productId, "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)),
        )
        every { subscriptionStatus } returns MutableStateFlow(SubscriptionStatus.Free)
        every { isPurchasing } returns MutableStateFlow(false)
        every { isRestoring } returns MutableStateFlow(false)
        every { purchaseError } returns MutableStateFlow(null)
        coEvery { launchPurchase(any(), any()) } returns true
    }
    private val application = mockk<Application>(relaxed = true)

    private fun TestScope.dailyStep(destination: OnboardingDestination): OnboardingViewModel {
        val vm = OnboardingViewModel(
            application = application,
            settingsRepository = mockk<SettingsRepository>(relaxed = true) {
                every { exportSettings } returns MutableStateFlow(ExportSettings())
                every { exportFolderUri } returns folderState
                every { isPurchased } returns MutableStateFlow(false)
                coEvery { getExportSettings() } returns ExportSettings()
            },
            distributionPolicy = DistributionPolicy.play(),
            healthRepository = mockk(relaxed = true),
            exportRepository = mockk(relaxed = true),
            profileRepository = profileRepository,
            profileCoordinator = profileCoordinator,
            entryStore = entryStore,
            profileScheduler = mockk(relaxed = true),
            entitlementRepository = mockk<EntitlementRepository>(relaxed = true) { every { isUnlocked } returns unlocked },
            purchaseRepository = purchaseRepository,
            endpointCoordinator = mockk<SavedAPIEndpointCoordinator>(relaxed = true) {
                every { endpoints } returns MutableStateFlow(emptyList())
            },
            driveAuthorization = mockk<GoogleDriveAuthorizationManager> {
                every { readiness() } returns GoogleDriveReadiness.Ready
            },
            driveDestinationStore = mockk(relaxed = true),
        )
        advanceUntilIdle()
        vm.selectDestination(destination)
        vm.goTo(OnboardingStep.DAILY)
        advanceUntilIdle()
        return vm
    }

    private fun TestScope.enable(vm: OnboardingViewModel) {
        var completed = false
        vm.enableDailyAndFinish { completed = true }
        advanceUntilIdle()
        assertThat(completed).isTrue()
    }

    @Test
    fun noDestinationOfAnyTypeNeverSavesAnEnabledSchedule() = runTest {
        mapOf(
            OnboardingDestination.LOCAL_FOLDER to MissingDestination.FOLDER,
            OnboardingDestination.API_ENDPOINT to MissingDestination.API_ENDPOINT,
            OnboardingDestination.GOOGLE_DRIVE to MissingDestination.GOOGLE_DRIVE,
        ).forEach { (destination, missing) ->
            val vm = dailyStep(destination)
            assertThat(vm.uiState.value.missingDestination).isEqualTo(missing)
            enable(vm)
        }
        coVerify(exactly = 0) { entryStore.upsert(any()) }
    }

    @Test
    fun aChosenFolderTurnsTheScheduleOn() = runTest {
        folderState.value = folderUri
        enable(dailyStep(OnboardingDestination.LOCAL_FOLDER))
        coVerify(exactly = 1) { entryStore.upsert(match { it.isEnabled && it.profileId == "daily" }) }
    }

    @Test
    fun anAddedEndpointTurnsTheScheduleOn() = runTest {
        val vm = dailyStep(OnboardingDestination.API_ENDPOINT)
        vm.onEndpointSaved(endpoint)
        advanceUntilIdle()
        assertThat(vm.uiState.value.step).isEqualTo(OnboardingStep.DAILY)
        assertThat(vm.uiState.value.destinationLabel).isEqualTo("Home")
        enable(vm)
        coVerify(exactly = 1) { entryStore.upsert(match { it.isEnabled }) }
    }

    @Test
    fun aConnectedDriveFolderTurnsTheScheduleOn() = runTest {
        val vm = dailyStep(OnboardingDestination.GOOGLE_DRIVE)
        vm.onDriveConnectFailed(GoogleDriveErrorId.PERMISSION_DENIED)
        assertThat(vm.uiState.value.step).isEqualTo(OnboardingStep.DAILY)
        assertThat(vm.uiState.value.driveError).isEqualTo(GoogleDriveErrorId.PERMISSION_DENIED)

        vm.onDriveConnected(drive)
        advanceUntilIdle()
        assertThat(vm.uiState.value.missingDestination).isNull()
        enable(vm)
        coVerify(exactly = 1) { entryStore.upsert(match { it.isEnabled }) }
    }

    @Test
    fun choosingAFolderOnTheLastStepBindsTheDailyNoteAndStaysThere() = runTest {
        unlocked.value = false
        val vm = dailyStep(OnboardingDestination.LOCAL_FOLDER)
        vm.onFolderSelected(Uri.parse(folderUri), advance = false)
        advanceUntilIdle()

        coVerify(exactly = 1) { profileCoordinator.folderWasSelected(folderUri, "Vault") }
        val state = vm.uiState.value
        assertThat(state.step).isEqualTo(OnboardingStep.DAILY)
        assertThat(state.missingDestination).isNull()
        assertThat(state.destinationLabel).startsWith("Vault")
        // Setting the destination never buys anything on its own.
        coVerify(exactly = 0) { purchaseRepository.launchPurchase(any(), any()) }
    }

    @Test
    fun aFolderWhoseAccessCannotBeKeptShowsAnErrorAndStays() = runTest {
        every { application.contentResolver } returns mockk {
            every { takePersistableUriPermission(any(), any()) } throws SecurityException("not persistable")
        }
        val vm = dailyStep(OnboardingDestination.LOCAL_FOLDER)
        vm.onFolderSelected(Uri.parse(folderUri), advance = false)
        advanceUntilIdle()

        assertThat(vm.uiState.value.step).isEqualTo(OnboardingStep.DAILY)
        assertThat(vm.uiState.value.folderAccessFailed).isTrue()
        assertThat(vm.uiState.value.missingDestination).isEqualTo(MissingDestination.FOLDER)
        coVerify(exactly = 0) { profileCoordinator.folderWasSelected(any(), any()) }

        vm.clearFolderError()
        assertThat(vm.uiState.value.folderAccessFailed).isFalse()
    }

    @Test
    fun aPurchaseWhoseDestinationIsGoneFinishesSetupWithTheScheduleOff() = runTest {
        unlocked.value = false
        folderState.value = folderUri
        val vm = dailyStep(OnboardingDestination.LOCAL_FOLDER)
        var completed = false
        vm.registerTrialCompletion { completed = true }
        vm.startDailyPurchase(mockk<Activity>())
        advanceUntilIdle()

        folderState.value = null
        advanceUntilIdle()
        unlocked.value = true
        advanceUntilIdle()

        assertThat(completed).isTrue()
        assertThat(vm.uiState.value.hasPaidAccess).isTrue()
        coVerify(exactly = 0) { entryStore.upsert(any()) }
    }

    @Test
    fun makeItDailyOpensWithoutErrorsFromEarlierSteps() = runTest {
        val vm = dailyStep(OnboardingDestination.GOOGLE_DRIVE)
        vm.goTo(OnboardingStep.FOLDER)
        vm.onDriveConnectFailed(GoogleDriveErrorId.PERMISSION_DENIED)
        vm.reportHealthConnectActionError(HealthConnectActionError.PERMISSION_DENIED)
        vm.goTo(OnboardingStep.DAILY)

        assertThat(vm.uiState.value.driveError).isNull()
        assertThat(vm.uiState.value.healthConnectActionError).isNull()
    }
}
