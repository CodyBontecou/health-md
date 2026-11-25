package com.healthmd.receiverqa

import android.os.Build
import android.os.Bundle
import android.os.Process
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.await
import com.healthmd.BuildConfig
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.testing.TestMode
import dagger.hilt.android.AndroidEntryPoint
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonPrimitive

/** Arms the native scheduler and verifies its effects after an externally observed cold wake. */
@AndroidEntryPoint
class TodayRefreshColdQaActivity : ComponentActivity() {
    @Inject lateinit var profiles: ExportProfileRepository
    @Inject lateinit var entries: ScheduledProfileEntryStore
    @Inject lateinit var scheduler: ScheduledProfileScheduler
    @Inject lateinit var settings: SettingsRepository
    @Inject lateinit var providers: HealthProviderRegistry
    @Inject lateinit var history: ExportHistoryRepository
    @Inject lateinit var work: WorkManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        check(packageName == "com.healthmd.android.e2e" && BuildConfig.FLAVOR == "fdroid")
        check(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW)
        check(Build.HARDWARE in setOf("ranchu", "goldfish") || Build.FINGERPRINT.contains("generic"))
        val state = ReceiverQaState(this)
        lifecycleScope.launch {
            try {
                withTimeout(20_000) {
                    when (intent.getStringExtra("cold_today_refresh")) {
                        "arm" -> arm(state, exactAlarm = true)
                        "arm_fallback" -> arm(state, exactAlarm = false)
                        "inspect" -> inspect(state)
                        else -> error("Cold Today Refresh fixture phase required")
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Log.e(TAG, "fixture failed", error)
            } finally {
                finishAndRemoveTask()
            }
        }
    }

    private suspend fun arm(state: ReceiverQaState, exactAlarm: Boolean) {
        check(profiles.getProfiles().isEmpty() && entries.getEntries().isEmpty())
        check(state.read().isEmpty() && state.events().isEmpty())
        check(scheduler.canScheduleExactAlarms() == exactAlarm)
        check(providers.providerFor(PROVIDER) is SyntheticReceiverProvider)
        settings.setSelectedHealthProviderId(PROVIDER)
        check(settings.getSelectedHealthProviderId() == PROVIDER)
        state.update(mapOf("deny_today_refresh_background" to "true"))
        check(TestMode.configure(Bundle().apply { putBoolean(TestMode.EXTRA_ENABLED, true) }) != null)
        val now = Instant.now()
        val zone = ZoneOffset.ofHours(12 - now.atOffset(ZoneOffset.UTC).hour)
        val fire = now.plusSeconds(45).truncatedTo(ChronoUnit.MINUTES).plusSeconds(60)
        val profile = profiles.add(
            name = PROFILE_NAME,
            settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(ExportSettings(), pin = null, zone = zone),
            ),
            target = ExportTarget.DEVICE_FOLDER,
        )
        val entry = fixtureEntry(profile.id, fire, zone)
        check(ScheduledProfileOccurrenceMath.nextOccurrence(entry, now.toEpochMilli()) == fire)
        check(entries.upsert(entry))
        scheduler.reconcileEntry(profile.id)
        val fallback = ScheduledProfileScheduler.fallbackName(profile.id)
        val armed = work.getWorkInfosForUniqueWorkFlow(fallback).first().single { !it.state.isFinished }
        check(armed.state == WorkInfo.State.ENQUEUED)
        if (exactAlarm) {
            work.cancelWorkById(armed.id).await()
            check(work.getWorkInfoByIdFlow(armed.id).first()?.state == WorkInfo.State.CANCELLED)
            check(work.getWorkInfosForUniqueWorkFlow(fallback).first().all { it.state.isFinished })
        }
        check(work.getWorkInfosForUniqueWorkFlow(ScheduledProfileScheduler.exportWorkName(profile.id)).first().isEmpty())
        check(history.getAllEntries().first().none { it.profileName == PROFILE_NAME })
        check(Instant.now() < fire)
        state.update(mapOf("profile" to profile.id, "fire" to fire.toString(), "zone" to zone.id,
            "warm_pid" to Process.myPid().toString(), "initial_fallback" to armed.id.toString(),
            "exact_alarm" to exactAlarm.toString()))
        Log.i(TAG, "armed")
    }

    private suspend fun inspect(state: ReceiverQaState) {
        val fixture = state.read()
        val profile = fixture.getValue("profile")
        val fire = Instant.parse(fixture.getValue("fire"))
        val zone = ZoneId.of(fixture.getValue("zone"))
        val day = fire.atZone(zone).toLocalDate()
        val process = Process.myPid().toString()
        check(!TestMode.isActive && process != fixture.getValue("warm_pid"))
        check(scheduler.canScheduleExactAlarms() == fixture.getValue("exact_alarm").toBooleanStrict())
        val events = state.events()
        val denial = events.single { it.getValue("kind").jsonPrimitive.content == "today_refresh_background_denied" }
        check(denial.getValue("value").jsonPrimitive.content == "$process:false")
        check(events.none { it.getValue("kind").jsonPrimitive.content in setOf("source_enter", "capture") })
        val exports = ScheduledProfileScheduler.exportWorkName(profile)
        val terminal = work.getWorkInfosForUniqueWorkFlow(exports).first { jobs -> jobs.any { it.state.isFinished } }.single()
        check(terminal.state == WorkInfo.State.FAILED)
        val row = history.getAllEntries().first().single { it.profileName == PROFILE_NAME }
        check(row.source == ExportSource.SCHEDULED && row.failureReason == ExportFailureReason.BACKGROUND_PERMISSION_DENIED)
        check(row.dateRangeStart == day && row.dateRangeEnd == day && row.timestamp >= fire.toEpochMilli())
        check(row.totalCount == 1 && row.successCount == 0 && row.fileCount == 0)
        check(entries.entry(profile) == fixtureEntry(profile, fire, zone))
        val next = work.getWorkInfosForUniqueWorkFlow(ScheduledProfileScheduler.fallbackName(profile)).first()
            .single { !it.state.isFinished }
        check(next.state == WorkInfo.State.ENQUEUED && next.id.toString() != fixture.getValue("initial_fallback"))
        scheduler.removeEntry(profile)
        history.deleteEntry(row.id)
        profiles.delete(profile)
        Log.i(TAG, "verified")
    }

    private fun fixtureEntry(profile: String, fire: Instant, zone: ZoneId): ScheduledProfileEntry {
        val local = fire.atZone(zone)
        return ScheduledProfileEntry(
            profileId = profile, isEnabled = true, anchorEpochDay = local.toLocalDate().plusDays(1).toEpochDay(),
            hour = local.hour, minute = local.minute, zoneId = zone.id, todayRefreshEnabled = true,
        ).withTodayRefreshMinutes(720)
    }

    private companion object {
        const val TAG = "ColdTodayRefreshQa"
        const val PROVIDER = "receiver_qa"
        const val PROFILE_NAME = "Synthetic cold Today Refresh"
    }
}
