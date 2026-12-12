package com.healthmd.presentation.milestones

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.milestones.MilestoneName
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.presentation.navigation.PaywallEntryPoint
import com.healthmd.presentation.onboarding.DailyOffer
import com.healthmd.presentation.onboarding.NotePreviewState
import com.healthmd.presentation.onboarding.OnboardingStep
import com.healthmd.presentation.onboarding.SampleReason
import org.junit.Test

/** Labels must match the table in docs/analytics/app-milestones.md (and iOS). */
class MilestoneLabelsTest {
    private val yearlyTrial = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)
    private val yearlyNoTrial = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = false)
    private val lifetime = PurchaseOffer("l", "$79.99", PurchasePlan.LIFETIME)

    @Test
    fun namesMatchTheContract() {
        assertThat(MilestoneName.entries.map { it.wire }).containsExactly(
            "onboarding_step", "health_access", "destination", "first_note", "first_note_result", "daily_offer",
            "daily_offer_stuck", "purchase_tap", "purchase_done", "onboarding_done", "paywall_view", "paywall_tap",
            "first_export",
        ).inOrder()
    }

    @Test
    fun steps() {
        assertThat(OnboardingStep.entries.map(MilestoneLabels::step))
            .containsExactly("welcome", "packs", "health", "folder", "first_note", "daily").inOrder()
    }

    @Test
    fun healthAccess() {
        val requested = setOf("a", "b")
        assertThat(MilestoneLabels.healthAccess(requested, setOf("a", "b", "extra"))).isEqualTo("granted")
        assertThat(MilestoneLabels.healthAccess(requested, setOf("a"))).isEqualTo("partial")
        assertThat(MilestoneLabels.healthAccess(requested, emptySet())).isEqualTo("denied")
        assertThat(MilestoneLabels.healthAccess(requested, setOf("other"))).isEqualTo("denied")
        assertThat(MilestoneLabels.healthAccess(emptySet(), emptySet())).isEqualTo("denied")
        assertThat(MilestoneLabels.HEALTH_SKIPPED).isEqualTo("skipped")
    }

    @Test
    fun destination() {
        assertThat(MilestoneLabels.destination(usesDrive = true, usesFolder = false)).isEqualTo("drive")
        assertThat(MilestoneLabels.destination(usesDrive = false, usesFolder = true)).isEqualTo("folder")
        assertThat(MilestoneLabels.destination(usesDrive = false, usesFolder = false)).isEqualTo("api")
        assertThat(MilestoneLabels.DESTINATION_SKIPPED).isEqualTo("skipped")
    }

    @Test
    fun firstNote() {
        assertThat(MilestoneLabels.firstNote(NotePreviewState.Ready(emptyList()))).isEqualTo("real")
        assertThat(MilestoneLabels.firstNote(NotePreviewState.Sample(SampleReason.NO_DATA, emptyList()))).isEqualTo("sample_no_data")
        assertThat(MilestoneLabels.firstNote(NotePreviewState.Sample(SampleReason.NO_HEALTH_ACCESS, emptyList()))).isEqualTo("sample_no_access")
        assertThat(MilestoneLabels.firstNote(NotePreviewState.Loading)).isNull()
        assertThat(MilestoneLabels.firstNote(NotePreviewState.Idle)).isNull()
        assertThat(listOf(MilestoneLabels.FIRST_NOTE_SAVED, MilestoneLabels.FIRST_NOTE_SKIPPED)).containsExactly("saved", "skipped")
    }

    @Test
    fun dailyOfferReflectsWhatTheStepShows() {
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.ENABLE, purchasesAvailable = false, trialOffer = null)).isEqualTo("enable")
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.ENABLE, purchasesAvailable = true, trialOffer = yearlyTrial)).isEqualTo("enable")
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.TRIAL, purchasesAvailable = false, trialOffer = yearlyTrial)).isEqualTo("billing_unavailable")
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.TRIAL, purchasesAvailable = true, trialOffer = null)).isEqualTo("loading")
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.TRIAL, purchasesAvailable = true, trialOffer = yearlyTrial)).isEqualTo("trial")
        assertThat(MilestoneLabels.dailyOffer(DailyOffer.TRIAL, purchasesAvailable = true, trialOffer = yearlyNoTrial)).isEqualTo("subscribe")
        assertThat(MilestoneLabels.DAILY_OFFER_STUCK_AFTER_MS).isEqualTo(10_000L)
    }

    @Test
    fun purchases() {
        assertThat(MilestoneLabels.purchase(yearlyTrial)).isEqualTo("trial")
        assertThat(MilestoneLabels.purchase(yearlyNoTrial)).isEqualTo("subscribe")
        assertThat(MilestoneLabels.purchase(lifetime)).isEqualTo("lifetime")
        assertThat(MilestoneLabels.onboardingDone(true)).isEqualTo("scheduled")
        assertThat(MilestoneLabels.onboardingDone(false)).isEqualTo("manual")
    }

    @Test
    fun paywall() {
        assertThat(MilestoneLabels.paywallEntry(PaywallEntryPoint.EXPORT_LIMIT)).isEqualTo("export")
        assertThat(MilestoneLabels.paywallEntry(PaywallEntryPoint.SCHEDULE)).isEqualTo("schedule")
        assertThat(MilestoneLabels.paywallEntry(PaywallEntryPoint.UPGRADE)).isEqualTo("settings")
        assertThat(MilestoneLabels.paywallEntry(null)).isEqualTo("other")
        assertThat(PurchasePlan.entries.map(MilestoneLabels::paywallPlan)).containsExactly("weekly", "yearly", "lifetime").inOrder()
    }
}
