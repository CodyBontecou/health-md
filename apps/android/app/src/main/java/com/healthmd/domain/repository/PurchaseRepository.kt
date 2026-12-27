package com.healthmd.domain.repository

import android.app.Activity
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.billing.SubscriptionStatus
import com.healthmd.domain.billing.YearlySwitchOffer
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Health.md-owned purchase presentation data; no store SDK object crosses this boundary. */
enum class PurchasePlan(val productId: String) {
    WEEKLY("health_md_premium_weekly"),
    YEARLY("health_md_premium_yearly"),
    LIFETIME("health_md_premium_lifetime"),
}

data class PurchaseOffer(
    val productId: String,
    val localizedPriceText: String,
    val plan: PurchasePlan = PurchasePlan.LIFETIME,
    val hasSevenDayTrial: Boolean = false,
)

/**
 * Evidence of Health.md's own paid plan for myself.md Cloud (`POST /v1/connections`): a store
 * product id and its purchase token. The server rechecks it with the store; the app grants nothing.
 */
class StorePurchaseProof(val productId: String, val purchaseToken: String) {
    override fun toString(): String = "StorePurchaseProof(productId=$productId, purchaseToken=<redacted>)"
}

/** The store could not be asked right now (not the same as owning no plan). */
class StoreUnavailableException : java.io.IOException("store unavailable")

/** Channel-neutral purchase actions. Unavailable channels expose no simulated buy or restore path. */
interface PurchaseRepository {
    val isAvailable: Boolean
    val isPurchasing: StateFlow<Boolean>
    val isRestoring: StateFlow<Boolean>
    val purchaseError: StateFlow<BillingError?>
    val offer: StateFlow<PurchaseOffer?>
    val offers: StateFlow<List<PurchaseOffer>>

    /** The owned plan from the latest full store snapshot, including a remembered lapse. */
    val subscriptionStatus: StateFlow<SubscriptionStatus> get() = UNKNOWN_STATUS

    /**
     * Play's `switch-yearly-1y` offer (tag `retention-in-app`) when Play returned one with the
     * exact shape the card describes; eligibility is decided by YearlySwitchEligibility.
     */
    val yearlySwitchOffer: StateFlow<YearlySwitchOffer?> get() = NO_SWITCH_OFFER

    /** Automatic server-side cancel of a renewing subscription after Lifetime (Play only). */
    val lifetimeAutoCancel: StateFlow<com.healthmd.domain.billing.LifetimeAutoCancel> get() = NO_AUTO_CANCEL

    fun refresh()

    /**
     * Whether Settings › Subscription is on screen. The server-verified renewal/end date is read
     * (sending the purchase token to myself.md) only while it is; app start, headless exports,
     * restore and reconcile never send the token.
     */
    fun setSubscriptionDatesRequested(requested: Boolean) {}

    /**
     * Replaces the active Weekly subscription with the switch offer. False when not possible now;
     * every false return leaves [purchaseError] set so the caller can explain it.
     */
    suspend fun launchYearlySwitch(activity: Activity): Boolean = false

    /**
     * The purchase myself.md accepts as proof: Lifetime first, else a Weekly or Yearly
     * subscription. Null when none is owned or the channel has no store (F-Droid).
     * Throws [StoreUnavailableException] when the store can't be asked now.
     */
    suspend fun cloudPurchaseProof(): StorePurchaseProof? = null

    suspend fun launchPurchase(activity: Activity, plan: PurchasePlan = PurchasePlan.LIFETIME): Boolean
    suspend fun restorePurchase(): Boolean
    fun clearError()

    companion object {
        private val UNKNOWN_STATUS = MutableStateFlow<SubscriptionStatus>(SubscriptionStatus.Unknown)
        private val NO_AUTO_CANCEL = MutableStateFlow(com.healthmd.domain.billing.LifetimeAutoCancel.NONE)
        private val NO_SWITCH_OFFER = MutableStateFlow<YearlySwitchOffer?>(null)
    }
}
