package com.healthmd.data.billing

import com.android.billingclient.api.Purchase

/** This is evidence selection, never a client-side grant. The server rechecks with Google. */
internal fun myselfClaimPurchaseToken(purchases: List<Purchase>): String? = purchases.firstOrNull {
    "health_md_premium_lifetime" in it.products &&
        it.purchaseState == Purchase.PurchaseState.PURCHASED && it.purchaseToken.isNotBlank()
}?.purchaseToken

/**
 * myself.md Cloud proof selection (evidence only; the server rechecks with Google): a completed
 * Lifetime purchase first, else a completed Weekly or Yearly subscription.
 */
internal fun cloudPurchaseProof(purchases: List<Purchase>): com.healthmd.domain.repository.StorePurchaseProof? {
    val completed = purchases.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED && it.purchaseToken.isNotBlank() }
    for (plan in listOf(
        com.healthmd.domain.repository.PurchasePlan.LIFETIME,
        com.healthmd.domain.repository.PurchasePlan.YEARLY,
        com.healthmd.domain.repository.PurchasePlan.WEEKLY,
    )) {
        completed.firstOrNull { plan.productId in it.products }?.let {
            return com.healthmd.domain.repository.StorePurchaseProof(plan.productId, it.purchaseToken)
        }
    }
    return null
}
