package com.healthmd.testing

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import com.healthmd.automation.AutomationReceiver
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * e2e build only (reached through `healthmd-qa://health-summary`): sends the real
 * GET_HEALTH_SUMMARY ordered broadcast to this app's [AutomationReceiver] and publishes what the
 * broadcast returned as one line, because an Argent test cannot send an `adb` broadcast.
 * `access=on|off` sets the Settings opt-in first; without it the stored choice is used. `permission=denied` revokes Health Connect access in test mode for the probe and later reads.
 */
object HealthSummaryProbe {
    private val _line = MutableStateFlow<String?>(null)
    val line: StateFlow<String?> = _line

    fun run(context: Context, date: String?, denied: Boolean, accessEnabled: Boolean?) {
        accessEnabled?.let { com.healthmd.automation.HealthSummaryAccess(context.applicationContext).setEnabled(it) }
        TestMode.healthDeniedOverride = denied
        _line.value = null
        val intent = Intent(AutomationReceiver.ACTION_GET_HEALTH_SUMMARY)
            .setComponent(ComponentName(context.packageName, AutomationReceiver::class.java.name))
        if (date != null) intent.putExtra(AutomationReceiver.EXTRA_DATE, date)
        context.applicationContext.sendOrderedBroadcast(
            intent, null,
            object : BroadcastReceiver() {
                override fun onReceive(c: Context?, i: Intent?) {
                    _line.value = format(resultCode, resultData, getResultExtras(false))
                }
            },
            null, Activity.RESULT_OK, null, null,
        )
    }

    internal fun format(code: Int, data: String?, extras: android.os.Bundle?): String {
        val prefix = "com.healthmd.android.extra."
        val keys = extras?.keySet().orEmpty().map { it.removePrefix(prefix) }.sorted()
        val date = extras?.getString("${prefix}SUMMARY_DATE")
        val reason = extras?.getString("${prefix}FAILURE_REASON")
        return buildString {
            append("result=$code")
            if (date != null) append(" date=$date")
            if (reason != null) append(" reason=$reason")
            append(" keys=${keys.joinToString(",")}")
            append(" text=${extras?.getString("${prefix}SUMMARY_TEXT") ?: data.orEmpty()}")
        }
    }
}
