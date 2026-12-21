package com.healthmd.domain.export

import java.time.Duration

/** Persisted review-request inputs. Never contains health data. */
data class ReviewPromptState(
    val successfulExportCount: Int,
    val successDayCount: Int,
    val lastAttemptEpochMillis: Long?,
    val lastAttemptAppVersionCode: Long?,
    val lastFailedRequestEpochMillis: Long?,
    /** Calendar day (epoch day) of the latest full success; null before the first one. */
    val lastSuccessEpochDay: Long? = null,
)

/**
 * When Health.md may ask Google Play for an in-app review. Mirrors the Apple
 * `ReviewManager` policy:
 * - every full success counts (manual or scheduled); partial and failed exports never do;
 * - eligible at [MINIMUM_SUCCESSFUL_EXPORTS] full successes on [MINIMUM_SUCCESS_DAYS]
 *   distinct days;
 * - after a completed Play flow, wait [COOLDOWN] and a new app version;
 * - after a failed Play request, wait [FAILED_REQUEST_RETRY] so it stops retrying
 *   after every export.
 * Only the foreground export UI asks; background work only counts.
 *
 * [shouldRequestReturnVisitReview] is the second, broader moment: someone whose latest full
 * success was on an earlier calendar day comes back to the app. It needs only one full success,
 * so people on the free tier (one free export) can be asked too, and never in the session of the
 * export or its paywall. The same cooldowns apply to both moments.
 */
object ReviewPromptPolicy {
    const val MINIMUM_SUCCESSFUL_EXPORTS = 3
    const val MINIMUM_SUCCESS_DAYS = 2
    val COOLDOWN: Duration = Duration.ofDays(120)
    val FAILED_REQUEST_RETRY: Duration = Duration.ofDays(7)
    const val RETURN_VISIT_MIN_SUCCESSFUL_EXPORTS = 1
    const val RETURN_VISIT_MIN_DAYS_AFTER_SUCCESS = 1L

    fun shouldRequestReview(
        state: ReviewPromptState,
        currentAppVersionCode: Long,
        nowEpochMillis: Long,
    ): Boolean {
        require(nowEpochMillis >= 0)
        if (state.successfulExportCount < MINIMUM_SUCCESSFUL_EXPORTS) return false
        if (state.successDayCount < MINIMUM_SUCCESS_DAYS) return false
        return cooldownsAllow(state, currentAppVersionCode, nowEpochMillis)
    }

    /**
     * A return visit: at least one full success, the latest on an earlier day than [todayEpochDay].
     * Free-tier users qualify. A success dated after today (clock change) fails closed.
     */
    fun shouldRequestReturnVisitReview(
        state: ReviewPromptState,
        currentAppVersionCode: Long,
        nowEpochMillis: Long,
        todayEpochDay: Long,
    ): Boolean {
        require(nowEpochMillis >= 0)
        if (state.successfulExportCount < RETURN_VISIT_MIN_SUCCESSFUL_EXPORTS) return false
        val lastSuccessDay = state.lastSuccessEpochDay ?: return false
        if (todayEpochDay - lastSuccessDay < RETURN_VISIT_MIN_DAYS_AFTER_SUCCESS) return false
        return cooldownsAllow(state, currentAppVersionCode, nowEpochMillis)
    }

    private fun cooldownsAllow(
        state: ReviewPromptState,
        currentAppVersionCode: Long,
        nowEpochMillis: Long,
    ): Boolean {
        if (!hasElapsed(state.lastFailedRequestEpochMillis, FAILED_REQUEST_RETRY, nowEpochMillis)) return false
        val lastAttempt = state.lastAttemptEpochMillis ?: return true
        if (!hasElapsed(lastAttempt, COOLDOWN, nowEpochMillis)) return false
        return state.lastAttemptAppVersionCode != currentAppVersionCode
    }

    /** Null means "never"; a corrupt or future timestamp fails closed. */
    private fun hasElapsed(epochMillis: Long?, duration: Duration, nowEpochMillis: Long): Boolean {
        if (epochMillis == null) return true
        if (epochMillis < 0 || epochMillis > nowEpochMillis) return false
        return nowEpochMillis - epochMillis >= duration.toMillis()
    }
}
