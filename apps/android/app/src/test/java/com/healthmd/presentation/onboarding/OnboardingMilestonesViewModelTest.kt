package com.healthmd.presentation.onboarding

import android.app.Application
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.drive.GoogleDriveAuthorizationManager
import com.healthmd.data.drive.GoogleDriveErrorId
import com.healthmd.data.drive.GoogleDriveReadiness
import com.healthmd.data.settings.SavedAPIEndpointCoordinator
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.milestones.AppMilestones
import com.healthmd.domain.milestones.MilestoneName
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.export.MainDispatcherRule
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test

/** Onboarding records the contract's milestones at the right moments. */
@OptIn(ExperimentalCoroutinesApi::class)
class OnboardingMilestonesViewModelTest {
    private class Recording : AppMilestones {
        val events = mutableListOf<Pair<String, String>>()
        var flushes = 0
        override fun record(name: MilestoneName, label: String) { events += name.wire to label }
        override fun flush() { flushes++ }
    }

    private val milestones = Recording()
    private val offers = MutableStateFlow<List<PurchaseOffer>>(emptyList())

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private val unlocked = MutableStateFlow(false)
    private val purchaseError = MutableStateFlow<BillingError?>(null)
    private val purchaseRepository = mockk<PurchaseRepository>(relaxed = true) {
        every { isAvailable } returns true
        every { offers } returns this@OnboardingMilestonesViewModelTest.offers
        every { subscriptionStatus } returns MutableStateFlow(com.healthmd.domain.billing.SubscriptionStatus.Free)
        every { isPurchasing } returns MutableStateFlow(false)
        every { isRestoring } returns MutableStateFlow(false)
        every { purchaseError } returns this@OnboardingMilestonesViewModelTest.purchaseError
    }

    private fun viewModel(policy: DistributionPolicy = DistributionPolicy.play()) = OnboardingViewModel(
        application = mockk<Application>(relaxed = true),
        settingsRepository = mockk<SettingsRepository>(relaxed = true) {
            every { exportSettings } returns MutableStateFlow(ExportSettings())
            every { exportFolderUri } returns MutableStateFlow(null)
            every { isPurchased } returns MutableStateFlow(false)
            coEvery { getExportSettings() } returns ExportSettings()
        },
        distributionPolicy = policy,
        healthRepository = mockk(relaxed = true),
        exportRepository = mockk(relaxed = true),
        profileRepository = mockk(relaxed = true),
        profileCoordinator = mockk(relaxed = true),
        entryStore = mockk(relaxed = true),
        profileScheduler = mockk(relaxed = true),
        entitlementRepository = mockk<EntitlementRepository>(relaxed = true) { every { isUnlocked } returns unlocked },
        purchaseRepository = purchaseRepository,
        endpointCoordinator = mockk<SavedAPIEndpointCoordinator>(relaxed = true) {
            every { endpoints } returns MutableStateFlow(emptyList())
        },
        driveAuthorization = mockk<GoogleDriveAuthorizationManager> {
            every { readiness() } returns GoogleDriveReadiness.Unavailable(GoogleDriveErrorId.CONFIGURATION_MISSING)
        },
        driveDestinationStore = mockk(relaxed = true),
        milestones = milestones,
    )

    @Test
    fun stepsRecordAndFlushAndStaleStepsAreIgnored() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        vm.onStepShown(OnboardingStep.WELCOME)
        vm.onStepShown(OnboardingStep.PACKS) // not the current step
        assertThat(milestones.events).containsExactly("onboarding_step" to "welcome")
        assertThat(milestones.flushes).isEqualTo(1)
    }

    @Test
    fun healthAndDestinationOutcomes() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        vm.goTo(OnboardingStep.HEALTH)
        vm.onPackPermissionsResult(setOf("a", "b"), setOf("a"))
        vm.skipHealth()
        vm.continueFromFolder()
        vm.goTo(OnboardingStep.FOLDER)
        vm.skipFolder()
        assertThat(milestones.events).containsAtLeast(
            "health_access" to "partial", "health_access" to "skipped", "destination" to "folder", "destination" to "skipped",
        ).inOrder()
    }

    @Test
    fun firstNoteResults() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        vm.onNotesSaved(7)
        vm.continueWithoutSaving()
        assertThat(milestones.events.filter { it.first == "first_note_result" })
            .containsExactly("first_note_result" to "saved", "first_note_result" to "skipped").inOrder()
    }

    @Test
    fun leavingFirstNoteByFinishWithoutSavingIsSkipped() = runTest {
        // Finish / free export already used: no save, so `skipped` (iOS parity).
        val vm = viewModel()
        advanceUntilIdle()
        vm.onNotesSaved(null)
        assertThat(milestones.events.filter { it.first == "first_note_result" })
            .containsExactly("first_note_result" to "skipped")
    }

    @Test
    fun dailyOfferStillLoadingAfterTenSecondsIsStuck() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        vm.goTo(OnboardingStep.DAILY)
        vm.onStepShown(OnboardingStep.DAILY)
        advanceTimeBy(9_999)
        assertThat(milestones.events).doesNotContain("daily_offer_stuck" to "loading")
        advanceTimeBy(2)
        assertThat(milestones.events).containsAtLeast("daily_offer" to "loading", "daily_offer_stuck" to "loading").inOrder()
    }

    @Test
    fun pricedDailyOfferIsNotStuckAndPurchaseTapIsRecorded() = runTest {
        offers.value = listOf(PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true))
        val vm = viewModel()
        advanceUntilIdle()
        vm.goTo(OnboardingStep.DAILY)
        vm.onStepShown(OnboardingStep.DAILY)
        advanceTimeBy(11_000)
        vm.startDailyPurchase(mockk(relaxed = true))
        advanceUntilIdle()
        assertThat(milestones.events).contains("daily_offer" to "trial")
        assertThat(milestones.events).contains("purchase_tap" to "trial")
        assertThat(milestones.events.map { it.first }).doesNotContain("daily_offer_stuck")
    }

    @Test
    fun notNowFinishesManual() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        vm.skipDaily {}
        advanceUntilIdle()
        assertThat(milestones.events).contains("onboarding_done" to "manual")
    }
}
