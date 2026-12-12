package com.healthmd.presentation.milestones

import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.presentation.navigation.PaywallEntryPoint
import com.healthmd.presentation.onboarding.DailyOffer
import com.healthmd.presentation.onboarding.NotePreviewState
import com.healthmd.presentation.onboarding.OnboardingStep
import com.healthmd.presentation.onboarding.SampleReason

/**
 * Maps app state to the labels of `docs/analytics/app-milestones.md`. Pure, so the meanings
 * stay identical to the contract table (and to iOS) under unit test.
 */
object MilestoneLabels {
    fun step(step: OnboardingStep): String = when (step) {
        OnboardingStep.WELCOME -> "welcome"
        OnboardingStep.PACKS -> "packs"
        OnboardingStep.HEALTH -> "health"
        OnboardingStep.FOLDER -> "folder"
        OnboardingStep.FIRST_NOTE -> "first_note"
        OnboardingStep.DAILY -> "daily"
    }

    /** The Health Connect request's result: every requested type, some, or none. */
    fun healthAccess(requested: Set<String>, granted: Set<String>): String {
        val allowed = granted intersect requested
        return when {
            requested.isEmpty() || allowed.isEmpty() -> "denied"
            allowed.size == requested.size -> "granted"
            else -> "partial"
        }
    }

    const val HEALTH_SKIPPED = "skipped"

    /** The destination the Folder step ended with. */
    fun destination(usesDrive: Boolean, usesFolder: Boolean): String = when {
        usesDrive -> "drive"
        usesFolder -> "folder"
        else -> "api"
    }

    const val DESTINATION_SKIPPED = "skipped"

    /** Null while the preview is still loading. */
    fun firstNote(note: NotePreviewState): String? = when (note) {
        is NotePreviewState.Ready -> "real"
        is NotePreviewState.Sample -> when (note.reason) {
            SampleReason.NO_DATA -> "sample_no_data"
            SampleReason.NO_HEALTH_ACCESS -> "sample_no_access"
        }
        NotePreviewState.Idle, NotePreviewState.Loading -> null
    }

    const val FIRST_NOTE_SAVED = "saved"
    const val FIRST_NOTE_SKIPPED = "skipped"

    /**
     * What "Make it daily?" shows, in the order the step itself decides it: access already
     * active, billing unavailable, no store price yet, then the priced offer with or without
     * the 7-day trial.
     */
    fun dailyOffer(offer: DailyOffer, purchasesAvailable: Boolean, trialOffer: PurchaseOffer?): String = when {
        offer == DailyOffer.ENABLE -> "enable"
        !purchasesAvailable -> "billing_unavailable"
        trialOffer == null -> DAILY_OFFER_LOADING
        trialOffer.hasSevenDayTrial -> "trial"
        else -> "subscribe"
    }

    const val DAILY_OFFER_LOADING = "loading"

    /** Seconds "Make it daily?" may wait for a store price before `daily_offer_stuck`. */
    const val DAILY_OFFER_STUCK_AFTER_MS = 10_000L

    /** The purchase a "Make it daily?" button starts: Lifetime, the trial, or a plain subscription. */
    fun purchase(offer: PurchaseOffer): String = when {
        offer.plan == PurchasePlan.LIFETIME -> "lifetime"
        offer.hasSevenDayTrial -> "trial"
        else -> "subscribe"
    }

    fun onboardingDone(scheduled: Boolean): String = if (scheduled) "scheduled" else "manual"

    /** What opened the full paywall. */
    fun paywallEntry(entryPoint: PaywallEntryPoint?): String = when (entryPoint) {
        PaywallEntryPoint.EXPORT_LIMIT -> "export"
        PaywallEntryPoint.SCHEDULE -> "schedule"
        PaywallEntryPoint.UPGRADE -> "settings"
        null -> "other"
    }

    fun paywallPlan(plan: PurchasePlan): String = when (plan) {
        PurchasePlan.WEEKLY -> "weekly"
        PurchasePlan.YEARLY -> "yearly"
        PurchasePlan.LIFETIME -> "lifetime"
    }
}
