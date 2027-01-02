package com.healthmd.testing.clinic

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.data.clinic.ClinicConnectionCoordinator
import com.healthmd.data.clinicsync.ClinicSyncDoorbellManager
import com.healthmd.data.clinicsync.EncryptedClinicSyncDoorbellStorage
import com.healthmd.presentation.MainActivity
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * E2E-only driver for the clinic daily connection. Argent cannot pass Android launch extras or
 * receive FCM, so a test opens `healthmd-qa://clinic?op=…` (src/e2e/AndroidManifest.xml):
 *
 * - `op=reset`: leave any clinic (as Disconnect does), dismiss an ended notice, clear QA switches
 *   and the app's notifications.
 * - `op=seed&state=editable|private|server|return|v1|sharing-off|pending|ended`: reset, then reach that state through
 *   the real join path with a synthetic code ([SyntheticClinicCodes]); `ended` then has the
 *   synthetic service deny the refresh, as a clinic ending access does.
 * - `op=network&mode=offline|online|deny|clinic-offline`: the synthetic licensing service is unreachable,
 *   reachable, or denies refresh (sponsorship ended).
 * - `op=export&result=ok|fail`: the next clinic sends succeed or fail.
 * - `op=request&change=more|reset`: the clinic asks this patient for three more types at 08:00 and no
 *   longer for workouts, or goes back to the original; `op=nodata`: a daily send found no data.
 * - `op=setup&done=false|true`: a phone before or after Health.md's own setup; restarts the screens.
 * - `op=policy&change=bump|reset`: the clinic saves a new policy (higher version, its own server),
 *   or goes back to the original; a redeem with the old previewed version answers `policy_changed`.
 * - `op=ring`: the doorbell rings, as an FCM data message would (`onSyncRequestReceived`).
 * - `op=tap`: the patient taps the request notification.
 * - `op=locale&tag=pt-BR|system`: the app language (Android 13+ per-app locale), for the Portuguese test.
 * - `op=run`: the daily send is due now, through the real scheduled worker. The clinic's address never
 *   resolves, so the prepared upload stays stored; prints which categories it holds, never values.
 * - `op=purchase&unlocked=true|false`: the personal plan, so Settings can show clinic-sponsored access.
 *
 * Each op prints `<op>: <result>` and a `status:` line; "Done" returns to the app.
 */
@AndroidEntryPoint
class ClinicQaActivity : ComponentActivity() {
    @Inject lateinit var manager: ClinicSponsorshipManager
    @Inject lateinit var connection: ClinicConnectionCoordinator
    @Inject lateinit var doorbell: ClinicSyncDoorbellManager
    @Inject lateinit var doorbellStorage: EncryptedClinicSyncDoorbellStorage
    @Inject lateinit var synthetic: SyntheticClinicEnvironment
    @Inject lateinit var settings: com.healthmd.domain.repository.SettingsRepository
    @Inject lateinit var entitlements: com.healthmd.domain.repository.EntitlementRepository

    @Inject lateinit var profiles: com.healthmd.data.settings.ExportProfileRepository
    @Inject lateinit var history: com.healthmd.domain.repository.ExportHistoryRepository

    @Inject lateinit var entries: com.healthmd.data.scheduler.ScheduledProfileEntryStore
    @Inject lateinit var scheduler: com.healthmd.data.scheduler.ScheduledProfileScheduler
    @Inject lateinit var focusedMode: com.healthmd.data.clinic.ClinicFocusedMode

    private lateinit var column: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 96, 48, 48) }
        setContentView(column)
        column.addView(Button(this).apply { text = "Done"; setOnClickListener { finish() } })
        line("Clinic QA")
        val data = intent?.data
        val op = data?.getQueryParameter("op")
        lifecycleScope.launch {
            try {
                when (op) {
                    "reset" -> { reset(); line("reset: done") }
                    "seed" -> seed(data.getQueryParameter("state").orEmpty())
                    "network" -> network(data.getQueryParameter("mode").orEmpty())
                    "export" -> {
                        synthetic.exportFails = data.getQueryParameter("result") == "fail"
                        line("export: ${if (synthetic.exportFails) "fail" else "ok"}")
                    }
                    "locale" -> {
                        val tag = data.getQueryParameter("tag").orEmpty()
                        val locales = if (tag == "system") android.os.LocaleList.getEmptyLocaleList()
                        else android.os.LocaleList.forLanguageTags(tag)
                        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                            getSystemService(android.app.LocaleManager::class.java).applicationLocales = locales
                            line("locale: $tag")
                        } else line("error: per-app locale needs Android 13")
                    }
                    "purchase" -> {
                        val unlocked = data.getQueryParameter("unlocked") == "true"
                        settings.setPurchased(unlocked)
                        entitlements.debugSetUnlocked(unlocked)
                        line("purchase: $unlocked")
                    }
                    "setup" -> {
                        // As on a new phone: before Health.md's own setup, without a plan. The app restarts its screens.
                        val done = data.getQueryParameter("done") == "true"
                        reset()
                        settings.setPurchased(done)
                        entitlements.debugSetUnlocked(done)
                        settings.setOnboardingCompleted(done)
                        startActivity(Intent(this@ClinicQaActivity, MainActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
                        finish()
                        return@launch
                    }
                    "policy" -> {
                        synthetic.policyRevision = if (data.getQueryParameter("change") == "bump") synthetic.policyRevision + 1 else 0
                        line("policy: revision ${synthetic.policyRevision}")
                    }
                    "request" -> {
                        synthetic.asksForMore = data.getQueryParameter("change") == "more"
                        manager.refresh()
                        line("request: revision ${manager.status.value.request?.revision ?: "none"}")
                    }
                    "nodata" -> {
                        val profile = manager.status.value.managedProfileId?.let { profiles.profileById(it) }
                        val yesterday = java.time.LocalDate.now().minusDays(1)
                        history.insertEntry(com.healthmd.domain.model.ExportHistoryEntry(timestamp = System.currentTimeMillis(),
                            source = com.healthmd.domain.model.ExportSource.SCHEDULED, dateRangeStart = yesterday, dateRangeEnd = yesterday,
                            successCount = 0, totalCount = 1, failureReason = com.healthmd.domain.model.ExportFailureReason.NO_HEALTH_DATA,
                            target = com.healthmd.domain.model.ExportTarget.API_ENDPOINT, targetLabel = "intake.clinic.example",
                            profileName = profile?.name))
                        line("nodata: ${profile != null}")
                    }
                    "run" -> run()
                    "ring" -> {
                        val wakeId = doorbellStorage.load()?.wakeId
                        if (wakeId == null) line("ring: no doorbell") else {
                            doorbell.onSyncRequestReceived(wakeId)
                            line("ring: sent")
                        }
                        line("doorbell: ${if (doorbellStorage.load() != null) "registered" else "none"}")
                    }
                    "tap" -> {
                        val wakeId = doorbellStorage.load()?.wakeId
                        if (wakeId == null) line("tap: no doorbell") else {
                            startActivity(Intent(this@ClinicQaActivity, MainActivity::class.java)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                                .putExtra(MainActivity.EXTRA_CLINIC_SYNC_WAKE_ID, wakeId))
                            finish()
                            return@launch
                        }
                    }
                    else -> line("error: unknown op $op")
                }
            } catch (error: Exception) {
                line("error: ${error.javaClass.simpleName}")
            }
            status()
        }
    }

    private suspend fun reset() {
        // Clinic notifications from an earlier run must not satisfy this run's checks.
        getSystemService(android.app.NotificationManager::class.java).cancelAll()
        doorbell.disable()
        synthetic.resetFlags()
        focusedMode.leave()
        if (manager.status.value.hasMembership || manager.status.value.enrollmentPending) manager.disconnect()
        connection.reconcile(manager.status.value)
        manager.clearEnded()
    }

    private suspend fun seed(state: String) {
        reset()
        val kind = when (state) {
            "editable", "sharing-off", "ended" -> SyntheticClinicCodes.EDITABLE
            "private" -> SyntheticClinicCodes.PRIVATE
            "server" -> SyntheticClinicCodes.SERVER
            "return" -> SyntheticClinicCodes.RETURN_LINK
            "v1" -> SyntheticClinicCodes.NO_POLICY
            "pending" -> SyntheticClinicCodes.OFFLINE
            else -> { line("error: unknown state $state"); return }
        }
        try {
            val preview = manager.preview(SyntheticClinicCodes.code(kind))
            manager.enroll(preview.code, preview.policy, preview.request, preview.request?.let {
                com.healthmd.domain.billing.ClinicDataChoice.answer(
                    com.healthmd.domain.billing.ClinicDataChoice.suggested(it), it.sendAt, it) })
        } catch (error: Exception) {
            if (state != "pending") throw error
        }
        if (state != "pending") connection.agree()
        when (state) {
            "sharing-off" -> { manager.setSharingAuthorized(false); connection.reconcile(manager.status.value) }
            "ended" -> {
                synthetic.denyRefresh = true
                manager.refresh()
                connection.reconcile(manager.status.value)
            }
        }
        line("seeded: $state")
    }

    private suspend fun run() {
        val profileId = requireNotNull(manager.status.value.managedProfileId) { "no clinic profile" }
        val now = java.time.ZonedDateTime.now()
        val today = now.toLocalDate().toEpochDay()
        check(entries.update(profileId) {
            it.copy(hour = now.hour, minute = now.minute, anchorEpochDay = today - 30, catchUpFromEpochDay = today - 2)
        }) { "no schedule" }
        val work = androidx.work.WorkManager.getInstance(this)
        val name = com.healthmd.data.scheduler.ScheduledProfileScheduler.exportWorkName(profileId)
        // An earlier run may be waiting for its backoff.
        work.cancelUniqueWork(name).result.get()
        scheduler.handleAlarm(profileId, requireNotNull(entries.entry(profileId)).recoveryGeneration)
        kotlinx.coroutines.withTimeout(90_000) {
            // A failed upload asks for a retry, so the work is enqueued again instead of finished.
            work.getWorkInfosForUniqueWorkFlow(name).first { infos ->
                infos.any { it.state != androidx.work.WorkInfo.State.CANCELLED } && infos.all { it.state.isFinished || it.runAttemptCount > 0 &&
                    it.state == androidx.work.WorkInfo.State.ENQUEUED }
            }
        }
        val bodies = java.io.File(noBackupFilesDir, "scheduled-api-export-v1").walkTopDown()
            .filter { it.isFile && it.name.startsWith("body-") }.map { it.readText() }.toList()
        line("stored upload: ${listOf("sleep", "heart", "activity").filter { category ->
            bodies.any { "\"$category\":" in it } }.joinToString().ifEmpty { "none" }}")
    }

    private fun network(mode: String) {
        when (mode) {
            "offline" -> { synthetic.offline = true; synthetic.denyRefresh = false }
            "online" -> { synthetic.offline = false; synthetic.denyRefresh = false; synthetic.clinicServerOffline = false }
            "clinic-offline" -> synthetic.clinicServerOffline = true
            "deny" -> { synthetic.offline = false; synthetic.denyRefresh = true }
            else -> { line("error: unknown mode $mode"); return }
        }
        line("network: $mode")
    }

    private fun status() {
        val s = manager.status.value
        line("status: active=${s.active} sharing=${s.sharingAuthorized} pending=${s.enrollmentPending} " +
            "policy=${s.policy?.policyVersion ?: "none"} profile=${s.managedProfileId != null} ended=${s.ended != null} " +
            "types=${s.choice?.types?.size ?: "none"} asked=${s.pendingRequest?.newTypes?.size ?: 0} reported=${synthetic.lastSelection ?: "none"}")
    }

    private fun line(text: String) {
        column.addView(TextView(this).apply { this.text = text; textSize = 18f })
    }
}
