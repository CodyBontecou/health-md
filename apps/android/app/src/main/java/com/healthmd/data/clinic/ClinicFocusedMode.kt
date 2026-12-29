package com.healthmd.data.clinic

import android.content.Context
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.SettingsRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Someone who set up Health.md from a clinic link sees only the clinic: same app, no exports to
 * other places. People who already used Health.md, or bought it, never get this mode.
 */
@Singleton
class ClinicFocusedMode @Inject constructor(
    @ApplicationContext context: Context,
    private val settings: SettingsRepository,
    private val entitlements: EntitlementRepository,
    private val distribution: DistributionPolicy,
) {
    private val preferences = context.getSharedPreferences("clinic_focused_mode", Context.MODE_PRIVATE)
    private val mutableOn = MutableStateFlow(preferences.getBoolean(KEY, false))
    val isOn = mutableOn.asStateFlow()

    /** After joining. */
    suspend fun joined() {
        if (!settings.resolveOnboardingCompletion() &&
            appliesTo(purchased = entitlements.personalUnlocked.value, accessIncluded = distribution.fullAccessIncluded)) set(true)
    }

    /** "Use Health.md for myself": the full app, starting with its normal setup. The clinic stays. */
    fun leave() = set(false)

    private fun set(on: Boolean) {
        preferences.edit().putBoolean(KEY, on).apply()
        mutableOn.value = on
    }

    companion object {
        private const val KEY = "on"
        /** A build that includes full access says nothing about whether this person bought it. */
        internal fun appliesTo(purchased: Boolean, accessIncluded: Boolean) = accessIncluded || !purchased
    }
}
