package com.healthmd.domain.milestones

/**
 * Anonymous onboarding milestones (`docs/analytics/app-milestones.md`).
 *
 * Shared code reports milestones through this port only. The Google Play flavor binds the
 * recorder, which keeps consent, the once-per-install set, the queue and the endpoint; the
 * F-Droid flavor binds [None], so none of that state or network code exists in its APK.
 */
interface AppMilestones {
    /** Queues [name]/[label] once per install while sharing is on; otherwise does nothing. */
    fun record(name: MilestoneName, label: String = "")

    /** Sends the pending batch now (onboarding changed step). Never blocks the caller. */
    fun flush()

    /** F-Droid and tests: records and sends nothing. */
    object None : AppMilestones {
        override fun record(name: MilestoneName, label: String) = Unit
        override fun flush() = Unit
    }
}

/** The contract's milestone names. Labels come from [com.healthmd.presentation.milestones.MilestoneLabels]. */
enum class MilestoneName(val wire: String) {
    ONBOARDING_STEP("onboarding_step"),
    HEALTH_ACCESS("health_access"),
    DESTINATION("destination"),
    FIRST_NOTE("first_note"),
    FIRST_NOTE_RESULT("first_note_result"),
    DAILY_OFFER("daily_offer"),
    DAILY_OFFER_STUCK("daily_offer_stuck"),
    PURCHASE_TAP("purchase_tap"),
    PURCHASE_DONE("purchase_done"),
    ONBOARDING_DONE("onboarding_done"),
    PAYWALL_VIEW("paywall_view"),
    PAYWALL_TAP("paywall_tap"),
    FIRST_EXPORT("first_export"),
}
