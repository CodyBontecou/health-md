package com.healthmd.presentation.onboarding

import androidx.annotation.StringRes
import com.healthmd.R
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import java.time.LocalDate

/** Onboarding v2: Welcome, Packs, Health Connect, Folder, First note, Make it daily. */
enum class OnboardingStep { WELCOME, PACKS, HEALTH, FOLDER, FIRST_NOTE, DAILY }

/**
 * Where the Daily note is written. Google Drive uses the connected Drive destination when this
 * build can connect Drive ([OnboardingUiState.usesDrive]); otherwise it is a folder chosen in the
 * system picker, so [target] is the fallback's device folder.
 */
enum class OnboardingDestination(val target: ExportTarget) {
    LOCAL_FOLDER(ExportTarget.DEVICE_FOLDER),
    API_ENDPOINT(ExportTarget.API_ENDPOINT),
    GOOGLE_DRIVE(ExportTarget.DEVICE_FOLDER),
}

/** The destination "Make it daily" still needs; its primary button becomes this step. */
enum class MissingDestination { FOLDER, API_ENDPOINT, GOOGLE_DRIVE }

/** What "Make it daily" offers on this channel and access state. */
enum class DailyOffer {
    /** Play without paid access: a store-billed trial or subscription. */
    TRIAL,
    /** F-Droid included access, or Play access already active: enable the schedule directly. */
    ENABLE,
}

/** How a Play user without access pays on "Make it daily": the yearly trial, or Lifetime outright. */
enum class DailyChoice { TRIAL, LIFETIME }

/** Pure step rules shared by the screen and its tests. */
object OnboardingFlow {
    /** Name given to the existing default automation that onboarding configures. */
    const val DAILY_NOTE_NAME = "Daily note"
    const val DAILY_HOUR = 8
    const val DAILY_MINUTE = 0
    const val FIRST_NOTE_DAYS = 7L

    /** Progress dots cover the five setup steps; Make it daily has none. */
    const val PROGRESS_STEPS = 5

    fun next(step: OnboardingStep): OnboardingStep =
        OnboardingStep.entries.getOrElse(step.ordinal + 1) { OnboardingStep.DAILY }

    /** Make it daily follows a completed export, so it has no Back. */
    fun previous(step: OnboardingStep): OnboardingStep? = when (step) {
        OnboardingStep.WELCOME, OnboardingStep.DAILY -> null
        else -> OnboardingStep.entries[step.ordinal - 1]
    }

    fun progressIndex(step: OnboardingStep): Int? =
        if (step == OnboardingStep.DAILY) null else step.ordinal

    /** The last seven days, today included (Health Connect's default 30-day read window covers them). */
    fun firstNoteDates(today: LocalDate): List<LocalDate> =
        (FIRST_NOTE_DAYS - 1 downTo 0).map { today.minusDays(it) }

    fun dailyOffer(policy: DistributionPolicy, hasPaidAccess: Boolean): DailyOffer =
        if (policy.fullAccessIncluded || hasPaidAccess) DailyOffer.ENABLE else DailyOffer.TRIAL

    /**
     * The subscription Make it daily sells: the yearly plan with its 7-day trial when Play offers
     * one. A user Play no longer finds trial-eligible (an earlier subscription in this app) gets
     * the base plan without a trial, yearly first, so the step can still be paid for instead of
     * waiting on a trial that never arrives. The live store price is the only price shown.
     */
    fun trialOffer(offers: List<PurchaseOffer>): PurchaseOffer? =
        offers.firstOrNull { it.plan == PurchasePlan.YEARLY && it.hasSevenDayTrial }
            ?: offers.firstOrNull { it.hasSevenDayTrial }
            ?: offers.firstOrNull { it.plan == PurchasePlan.YEARLY }
            ?: offers.firstOrNull { it.plan == PurchasePlan.WEEKLY }

    /** Lifetime is offered beside the trial, so buying it never needs a trial first. */
    fun lifetimeOffer(offers: List<PurchaseOffer>): PurchaseOffer? =
        offers.firstOrNull { it.plan == PurchasePlan.LIFETIME }

    /** The two-way choice shows only when Play has priced both the trial and Lifetime. */
    fun showsDailyChoice(trialOffer: PurchaseOffer?, lifetimeOffer: PurchaseOffer?): Boolean =
        trialOffer != null && lifetimeOffer != null

    /** The offer the primary button buys; without the choice it is always the trial. */
    fun dailyPurchaseOffer(choice: DailyChoice, trialOffer: PurchaseOffer?, lifetimeOffer: PurchaseOffer?): PurchaseOffer? =
        if (choice == DailyChoice.LIFETIME && showsDailyChoice(trialOffer, lifetimeOffer)) lifetimeOffer else trialOffer

    /** Restore sits beside the trial only where this channel can restore a store purchase. */
    fun showsRestore(offer: DailyOffer, purchasesAvailable: Boolean): Boolean =
        offer == DailyOffer.TRIAL && purchasesAvailable

    /** The Make it daily error line: the restore's own billing error after Restore, else the trial error. */
    @StringRes
    fun dailyErrorMessage(error: BillingError?, afterRestore: Boolean): Int? = when {
        error == null -> null
        !afterRestore -> R.string.onboarding_daily_purchase_error
        error == BillingError.NO_PREVIOUS_PURCHASE -> R.string.billing_error_no_previous_purchase
        error == BillingError.SERVICE_UNAVAILABLE -> R.string.billing_error_service_unavailable
        else -> R.string.billing_error_restore_failed
    }

    fun canContinueFromPacks(selected: Int): Boolean = selected > 0

    /** "Google Drive/Health": the connected Drive folder as onboarding labels it. */
    fun driveLabel(folderLabel: String): String = "$DRIVE_LABEL/$folderLabel"

    private const val DRIVE_LABEL = "Google Drive"
}
