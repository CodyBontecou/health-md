package com.healthmd.testing

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.healthmd.automation.AutomationReceiver
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.repository.SettingsRepository
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import kotlinx.coroutines.launch

/**
 * E2E-only driver for the automation broadcast API. Argent can neither send broadcasts nor pass
 * launch extras, so a test opens a `healthmd-qa://automation` link (src/e2e/AndroidManifest.xml):
 *
 * - `?op=seed` makes the active automation's schedule enabled (creating its entry when absent),
 *   with the same store and scheduler calls as the Automations switch, and unlocks configuration.
 * - `?op=lock&value=true|false` sets Prevent accidental changes.
 * - `?op=set-schedule-enabled&enabled=true|false[&profile=ref]` sends a real ordered broadcast of
 *   SET_SCHEDULE_ENABLED to [AutomationReceiver] and shows the result code, text and extras.
 *
 * The result lines are plain TextViews so a test can assert them; "Done" returns to the app.
 */
@AndroidEntryPoint
class AutomationQaActivity : ComponentActivity() {
    @Inject lateinit var settings: SettingsRepository
    @Inject lateinit var profiles: ExportProfileRepository
    @Inject lateinit var entries: ScheduledProfileEntryStore
    @Inject lateinit var profileScheduler: ScheduledProfileScheduler

    private lateinit var column: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 96, 48, 48)
        }
        setContentView(column)
        column.addView(Button(this).apply {
            text = "Done"
            setOnClickListener { finish() }
        })
        line("Automation QA")
        val data = intent?.data
        val op = data?.getQueryParameter("op")
        lifecycleScope.launch {
            try {
                when (op) {
                    "seed" -> seed()
                    "lock" -> {
                        val value = data.getQueryParameter("value") == "true"
                        settings.setPreventAccidentalChanges(value)
                        line("lock: $value")
                    }
                    "set-schedule-enabled" ->
                        send(data.getQueryParameter("enabled"), data.getQueryParameter("profile"))
                    else -> line("error: unknown op $op")
                }
            } catch (e: Exception) {
                line("error: ${e.javaClass.simpleName}")
            }
        }
    }

    private suspend fun seed() {
        settings.setPreventAccidentalChanges(false)
        val profile = profiles.getActiveProfile() ?: profiles.getProfiles().firstOrNull()
        if (profile == null) {
            line("error: no automation")
            return
        }
        if (entries.entry(profile.id) == null) {
            entries.upsert(
                ScheduledProfileEntry(
                    profileId = profile.id,
                    isEnabled = true,
                    anchorEpochDay = java.time.LocalDate.now().toEpochDay(),
                    hour = 8,
                    minute = 0,
                    cadenceUnit = ScheduledProfileCadenceUnit.DAY,
                    lookbackDays = 1,
                    zoneId = java.time.ZoneId.systemDefault().id,
                ),
            )
        } else {
            entries.update(profile.id) { it.copy(isEnabled = true) }
        }
        profileScheduler.reconcile()
        line("seeded: ${profile.name} enabled=${entries.entry(profile.id)?.isEnabled}")
    }

    private fun send(enabled: String?, profile: String?) {
        val intent = Intent(AutomationReceiver.ACTION_SET_SCHEDULE_ENABLED)
            .setComponent(ComponentName(this, AutomationReceiver::class.java))
        if (enabled != null) intent.putExtra(AutomationReceiver.EXTRA_ENABLED, enabled == "true")
        if (!profile.isNullOrBlank()) intent.putExtra(AutomationReceiver.EXTRA_PROFILE, profile)
        sendOrderedBroadcast(intent, null, object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val extras = getResultExtras(false)
                fun flag(key: String) = extras?.takeIf { it.containsKey(key) }?.getBoolean(key)
                line("code: $resultCode")
                line("message: ${resultData.orEmpty()}")
                line("ENABLED: ${flag(AutomationReceiver.EXTRA_ENABLED)}")
                line("CHANGED: ${flag(AutomationReceiver.EXTRA_CHANGED)}")
            }
        }, null, 0, null, null)
    }

    private fun line(text: String) {
        column.addView(TextView(this).apply { this.text = text; textSize = 18f })
    }
}
