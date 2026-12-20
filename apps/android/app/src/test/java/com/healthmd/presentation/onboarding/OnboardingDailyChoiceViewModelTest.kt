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
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.MainDispatcherRule
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import android.app.Activity
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test

/** Make it daily's choice between the yearly trial and Lifetime. */
@OptIn(ExperimentalCoroutinesApi::class)
class OnboardingDailyChoiceViewModelTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private val yearly = PurchaseOffer(PurchasePlan.YEARLY.productId, "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)
    private val lifetime = PurchaseOffer(PurchasePlan.LIFETIME.productId, "$49.99", PurchasePlan.LIFETIME)
    private val unlocked = MutableStateFlow(false)
    private val status = MutableStateFlow<com.healthmd.domain.billing.SubscriptionStatus>(com.healthmd.domain.billing.SubscriptionStatus.Free)
    private val purchaseError = MutableStateFlow<BillingError?>(null)
    private val purchaseRepository = mockk<PurchaseRepository>(relaxed = true) {
        every { isAvailable } returns true
        every { offers } returns MutableStateFlow(listOf(yearly, lifetime))
        every { subscriptionStatus } returns status
        every { isPurchasing } returns MutableStateFlow(false)
        every { isRestoring } returns MutableStateFlow(false)
        every { purchaseError } returns this@OnboardingDailyChoiceViewModelTest.purchaseError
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
    )

    @Test
    fun trialIsPreselectedAndBuysTheYearlyTrial() = runTest {
        coEvery { purchaseRepository.launchPurchase(any(), any()) } returns true
        val vm = viewModel()
        advanceUntilIdle()
        assertThat(vm.uiState.value.dailyChoice).isEqualTo(DailyChoice.TRIAL)
        assertThat(vm.uiState.value.lifetimeOffer).isEqualTo(lifetime)

        vm.startDailyPurchase(mockk<Activity>())
        advanceUntilIdle()

        coVerify(exactly = 1) { purchaseRepository.launchPurchase(any(), PurchasePlan.YEARLY) }
    }

    @Test
    fun aRenewingSubscriberIsWarnedBeforeBuyingLifetimeAndOnlyThen() = runTest {
        val vm = viewModel()
        advanceUntilIdle()
        assertThat(vm.uiState.value.warnBeforeLifetime).isFalse()

        status.value = com.healthmd.domain.billing.SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, isAutoRenewing = true)
        advanceUntilIdle()
        assertThat(vm.uiState.value.warnBeforeLifetime).isTrue()
    }

    @Test
    fun choosingLifetimeBuysLifetimeWithoutATrial() = runTest {
        coEvery { purchaseRepository.launchPurchase(any(), any()) } returns true
        val vm = viewModel()
        advanceUntilIdle()

        vm.selectDailyChoice(DailyChoice.LIFETIME)
        vm.startDailyPurchase(mockk<Activity>())
        advanceUntilIdle()

        coVerify(exactly = 1) { purchaseRepository.launchPurchase(any(), PurchasePlan.LIFETIME) }
        coVerify(exactly = 0) { purchaseRepository.launchPurchase(any(), PurchasePlan.YEARLY) }
        assertThat(vm.uiState.value.awaitingTrial).isTrue()

        // The Lifetime entitlement finishes setup like a started trial does.
        var completed = false
        vm.registerTrialCompletion { completed = true }
        unlocked.value = true
        advanceUntilIdle()
        assertThat(completed).isTrue()
    }

    @Test
    fun theChoiceCannotChangeWhileAPurchaseIsOpen() = runTest {
        coEvery { purchaseRepository.launchPurchase(any(), any()) } returns true
        val vm = viewModel()
        advanceUntilIdle()
        vm.startDailyPurchase(mockk<Activity>())
        advanceUntilIdle()

        vm.selectDailyChoice(DailyChoice.LIFETIME)

        assertThat(vm.uiState.value.dailyChoice).isEqualTo(DailyChoice.TRIAL)
    }
}
