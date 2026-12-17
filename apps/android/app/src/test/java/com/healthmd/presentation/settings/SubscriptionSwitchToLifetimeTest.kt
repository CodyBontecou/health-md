package com.healthmd.presentation.settings

import android.app.Activity
import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.billing.PlaySubscriptionLinks
import com.healthmd.domain.billing.SubscriptionStatus
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.export.MainDispatcherRule
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test

/** Subscriber -> Switch to Lifetime -> only Lifetime is bought -> cancel step. (Android has no family plans.) */
@OptIn(ExperimentalCoroutinesApi::class)
class SubscriptionSwitchToLifetimeTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private val status = MutableStateFlow<SubscriptionStatus>(SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, true))
    private val repo = mockk<PurchaseRepository>(relaxed = true) {
        every { isAvailable } returns true
        every { subscriptionStatus } returns status
        every { isPurchasing } returns MutableStateFlow(false)
        every { isRestoring } returns MutableStateFlow(false)
        every { purchaseError } returns MutableStateFlow(null)
        every { yearlySwitchOffer } returns MutableStateFlow(null)
    }
    private val activity = mockk<Activity>(relaxed = true)

    private fun viewModel() = SubscriptionViewModel(repo, mockk<EntitlementRepository>(relaxed = true), DistributionPolicy.play())

    @Test fun switchBuysOnlyLifetimeAndGrantsIt() = runTest(mainDispatcherRule.testDispatcher) {
        // The fake store grants Lifetime when Lifetime is purchased.
        coEvery { repo.launchPurchase(activity, PurchasePlan.LIFETIME) } coAnswers {
            status.value = SubscriptionStatus.Lifetime
            true
        }
        for (start in listOf(
            SubscriptionStatus.Subscribed(PurchasePlan.WEEKLY, true),   // trial or paid weekly
            SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, true),
            SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, false),  // auto-renew off
        )) {
            status.value = start
            assertThat(subscriptionUi(start).showsSwitchToLifetime).isTrue()
            var launched = false
            viewModel().switchToLifetime(activity) { launched = it }
            advanceUntilIdle()
            assertThat(launched).isTrue()
            assertThat(status.value).isEqualTo(SubscriptionStatus.Lifetime)
            // Cancel step offered for the plan that was replaced, pointing at its Play page.
            val step = lifetimeCancelStep((start as SubscriptionStatus.Subscribed).plan.name, status.value)
            assertThat(step?.plan).isEqualTo(start.plan)
            assertThat(PlaySubscriptionLinks.manage(step?.plan, "com.healthmd.android")).contains("sku=${start.plan.productId}")
        }
        coVerify(exactly = 3) { repo.launchPurchase(activity, PurchasePlan.LIFETIME) }
        coVerify(exactly = 0) { repo.launchPurchase(any(), PurchasePlan.WEEKLY) }
        coVerify(exactly = 0) { repo.launchPurchase(any(), PurchasePlan.YEARLY) }
    }

    @Test fun noCancelStepBeforeTheLifetimePurchaseLands() {
        assertThat(lifetimeCancelStep("YEARLY", SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, true))).isNull()
        assertThat(lifetimeCancelStep(null, SubscriptionStatus.Lifetime)).isNull()
    }

    @Test fun lifetimeOwnersSeeNoSubscriptionOffers() {
        val ui = subscriptionUi(SubscriptionStatus.Lifetime)
        assertThat(ui.showsSwitchToLifetime).isFalse()
        assertThat(ui.action).isNull()
        assertThat(ui.showsBillingDate).isFalse()
    }

    @Test fun failedLaunchDoesNotOfferTheCancelStep() = runTest(mainDispatcherRule.testDispatcher) {
        coEvery { repo.launchPurchase(activity, PurchasePlan.LIFETIME) } returns false
        status.value = SubscriptionStatus.Subscribed(PurchasePlan.WEEKLY, true)
        var launched = true
        viewModel().switchToLifetime(activity) { launched = it }
        advanceUntilIdle()
        assertThat(launched).isFalse()
        assertThat(lifetimeCancelStep(null, status.value)).isNull()
    }

    @Test fun missingActivityReportsAnErrorInsteadOfPurchasing() = runTest(mainDispatcherRule.testDispatcher) {
        var launched = true
        val vm = viewModel()
        vm.switchToLifetime(null) { launched = it }
        advanceUntilIdle()
        assertThat(launched).isFalse()
        coVerify(exactly = 0) { repo.launchPurchase(any(), any()) }
    }
}
