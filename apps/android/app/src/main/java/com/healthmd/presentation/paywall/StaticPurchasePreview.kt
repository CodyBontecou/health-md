package com.healthmd.presentation.paywall

import com.healthmd.BuildConfig
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan

/**
 * Debug-only paywall preview with fixed US prices, for builds Google Play will not
 * sell to (for example the `.e2e` package). Mirrors the Apple `-StaticPurchasePrices`
 * launch argument. Opt in per launch:
 *
 * `adb shell am start -n com.healthmd.android.e2e/com.healthmd.presentation.MainActivity --ez staticPurchasePrices true`
 *
 * Release builds ignore it, and purchases still go through Play billing.
 */
object StaticPurchasePreview {
    const val EXTRA = "staticPurchasePrices"

    @Volatile
    var enabled: Boolean = false
        private set

    /** False previews an account Play no longer offers the trial to: base plans only. */
    @Volatile
    var trialEligible: Boolean = true
        private set

    fun configure(requested: Boolean, trialEligible: Boolean = true) {
        enabled = BuildConfig.DEBUG && requested
        this.trialEligible = trialEligible
    }

    val offers: List<PurchaseOffer>
        get() = listOf(
            PurchaseOffer(PurchasePlan.WEEKLY.productId, "$2.99", PurchasePlan.WEEKLY, hasSevenDayTrial = trialEligible),
            PurchaseOffer(PurchasePlan.YEARLY.productId, "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = trialEligible),
            PurchaseOffer(PurchasePlan.LIFETIME.productId, "$49.99", PurchasePlan.LIFETIME),
        )
}
