package com.healthmd.data.billing

import com.android.billingclient.api.Purchase
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.*
import org.junit.Test

class MyselfClaimPurchaseTest {
    private fun purchase(product: String = "health_md_premium_lifetime",
        state: Int = Purchase.PurchaseState.PURCHASED, token: String = "play-token"): Purchase = mockk {
        every { products } returns listOf(product)
        every { purchaseState } returns state
        every { purchaseToken } returns token
    }

    @Test fun onlyACompletedMatchingPurchaseCanSupplyEvidence() {
        assertNull(myselfClaimPurchaseToken(emptyList()))
        assertNull(myselfClaimPurchaseToken(listOf(purchase(state = Purchase.PurchaseState.PENDING))))
        assertNull(myselfClaimPurchaseToken(listOf(purchase(state = Purchase.PurchaseState.UNSPECIFIED_STATE))))
        assertNull(myselfClaimPurchaseToken(listOf(purchase(product = "other"))))
        assertNull(myselfClaimPurchaseToken(listOf(purchase(token = ""))))
        assertEquals("play-token", myselfClaimPurchaseToken(listOf(
            purchase(product = "other"), purchase(state = Purchase.PurchaseState.PENDING), purchase())))
    }

    @Test fun cloudProofPrefersLifetimeThenYearlyThenWeekly() {
        assertNull(cloudPurchaseProof(emptyList()))
        assertNull(cloudPurchaseProof(listOf(purchase(product = "health_md_premium_weekly", state = Purchase.PurchaseState.PENDING))))
        assertNull(cloudPurchaseProof(listOf(purchase(product = "other"))))
        assertEquals("health_md_premium_weekly",
            cloudPurchaseProof(listOf(purchase(product = "health_md_premium_weekly", token = "w")))?.productId)
        val yearly = cloudPurchaseProof(listOf(
            purchase(product = "health_md_premium_weekly", token = "w"),
            purchase(product = "health_md_premium_yearly", token = "y")))
        assertEquals("health_md_premium_yearly", yearly?.productId)
        assertEquals("y", yearly?.purchaseToken)
        assertEquals("health_md_premium_lifetime", cloudPurchaseProof(listOf(
            purchase(product = "health_md_premium_yearly", token = "y"), purchase()))?.productId)
    }
}
