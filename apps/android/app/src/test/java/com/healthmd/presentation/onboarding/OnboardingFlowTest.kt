package com.healthmd.presentation.onboarding

import com.google.common.truth.Truth.assertThat
import com.healthmd.R
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.presentation.export.ExportUiState
import java.time.LocalDate
import org.junit.Test

class OnboardingFlowTest {
    @Test
    fun stepsRunWelcomeToMakeItDailyWithoutAReadyOrAccessPage() {
        assertThat(OnboardingStep.entries).containsExactly(
            OnboardingStep.WELCOME, OnboardingStep.PACKS, OnboardingStep.HEALTH,
            OnboardingStep.FOLDER, OnboardingStep.FIRST_NOTE, OnboardingStep.DAILY,
        ).inOrder()
        assertThat(OnboardingFlow.next(OnboardingStep.HEALTH)).isEqualTo(OnboardingStep.FOLDER)
        assertThat(OnboardingFlow.next(OnboardingStep.DAILY)).isEqualTo(OnboardingStep.DAILY)
    }

    @Test
    fun backIsUnavailableOnWelcomeAndAfterTheExport() {
        assertThat(OnboardingFlow.previous(OnboardingStep.WELCOME)).isNull()
        assertThat(OnboardingFlow.previous(OnboardingStep.DAILY)).isNull()
        assertThat(OnboardingFlow.previous(OnboardingStep.FIRST_NOTE)).isEqualTo(OnboardingStep.FOLDER)
        assertThat(OnboardingFlow.progressIndex(OnboardingStep.DAILY)).isNull()
        assertThat(OnboardingFlow.progressIndex(OnboardingStep.FIRST_NOTE)).isEqualTo(OnboardingFlow.PROGRESS_STEPS - 1)
    }

    @Test
    fun firstNoteCoversTheLastSevenDaysIncludingToday() {
        val dates = OnboardingFlow.firstNoteDates(LocalDate.of(2026, 11, 12))
        assertThat(dates.first()).isEqualTo(LocalDate.of(2026, 11, 6))
        assertThat(dates.last()).isEqualTo(LocalDate.of(2026, 11, 12))
        assertThat(dates).hasSize(7)
    }

    @Test
    fun playOffersTheTrialUntilPaidAccessAndFdroidEnablesDirectly() {
        val play = DistributionPolicy.play()
        assertThat(OnboardingFlow.dailyOffer(play, hasPaidAccess = false)).isEqualTo(DailyOffer.TRIAL)
        assertThat(OnboardingFlow.dailyOffer(play, hasPaidAccess = true)).isEqualTo(DailyOffer.ENABLE)
        assertThat(OnboardingFlow.dailyOffer(DistributionPolicy.fdroid(), hasPaidAccess = false)).isEqualTo(DailyOffer.ENABLE)
        // Unavailable billing never enables a schedule without access.
        assertThat(OnboardingFlow.dailyOffer(play.copy(purchasesAvailable = false), hasPaidAccess = false))
            .isEqualTo(DailyOffer.TRIAL)
    }

    @Test
    fun restoreShowsBesideTheTrialOnlyWhereStorePurchasesExist() {
        assertThat(OnboardingFlow.showsRestore(DailyOffer.TRIAL, purchasesAvailable = true)).isTrue()
        // Sideload/F-Droid-style builds have no store purchase to restore.
        assertThat(OnboardingFlow.showsRestore(DailyOffer.TRIAL, purchasesAvailable = false)).isFalse()
        // Access already active: nothing to restore.
        assertThat(OnboardingFlow.showsRestore(DailyOffer.ENABLE, purchasesAvailable = true)).isFalse()
    }

    @Test
    fun dailyErrorExplainsARestoreFailureWithTheRestoreMessage() {
        assertThat(OnboardingFlow.dailyErrorMessage(null, afterRestore = true)).isNull()
        assertThat(OnboardingFlow.dailyErrorMessage(BillingError.PURCHASE_FAILED, afterRestore = false))
            .isEqualTo(R.string.onboarding_daily_purchase_error)
        assertThat(OnboardingFlow.dailyErrorMessage(BillingError.RESTORE_FAILED, afterRestore = true))
            .isEqualTo(R.string.billing_error_restore_failed)
        assertThat(OnboardingFlow.dailyErrorMessage(BillingError.NO_PREVIOUS_PURCHASE, afterRestore = true))
            .isEqualTo(R.string.billing_error_no_previous_purchase)
        assertThat(OnboardingFlow.dailyErrorMessage(BillingError.SERVICE_UNAVAILABLE, afterRestore = true))
            .isEqualTo(R.string.billing_error_service_unavailable)
    }

    @Test
    fun trialUsesTheLiveYearlyTrialOffer() {
        val weekly = PurchaseOffer("w", "$2.99", PurchasePlan.WEEKLY)
        val yearly = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)
        assertThat(OnboardingFlow.trialOffer(listOf(weekly, yearly))).isEqualTo(yearly)
        assertThat(OnboardingFlow.trialOffer(emptyList())).isNull()
    }

    @Test
    fun aTrialIneligibleAccountIsSoldTheBasePlanInsteadOfWaitingForATrial() {
        // Play omits the trial offer for an account that already had a subscription in this app.
        // Make it daily must still be payable: yearly base plan first, then weekly.
        val weekly = PurchaseOffer("w", "$2.99", PurchasePlan.WEEKLY)
        val yearly = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY)
        val lifetime = PurchaseOffer("l", "$49.99", PurchasePlan.LIFETIME)
        val offers = listOf(weekly, yearly, lifetime)
        val subscription = OnboardingFlow.trialOffer(offers)

        assertThat(subscription).isEqualTo(yearly)
        assertThat(subscription!!.hasSevenDayTrial).isFalse()
        assertThat(OnboardingFlow.trialOffer(listOf(weekly, lifetime))).isEqualTo(weekly)
        assertThat(OnboardingFlow.trialOffer(listOf(lifetime))).isNull()
        // Lifetime stays on offer beside the subscription.
        val life = OnboardingFlow.lifetimeOffer(offers)
        assertThat(OnboardingFlow.showsDailyChoice(subscription, life)).isTrue()
        assertThat(OnboardingFlow.dailyPurchaseOffer(DailyChoice.TRIAL, subscription, life)).isEqualTo(yearly)
        assertThat(OnboardingFlow.dailyPurchaseOffer(DailyChoice.LIFETIME, subscription, life)).isEqualTo(lifetime)
    }

    @Test
    fun lifetimeIsOfferedBesideTheTrialWithoutStartingIt() {
        val weekly = PurchaseOffer("w", "$2.99", PurchasePlan.WEEKLY, hasSevenDayTrial = true)
        val yearly = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)
        val lifetime = PurchaseOffer("l", "$49.99", PurchasePlan.LIFETIME)
        val offers = listOf(weekly, yearly, lifetime)
        val trial = OnboardingFlow.trialOffer(offers)
        val life = OnboardingFlow.lifetimeOffer(offers)

        assertThat(life).isEqualTo(lifetime)
        assertThat(OnboardingFlow.showsDailyChoice(trial, life)).isTrue()
        assertThat(OnboardingFlow.dailyPurchaseOffer(DailyChoice.TRIAL, trial, life)).isEqualTo(yearly)
        assertThat(OnboardingFlow.dailyPurchaseOffer(DailyChoice.LIFETIME, trial, life)).isEqualTo(lifetime)
    }

    @Test
    fun withoutBothPricesTheStepKeepsTheTrialOnly() {
        val yearly = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true)
        val lifetime = PurchaseOffer("l", "$49.99", PurchasePlan.LIFETIME)
        assertThat(OnboardingFlow.lifetimeOffer(listOf(yearly))).isNull()
        assertThat(OnboardingFlow.showsDailyChoice(yearly, null)).isFalse()
        assertThat(OnboardingFlow.showsDailyChoice(null, lifetime)).isFalse()
        // A stale Lifetime selection never buys Lifetime once the choice is hidden.
        assertThat(OnboardingFlow.dailyPurchaseOffer(DailyChoice.LIFETIME, yearly, null)).isEqualTo(yearly)
    }

    @Test
    fun firstNoteSaysWhatSavingCosts() {
        val first = OnboardingUiState(setupExportAvailable = true)
        assertThat(firstNoteFreeText(first)).isEqualTo(com.healthmd.R.string.onboarding_note_free_setup)
        assertThat(firstNoteFreeText(first.copy(setupExportAvailable = false))).isEqualTo(com.healthmd.R.string.onboarding_note_free)
        assertThat(firstNoteFreeText(first.copy(hasPaidAccess = true))).isNull()
    }

    @Test
    fun firstNoteActionUsesTheFreeExportOnlyForRealNotes() {
        val dates = OnboardingFlow.firstNoteDates(LocalDate.of(2026, 11, 12))
        val sample = OnboardingUiState(
            note = NotePreviewState.Sample(SampleReason.NO_DATA, OnboardingSampleNote.days(dates, setOf())),
            folderUri = "content://tree", folderName = "Obsidian",
        )
        val freeLeft = ExportUiState(freeExportsRemaining = 1, isPurchased = false)
        assertThat(firstNoteAction(sample, freeLeft)).isEqualTo(FirstNoteAction.Finish)

        val days = dates.mapIndexed { i, d -> OnboardingNoteDay(d, raw = if (i % 2 == 0) "x" else null) }
        val ready = sample.copy(note = NotePreviewState.Ready(days))
        assertThat(firstNoteAction(ready, freeLeft))
            .isEqualTo(FirstNoteAction.Save(count = 4, destination = "Obsidian/health", sends = false))
        assertThat(firstNoteAction(ready, ExportUiState(freeExportsRemaining = 0, isPurchased = false)))
            .isEqualTo(FirstNoteAction.FreeUsed)
        assertThat(firstNoteAction(ready.copy(folderUri = null), freeLeft)).isEqualTo(FirstNoteAction.ChooseFolder)

        // API destination: send to the saved endpoint with the same free export, else finish.
        val api = ready.copy(destination = OnboardingDestination.API_ENDPOINT)
        assertThat(firstNoteAction(api, freeLeft)).isEqualTo(FirstNoteAction.Finish)
        val endpoint = com.healthmd.domain.model.SavedAPIEndpoint("e", "Home server", "https://api.example.com/health")
        assertThat(firstNoteAction(api.copy(apiEndpoint = endpoint), freeLeft))
            .isEqualTo(FirstNoteAction.Save(count = 4, destination = "Home server", sends = true))
    }
}
