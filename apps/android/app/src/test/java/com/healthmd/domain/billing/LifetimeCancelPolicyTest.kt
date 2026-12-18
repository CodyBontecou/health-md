package com.healthmd.domain.billing

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.billing.LifetimeCancelPolicy.Action
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import org.junit.Test

class LifetimeCancelPolicyTest {
    private val renewing = SubscriptionStatus.Subscribed(PurchasePlan.YEARLY, isAutoRenewing = true)
    private val renewingWithLifetime = renewing.copy(hasIncludedAccess = true, ownsLifetime = true)
    private val canceledWithLifetime = renewingWithLifetime.copy(isAutoRenewing = false)

    @Test fun subscriberBuyingLifetimeIsWarnedFirst() {
        assertThat(LifetimeCancelPolicy.needsWarningBeforeLifetime(renewing)).isTrue()
        assertThat(LifetimeCancelPolicy.needsWarningBeforeLifetime(SubscriptionStatus.Free)).isFalse()
        assertThat(LifetimeCancelPolicy.needsWarningBeforeLifetime(renewingWithLifetime)).isFalse()
    }

    @Test fun lifetimeBoughtWithRenewingSubscriptionOpensPlayAtOnce() {
        assertThat(LifetimeCancelPolicy.action(renewingWithLifetime, purchaseOrRestorePending = true, noticeAlreadyShown = true))
            .isEqualTo(Action.OPEN_PLAY)
    }

    @Test fun launchNoticeShowsOnceOnly() {
        assertThat(LifetimeCancelPolicy.action(renewingWithLifetime, false, noticeAlreadyShown = false)).isEqualTo(Action.SHOW_NOTICE)
        assertThat(LifetimeCancelPolicy.action(renewingWithLifetime, false, noticeAlreadyShown = true)).isEqualTo(Action.NONE)
    }

    @Test fun nothingToCancelNeverPrompts() {
        for (s in listOf(SubscriptionStatus.Lifetime, SubscriptionStatus.Free, renewing, canceledWithLifetime)) {
            assertThat(LifetimeCancelPolicy.action(s, true, false)).isEqualTo(Action.NONE)
        }
    }

    @Test fun settingsKeepsTheCancelPathForTheRenewingSubscription() {
        val ui = com.healthmd.presentation.settings.subscriptionUi(renewingWithLifetime)
        assertThat(ui.action).isEqualTo(com.healthmd.presentation.settings.SubscriptionAction.MANAGE_IN_PLAY)
        assertThat(PlaySubscriptionLinks.forStatus(renewingWithLifetime, "com.healthmd.android"))
            .contains("sku=${PurchasePlan.YEARLY.productId}")
    }

    @Test fun lifetimeOwnersSeeNoSubscriptionOffers() {
        val offers = PurchasePlan.entries.map { PurchaseOffer(it.productId, "$1", it) }
        for (s in listOf(SubscriptionStatus.Lifetime, renewingWithLifetime)) {
            assertThat(LifetimeCancelPolicy.offersFor(s, offers) { it.plan != PurchasePlan.LIFETIME }.map { it.plan })
                .containsExactly(PurchasePlan.LIFETIME)
        }
        assertThat(LifetimeCancelPolicy.offersFor(SubscriptionStatus.Free, offers) { it.plan != PurchasePlan.LIFETIME }).hasSize(3)
    }

    @Test fun noPromptWhileTheServerCancelsOrAfterItDidAndPromptReturnsIfItFailed() {
        fun action(autoCancel: LifetimeAutoCancel, pending: Boolean = true) =
            LifetimeCancelPolicy.action(renewingWithLifetime, pending, noticeAlreadyShown = false, autoCancel = autoCancel)
        assertThat(action(LifetimeAutoCancel.IN_PROGRESS)).isEqualTo(LifetimeCancelPolicy.Action.NONE)
        assertThat(action(LifetimeAutoCancel.CANCELLED)).isEqualTo(LifetimeCancelPolicy.Action.NONE)
        assertThat(action(LifetimeAutoCancel.FAILED)).isEqualTo(LifetimeCancelPolicy.Action.OPEN_PLAY)
        assertThat(action(LifetimeAutoCancel.NONE)).isEqualTo(LifetimeCancelPolicy.Action.OPEN_PLAY)
        assertThat(action(LifetimeAutoCancel.FAILED, pending = false)).isEqualTo(LifetimeCancelPolicy.Action.SHOW_NOTICE)
    }
}
