package com.healthmd.presentation.review

import android.app.Activity
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.countScheduledReviewSuccess
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.review.ReviewPromptResult
import com.healthmd.domain.review.ReviewPrompter
import com.healthmd.export.FakeBillingRepository
import com.healthmd.export.FakeSettingsRepository
import com.healthmd.presentation.review.ScheduledReviewMoment.Outcome
import io.mockk.mockk
import java.time.Duration
import java.time.LocalDate
import kotlinx.coroutines.test.runTest
import org.junit.Test

class ScheduledReviewMomentTest {
    private val now = 2_000_000_000_000L
    private val version = 53L
    private val activity = mockk<Activity>(relaxed = true)
    private val day = LocalDate.of(2026, 11, 20)
    private val fullSuccess = ExportResult(successCount = 1, totalCount = 1)

    private class CountingPrompter(
        override val isAvailable: Boolean = true,
        var result: ReviewPromptResult = ReviewPromptResult.Completed,
    ) : ReviewPrompter {
        var prompts = 0
        override suspend fun prompt(activity: Activity): ReviewPromptResult {
            prompts++
            return result
        }
    }

    private val settings = FakeSettingsRepository()
    private val billing = FakeBillingRepository(initialUnlocked = true)
    private val prompter = CountingPrompter()

    /** The calendar day the Archive is visited; the scheduled helper's last success is day + 1. */
    private var today: LocalDate = day.plusDays(1)

    private fun moment(policy: DistributionPolicy = DistributionPolicy.play(), reviewPrompter: ReviewPrompter = prompter) =
        ScheduledReviewMoment(settings, billing, reviewPrompter, policy, version, { now }, { today.toEpochDay() })

    /** Three scheduled full successes on two days: eligible, with a pending moment. */
    private suspend fun threeScheduledSuccesses(policy: DistributionPolicy = DistributionPolicy.play()) {
        settings.countScheduledReviewSuccess(fullSuccess, policy, day)
        settings.countScheduledReviewSuccess(fullSuccess, policy, day)
        settings.countScheduledReviewSuccess(fullSuccess, policy, day.plusDays(1))
    }

    @Test
    fun scheduledSuccessesAloneLeadToOnePromptOnTheNextCalmVisit() = runTest {
        threeScheduledSuccesses()
        val archive = moment()

        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.PROMPTED)
        assertThat(prompter.prompts).isEqualTo(1)
        val state = settings.getReviewPromptState(now)
        assertThat(state.lastAttemptEpochMillis).isEqualTo(now)
        assertThat(state.lastAttemptAppVersionCode).isEqualTo(version)

        // The moment is consumed: returning to the Archive doesn't ask again.
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.NO_MOMENT)
        // Nor does a later launch on a later day: the cooldown holds.
        today = today.plusDays(5)
        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(1)
    }

    @Test
    fun aScreenThatIsNotReadyKeepsTheMomentForLater() = runTest {
        threeScheduledSuccesses()
        val archive = moment()

        assertThat(archive.maybePrompt(activity) { false }).isEqualTo(Outcome.NOT_READY)
        assertThat(prompter.prompts).isEqualTo(0)
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.PROMPTED)
    }

    @Test
    fun belowTheThresholdNothingIsAskedTheSameDay() = runTest {
        today = day
        settings.countScheduledReviewSuccess(fullSuccess, DistributionPolicy.play(), day)
        settings.countScheduledReviewSuccess(fullSuccess, DistributionPolicy.play(), day)

        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun partialScheduledExportsLeaveNoMoment() = runTest {
        repeat(3) { i ->
            settings.countScheduledReviewSuccess(
                ExportResult(successCount = 1, totalCount = 2), DistributionPolicy.play(), day.plusDays(i.toLong()),
            )
        }

        today = day.plusDays(5)
        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(settings.takeScheduledReviewMoment()).isFalse()
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun withoutPaidAccessTheScheduledMomentDoesNotAskTheSameDay() = runTest {
        threeScheduledSuccesses()
        billing.isUnlocked.value = false

        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun fdroidAndNonPlayInstallsNeverAsk() = runTest {
        threeScheduledSuccesses()

        assertThat(moment(policy = DistributionPolicy.fdroid()).maybePrompt(activity) { true })
            .isEqualTo(Outcome.UNAVAILABLE)
        assertThat(moment(reviewPrompter = CountingPrompter(isAvailable = false)).maybePrompt(activity) { true })
            .isEqualTo(Outcome.UNAVAILABLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun fdroidScheduledExportsAreNotCounted() = runTest {
        threeScheduledSuccesses(policy = DistributionPolicy.fdroid())

        assertThat(settings.getReviewPromptState(now).successfulExportCount).isEqualTo(0)
        assertThat(settings.takeScheduledReviewMoment()).isFalse()
    }

    @Test
    fun aFailedPlayRequestStartsOnlyTheShortRetryCooldown() = runTest {
        threeScheduledSuccesses()
        prompter.result = ReviewPromptResult.Failed

        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.FAILED)
        val state = settings.getReviewPromptState(now)
        assertThat(state.lastFailedRequestEpochMillis).isEqualTo(now)
        assertThat(state.lastAttemptEpochMillis).isNull()
    }

    @Test
    fun theCooldownAfterAnEarlierAttemptStillApplies() = runTest {
        threeScheduledSuccesses()
        settings.recordReviewAttempt(now - Duration.ofDays(30).toMillis(), version - 1)

        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    // Return visit: anyone, free tier included, whose latest full success was on an earlier day.

    @Test
    fun aFreeUserReturningTheDayAfterTheirFreeExportIsAskedOnce() = runTest {
        billing.isUnlocked.value = false
        settings.recordReviewEligibleSuccess(day.toEpochDay())

        today = day
        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)

        today = day.plusDays(1)
        val archive = moment()
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.PROMPTED)
        assertThat(prompter.prompts).isEqualTo(1)
        assertThat(settings.getReviewPromptState(now).lastAttemptEpochMillis).isEqualTo(now)

        // Same launch: once. Later launches: the 120-day cooldown.
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.NO_MOMENT)
        today = day.plusDays(30)
        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(1)
    }

    @Test
    fun noSuccessfulExportMeansNoReturnVisitPrompt() = runTest {
        billing.isUnlocked.value = false
        val fresh = FakeSettingsRepository()
        today = day.plusDays(10)

        assertThat(
            ScheduledReviewMoment(fresh, billing, prompter, DistributionPolicy.play(), version, { now }, { today.toEpochDay() })
                .maybePrompt(activity) { true },
        ).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun theReturnVisitIsEvaluatedOncePerLaunch() = runTest {
        settings.recordReviewEligibleSuccess(day.toEpochDay())
        today = day
        val archive = moment()

        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        // The app stays open past midnight: no prompt until the next launch.
        today = day.plusDays(1)
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.NO_MOMENT)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun theReturnVisitWaitsForACalmScreen() = runTest {
        settings.recordReviewEligibleSuccess(day.toEpochDay())
        today = day.plusDays(2)
        val archive = moment()

        assertThat(archive.maybePrompt(activity) { false }).isEqualTo(Outcome.NOT_READY)
        var checks = 0
        // Ready for the first check, then a sheet opens before the card would appear.
        assertThat(archive.maybePrompt(activity) { checks++ == 0 }).isEqualTo(Outcome.NOT_READY)
        assertThat(archive.maybePrompt(activity) { true }).isEqualTo(Outcome.PROMPTED)
        assertThat(prompter.prompts).isEqualTo(1)
    }

    @Test
    fun theReturnVisitNeverAsksOutsidePlay() = runTest {
        settings.recordReviewEligibleSuccess(day.toEpochDay())
        today = day.plusDays(2)

        assertThat(moment(policy = DistributionPolicy.fdroid()).maybePrompt(activity) { true })
            .isEqualTo(Outcome.UNAVAILABLE)
        assertThat(moment(reviewPrompter = CountingPrompter(isAvailable = false)).maybePrompt(activity) { true })
            .isEqualTo(Outcome.UNAVAILABLE)
        assertThat(prompter.prompts).isEqualTo(0)
    }

    @Test
    fun aFailedReturnVisitRequestRetriesOnlyAfterTheShortCooldown() = runTest {
        settings.recordReviewEligibleSuccess(day.toEpochDay())
        today = day.plusDays(2)
        prompter.result = ReviewPromptResult.Failed

        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.FAILED)
        prompter.result = ReviewPromptResult.Completed
        assertThat(moment().maybePrompt(activity) { true }).isEqualTo(Outcome.NOT_ELIGIBLE)
        assertThat(prompter.prompts).isEqualTo(1)
    }
}
