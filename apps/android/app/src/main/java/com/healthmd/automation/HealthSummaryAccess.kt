package com.healthmd.automation

import android.content.Context
import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Off-by-default opt-in for `GET_HEALTH_SUMMARY`. The receiver is exported and cannot tell callers
 * apart, and this is the only action that returns health values to the caller, so the user must
 * switch it on (Settings › Advanced) before any app, Tasker or adb can read a day's summary.
 */
@Singleton
class HealthSummaryAccess @Inject constructor(@ApplicationContext context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val state = MutableStateFlow(prefs.getBoolean(KEY, false))

    val enabledFlow: StateFlow<Boolean> = state
    /** Read from storage each time so a write through another instance is seen. */
    val enabled: Boolean get() = prefs.getBoolean(KEY, false)

    fun setEnabled(value: Boolean) {
        prefs.edit().putBoolean(KEY, value).apply()
        state.value = value
    }

    private companion object {
        const val PREFS = "automation_health_summary_access"
        const val KEY = "enabled"
    }
}

@HiltViewModel
class HealthSummaryAccessViewModel @Inject constructor(
    private val access: HealthSummaryAccess,
) : ViewModel() {
    val enabled: StateFlow<Boolean> = access.enabledFlow
    fun setEnabled(value: Boolean) = access.setEnabled(value)
}
