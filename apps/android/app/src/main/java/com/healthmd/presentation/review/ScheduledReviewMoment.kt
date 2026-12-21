package com.healthmd.presentation.review

import android.app.Activity
import com.healthmd.BuildConfig
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.export.ReviewPromptPolicy
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.review.ReviewPromptResult
import com.healthmd.domain.review.ReviewPrompter
import com.healthmd.util.runCatchingCancellable
import java.time.LocalDate
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.sync.Mutex
import timber.log.Timber

/**
 * The calm Archive review moments (Android's counterpart of the Apple "dismissed
 * scheduled-export result" moment, plus a return visit).
 *
 * - Scheduled: scheduled full successes count toward [ReviewPromptPolicy] in the background and
 *   leave one pending moment ([SettingsRepository.recordScheduledReviewSuccess]). With paid access
 *   (scheduled exports are premium) and the usual threshold (3 full successes on 2 days), the next
 *   calm Archive visit may ask.
 * - Return visit: once per app process, the first calm Archive visit may ask anyone, free tier
 *   included, whose latest full success was on an earlier calendar day
 *   ([ReviewPromptPolicy.shouldRequestReturnVisitReview]). This reaches people who used their free
 *   export and came back, without asking during the export or its paywall.
 *
 * Both ask only for Play installs and share the cooldowns (120 days and a new version after a
 * completed flow, 7 days after a failed request). A pending moment is kept while the screen isn't
 * ready (a dialog or sheet holds focus) and consumed once it is evaluated.
 */
@Singleton
class ScheduledReviewMoment internal constructor(
    private val settingsRepository: SettingsRepository,
    private val entitlementRepository: EntitlementRepository,
    private val reviewPrompter: ReviewPrompter,
    private val distributionPolicy: DistributionPolicy,
    private val appVersionCode: Long,
    private val nowEpochMillis: () -> Long,
    private val todayEpochDay: () -> Long = { LocalDate.now().toEpochDay() },
) {
    @Inject constructor(
        settingsRepository: SettingsRepository,
        entitlementRepository: EntitlementRepository,
        reviewPrompter: ReviewPrompter,
        distributionPolicy: DistributionPolicy,
    ) : this(
        settingsRepository,
        entitlementRepository,
        reviewPrompter,
        distributionPolicy,
        BuildConfig.VERSION_CODE.toLong(),
        System::currentTimeMillis,
    )

    enum class Outcome { UNAVAILABLE, BUSY, NOT_READY, NO_MOMENT, NOT_ELIGIBLE, PROMPTED, FAILED }

    private val running = Mutex()

    /** The return-visit moment is evaluated at most once per process (one calm launch). */
    @Volatile private var returnVisitEvaluated = false

    /** [isReady]: the Archive is resumed and focused, with nothing else on screen. */
    suspend fun maybePrompt(activity: Activity, isReady: () -> Boolean): Outcome {
        if (!distributionPolicy.reviewPromptAvailable || !reviewPrompter.isAvailable) return Outcome.UNAVAILABLE
        if (!running.tryLock()) return Outcome.BUSY
        try {
            if (!isReady()) return Outcome.NOT_READY
            val pending = runCatchingCancellable { settingsRepository.takeScheduledReviewMoment() }
                .getOrElse { Timber.w(it, "Could not read the scheduled review moment"); false }
            val checkReturnVisit = !returnVisitEvaluated
            if (!pending && !checkReturnVisit) return Outcome.NO_MOMENT
            val now = nowEpochMillis()
            val state = runCatchingCancellable { settingsRepository.getReviewPromptState(now) }
                .getOrElse { Timber.w(it, "Could not read the review prompt state"); null }
            if (state == null) {
                returnVisitEvaluated = true
                return Outcome.NOT_ELIGIBLE
            }
            val scheduledEligible = pending &&
                entitlementRepository.isUnlocked.value &&
                ReviewPromptPolicy.shouldRequestReview(state, appVersionCode, now)
            val returnVisitEligible = checkReturnVisit &&
                ReviewPromptPolicy.shouldRequestReturnVisitReview(state, appVersionCode, now, todayEpochDay())
            if (!scheduledEligible && !returnVisitEligible) {
                returnVisitEvaluated = true
                return Outcome.NOT_ELIGIBLE
            }
            // Not ready now: the return visit stays open for the next calm resume.
            if (!isReady()) return Outcome.NOT_READY
            returnVisitEvaluated = true
            val completed = reviewPrompter.prompt(activity) == ReviewPromptResult.Completed
            runCatchingCancellable {
                if (completed) settingsRepository.recordReviewAttempt(now, appVersionCode)
                else settingsRepository.recordReviewRequestFailure(now)
            }.onFailure { Timber.e(it, "Failed to persist the Archive review request") }
            return if (completed) Outcome.PROMPTED else Outcome.FAILED
        } finally {
            running.unlock()
        }
    }
}
