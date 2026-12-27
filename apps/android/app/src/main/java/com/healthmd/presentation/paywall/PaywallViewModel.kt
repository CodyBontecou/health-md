package com.healthmd.presentation.paywall

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.BuildConfig
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.billing.LifetimeCancelPending
import com.healthmd.domain.billing.LifetimeCancelPolicy
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.milestones.AppMilestones
import com.healthmd.domain.milestones.MilestoneName
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.presentation.milestones.MilestoneLabels
import com.healthmd.presentation.navigation.PaywallEntryPoint
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import timber.log.Timber

@HiltViewModel
class PaywallViewModel @Inject constructor(
    private val entitlementRepository: EntitlementRepository,
    private val purchaseRepository: PurchaseRepository,
    private val settingsRepository: SettingsRepository,
    val distributionPolicy: DistributionPolicy,
    /** Anonymous setup counts (Play); F-Droid binds a no-op. */
    private val milestones: AppMilestones = AppMilestones.None,
) : ViewModel() {

    val isUnlocked: StateFlow<Boolean> = combine(
        settingsRepository.isPurchased,
        // A clinic's grace period still offers the purchase: only the person's own access counts.
        entitlementRepository.personalUnlocked,
    ) { persisted, live -> distributionPolicy.fullAccessIncluded || persisted || live }
        .stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            distributionPolicy.fullAccessIncluded,
        )

    /** Resolve persisted lifetime access before presenting a root paywall. */
    val accessState: StateFlow<Boolean?> = combine(
        settingsRepository.isPurchased,
        entitlementRepository.canEnterApp,
    ) { persisted, live -> distributionPolicy.fullAccessIncluded || persisted || live }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val isPurchasing: StateFlow<Boolean> = purchaseRepository.isPurchasing
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    val isRestoring: StateFlow<Boolean> = purchaseRepository.isRestoring
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    val purchaseError: StateFlow<BillingError?> = purchaseRepository.purchaseError
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    /** Region-correct price supplied by the active store; null until available. */
    val priceText: StateFlow<String?> = purchaseRepository.offer
        .map { it?.localizedPriceText }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    /** The owned or just-ended plan, so Manage subscriptions opens that plan's Play page. */
    val subscriptionStatus: StateFlow<com.healthmd.domain.billing.SubscriptionStatus> = purchaseRepository.subscriptionStatus

    /** Lifetime owners never see subscription offers. */
    val offers: StateFlow<List<PurchaseOffer>> =
        combine(
            if (StaticPurchasePreview.enabled) MutableStateFlow(StaticPurchasePreview.offers) else purchaseRepository.offers,
            purchaseRepository.subscriptionStatus,
        ) { all, status ->
            LifetimeCancelPolicy.offersFor(status, all) { it.plan != PurchasePlan.LIFETIME }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** A renewing subscription would outlive a Lifetime purchase: the paywall warns first. */
    val warnBeforeLifetime: StateFlow<Boolean> = purchaseRepository.subscriptionStatus
        .map(LifetimeCancelPolicy::needsWarningBeforeLifetime)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    fun refreshAccess() {
        entitlementRepository.refresh()
        purchaseRepository.refresh()
    }

    val purchasesAvailable: Boolean =
        distributionPolicy.purchasesAvailable && purchaseRepository.isAvailable
    val isDebugBuild: Boolean = BuildConfig.DEBUG && purchasesAvailable

    private val _debugUnlockOverride = MutableStateFlow<Boolean?>(null)
    val debugUnlockOverride: StateFlow<Boolean?> = _debugUnlockOverride.asStateFlow()

    init {
        purchaseRepository.clearError()
        entitlementRepository.refresh()
        purchaseRepository.refresh()
        // Included F-Droid access must not create or mutate Play purchase persistence.
        if (!distributionPolicy.fullAccessIncluded) {
            viewModelScope.launch {
                entitlementRepository.isPermanentlyUnlocked
                    .filter { it }
                    .collect { settingsRepository.setPurchased(true) }
            }
        }
    }

    /** The full paywall appeared, opened from [entryPoint] (null: anywhere else). */
    fun onShown(entryPoint: PaywallEntryPoint?) {
        milestones.record(MilestoneName.PAYWALL_VIEW, MilestoneLabels.paywallEntry(entryPoint))
    }

    fun launchPurchaseFlow(activity: Activity, plan: PurchasePlan = PurchasePlan.LIFETIME) {
        if (!purchasesAvailable) return
        milestones.record(MilestoneName.PAYWALL_TAP, MilestoneLabels.paywallPlan(plan))
        if (plan == PurchasePlan.LIFETIME) LifetimeCancelPending.mark()
        viewModelScope.launch {
            try {
                if (!purchaseRepository.launchPurchase(activity, plan)) {
                    Timber.w("Purchase flow failed to launch")
                    LifetimeCancelPending.clear()
                }
            } catch (error: Exception) {
                LifetimeCancelPending.clear()
                Timber.e(error, "Error launching purchase flow")
            }
        }
    }

    fun restorePurchases() {
        if (!purchasesAvailable) return
        LifetimeCancelPending.mark()
        viewModelScope.launch {
            try {
                if (purchaseRepository.restorePurchase()) {
                    Timber.d("Purchases restored successfully")
                } else {
                    Timber.w("Failed to restore purchases")
                    LifetimeCancelPending.clear()
                }
            } catch (error: Exception) {
                LifetimeCancelPending.clear()
                Timber.e(error, "Error restoring purchases")
            }
        }
    }

    fun clearError() {
        purchaseRepository.clearError()
    }

    fun debugToggleUnlock() {
        if (!BuildConfig.DEBUG || !purchasesAvailable) return
        val newState = !entitlementRepository.isUnlocked.value
        entitlementRepository.debugSetUnlocked(newState)
        _debugUnlockOverride.value = newState
        viewModelScope.launch { settingsRepository.setPurchased(newState) }
    }

    fun debugResetPurchaseState() {
        if (!BuildConfig.DEBUG || !purchasesAvailable) return
        entitlementRepository.debugReset()
        _debugUnlockOverride.value = null
        viewModelScope.launch {
            settingsRepository.setPurchased(false)
            settingsRepository.resetFreeExports()
        }
    }
}
