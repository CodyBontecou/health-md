package com.healthmd.testing

import android.os.Bundle
import com.healthmd.BuildConfig

/**
 * Launch-scoped UI test mode for automation (Argent, adb), mirroring Apple's `TestMode.swift`.
 *
 * Only the isolated `e2e` build type honors it (`BuildConfig.TEST_MODE_AVAILABLE`). That build
 * installs as `com.healthmd.android.e2e`, so a test launch never reads or rewrites the data of
 * the debug or release app on the same phone. Opt in per launch with intent extras:
 *
 * ```
 * adb shell am start -S -n com.healthmd.android.e2e/com.healthmd.presentation.MainActivity \
 *   --ez uitesting true --es UITEST_HEALTH_AUTHORIZED true --es UITEST_SHOW_ONBOARDING true
 * ```
 *
 * Values may be passed as `--es` strings or `--ez`/`--ei` primitives. Once a process enters
 * test mode it stays there until the process ends (`am start -S` restarts it), so a later
 * `launch-app` that only brings the activity forward keeps the same scenario.
 *
 * While active, Health Connect is never touched: [HealthConnectManager] reports the scenario's
 * permission state and serves [TestModeHealthFixtures] instead of real records.
 */
object TestMode {
    const val EXTRA_ENABLED = "uitesting"

    const val KEY_HEALTH_AUTHORIZED = "UITEST_HEALTH_AUTHORIZED"
    const val KEY_HEALTH_PARTIAL = "UITEST_HEALTH_PARTIAL"
    const val KEY_SHOW_ONBOARDING = "UITEST_SHOW_ONBOARDING"
    const val KEY_HAS_COMPLETED_ONBOARDING = "UITEST_HAS_COMPLETED_ONBOARDING"
    const val KEY_PURCHASE_UNLOCKED = "UITEST_PURCHASE_UNLOCKED"
    const val KEY_FREE_EXPORTS_USED = "UITEST_FREE_EXPORTS_USED"
    const val KEY_STATIC_PURCHASE_PRICES = "UITEST_STATIC_PURCHASE_PRICES"
    const val KEY_TRIAL_INELIGIBLE = "UITEST_TRIAL_INELIGIBLE"
    const val KEY_SHOW_RELEASE_NOTES = "UITEST_SHOW_RELEASE_NOTES"
    const val KEY_RELEASE_NOTES_LAST_SEEN = "UITEST_RELEASE_NOTES_LAST_SEEN"
    const val KEY_RELEASE_NOTES_CURRENT_VERSION = "UITEST_RELEASE_NOTES_CURRENT_VERSION"
    const val KEY_RESET_CHANGELOG_MEDIA = "UITEST_RESET_CHANGELOG_MEDIA"
    const val KEY_CHANGELOG_FIXTURE = "UITEST_CHANGELOG_FIXTURE"
    const val KEY_COLOR_SCHEME = "UITEST_COLOR_SCHEME"
    const val KEY_MILESTONES_REGION = "UITEST_MILESTONES_REGION"
    const val KEY_MILESTONES_RESET = "UITEST_MILESTONES_RESET"

    /** One launch's deterministic configuration. Unset optional values leave stored state alone. */
    data class Scenario(
        val healthAuthorized: Boolean = false,
        /** Only [PARTIAL_GRANT_PERMISSIONS] are granted; exports still run on that partial access. */
        val healthPartiallyAuthorized: Boolean = false,
        val showsOnboarding: Boolean = false,
        val hasCompletedOnboarding: Boolean = true,
        val purchaseUnlocked: Boolean? = null,
        val freeExportsUsed: Int? = null,
        val staticPurchasePrices: Boolean = false,
        /** With static prices: Play returns no free-trial offer (an earlier subscription). */
        val trialIneligible: Boolean = false,
        /** Lets the What's new sheet present in this debuggable build (normally suppressed). */
        val showsReleaseNotes: Boolean = false,
        /** The seen version an upgrade starts from (e.g. `4.0.0`); null starts from none seen. */
        val releaseNotesLastSeenVersion: String? = null,
        /**
         * The running version the changelog is read against, in place of the build's versionName;
         * the synthetic media fixture pins its own versions (e.g. `4.0.2`).
         */
        val releaseNotesCurrentVersion: String? = null,
        /** Clears the persisted changelog Media switch so the authors' defaults apply. */
        val resetsChangelogMediaPreference: Boolean = false,
        /** Replaces the bundled changelog with the synthetic one that has media of every kind. */
        val usesChangelogFixture: Boolean = false,
        /** Forces the changelog sheet's appearance, `light` or `dark`, for screenshots. */
        val changelogColorScheme: String? = null,
        /**
         * Play app milestones: forces the region rule, `opt-in` or `opt-out`, instead of asking
         * healthmd.app. Null keeps the cached or fetched rule.
         */
        val milestonesRegion: String? = null,
        /** Play app milestones: clears the sharing choice, once-per-install set and queue. */
        val resetsMilestones: Boolean = false,
    ) {
        /** The persisted onboarding flag this launch starts from. */
        val onboardingCompleted: Boolean get() = hasCompletedOnboarding && !showsOnboarding
    }

    @Volatile
    var scenario: Scenario? = null
        private set

    val isActive: Boolean get() = scenario != null

    /** Any read access is granted: full, or the partial scenario's subset. */
    val healthAuthorized: Boolean
        get() = scenario?.let { it.healthAuthorized || it.healthPartiallyAuthorized } == true

    /** Only a fixed subset of the requested read permissions is granted. */
    val healthPartiallyAuthorized: Boolean get() = scenario?.healthPartiallyAuthorized == true

    /** Record types granted by the partial scenario; every other requested type stays denied. */
    val PARTIAL_GRANT_PERMISSIONS: Set<String> = setOf(
        "android.permission.health.READ_STEPS",
        "android.permission.health.READ_HEART_RATE",
    )

    /** The partial scenario's grants within [requested], deterministic across devices. */
    fun partialGrant(requested: Set<String>): Set<String> = requested intersect PARTIAL_GRANT_PERMISSIONS

    /**
     * Activates test mode from a launch intent's extras. Returns the scenario only when this call
     * activated it, so the caller seeds persisted state once per process.
     */
    fun configure(extras: Bundle?, available: Boolean = BuildConfig.TEST_MODE_AVAILABLE): Scenario? {
        if (!available || isActive || extras == null) return null
        @Suppress("DEPRECATION") // Typed getters would reject a mix of --es and --ez values.
        val values = extras.keySet().associateWith { key -> extras.get(key)?.toString() }
        return parse(values, available)?.also { scenario = it }
    }

    /** Pure parser, separated from [Bundle] for unit tests. Does not activate test mode. */
    fun parse(values: Map<String, String?>, available: Boolean = true): Scenario? {
        if (!available || values[EXTRA_ENABLED].asFlag() != true) return null
        return Scenario(
            healthAuthorized = values[KEY_HEALTH_AUTHORIZED].asFlag() == true,
            healthPartiallyAuthorized = values[KEY_HEALTH_PARTIAL].asFlag() == true,
            showsOnboarding = values[KEY_SHOW_ONBOARDING].asFlag() == true,
            hasCompletedOnboarding = values[KEY_HAS_COMPLETED_ONBOARDING].asFlag() != false,
            purchaseUnlocked = values[KEY_PURCHASE_UNLOCKED].asFlag(),
            freeExportsUsed = values[KEY_FREE_EXPORTS_USED]?.trim()?.toIntOrNull()?.coerceAtLeast(0),
            staticPurchasePrices = values[KEY_STATIC_PURCHASE_PRICES].asFlag() == true,
            trialIneligible = values[KEY_TRIAL_INELIGIBLE].asFlag() == true,
            showsReleaseNotes = values[KEY_SHOW_RELEASE_NOTES].asFlag() == true,
            releaseNotesLastSeenVersion = values[KEY_RELEASE_NOTES_LAST_SEEN]?.trim()?.takeIf { it.isNotEmpty() },
            releaseNotesCurrentVersion = values[KEY_RELEASE_NOTES_CURRENT_VERSION]?.trim()?.takeIf { it.isNotEmpty() },
            resetsChangelogMediaPreference = values[KEY_SHOW_RELEASE_NOTES].asFlag() == true &&
                values[KEY_RESET_CHANGELOG_MEDIA].asFlag() != false,
            usesChangelogFixture = values[KEY_CHANGELOG_FIXTURE]?.trim()?.lowercase() == "media",
            changelogColorScheme = values[KEY_COLOR_SCHEME]?.trim()?.lowercase()?.takeIf { it == "light" || it == "dark" },
            milestonesRegion = values[KEY_MILESTONES_REGION]?.trim()?.lowercase()?.takeIf { it == "opt-in" || it == "opt-out" },
            resetsMilestones = values[KEY_MILESTONES_RESET].asFlag() == true,
        )
    }

    /** Unit-test hooks; production code never leaves test mode inside a process. */
    internal fun activateForTesting(value: Scenario?) {
        scenario = value
    }

    private fun String?.asFlag(): Boolean? = when (this?.trim()?.lowercase()) {
        "true", "1", "yes" -> true
        "false", "0", "no" -> false
        else -> null
    }
}
