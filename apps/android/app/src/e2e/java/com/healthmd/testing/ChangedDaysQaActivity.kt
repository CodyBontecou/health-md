package com.healthmd.testing

import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkManager
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfilePendingExport
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.model.ExportProfile
import dagger.hilt.android.AndroidEntryPoint
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import javax.inject.Inject
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/**
 * E2E-only driver for "Only update days that changed" with real Health Connect records and the
 * real scheduled worker (`healthmd-qa://changed-days?op=...`). Test mode answers for Health
 * Connect, so every op first ends it in this process; clear the app's data to get it back.
 *
 * - `permissions` asks for reading and writing steps and for background reads.
 * - `seed` empties the QA Notes folder, replaces this app's own step records with two on each of
 *   the [LOOKBACK_DAYS] days before today, and gives the active automation a fresh daily schedule
 *   over those days.
 * - `run` makes the schedule due and delivers its alarm, waits for the export, and prints which
 *   day files it wrote and which it left alone, as days before today.
 * - `behind` is for a one-day look-back whose run yesterday failed for good: it leaves the day before
 *   yesterday as frozen pending work, then does the same as `run`.
 * - `change` adds a record five days ago and deletes one of the two from three days ago.
 * - `cleanup` deletes this app's step records from Health Connect.
 */
@AndroidEntryPoint
class ChangedDaysQaActivity : ComponentActivity() {
    @Inject lateinit var profiles: ExportProfileRepository
    @Inject lateinit var entries: ScheduledProfileEntryStore
    @Inject lateinit var profileScheduler: ScheduledProfileScheduler

    private val client by lazy { HealthConnectClient.getOrCreate(this) }
    private val zone = ZoneId.systemDefault()
    private val today = LocalDate.now(zone)
    private lateinit var column: LinearLayout

    private val permissionRequest =
        registerForActivityResult(PermissionController.createRequestPermissionResultContract()) { showPermissions() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        TestMode.activateForTesting(null)
        column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 96, 48, 48)
        }
        setContentView(column)
        column.addView(Button(this).apply {
            text = "Done"
            setOnClickListener { finish() }
        })
        line("Changed days QA")
        // A recreated activity must not repeat its op.
        if (savedInstanceState != null) return
        val op = intent?.data?.getQueryParameter("op")
        lifecycleScope.launch {
            try {
                when (op) {
                    "permissions" -> permissionRequest.launch(PERMISSIONS)
                    "seed" -> seed()
                    "run" -> run()
                    "behind" -> {
                        leaveResidual()
                        run()
                    }
                    "change" -> change()
                    "cleanup" -> {
                        deleteOwnSteps()
                        line("cleanup: done")
                    }
                    else -> line("error: unknown op $op")
                }
            } catch (e: Exception) {
                line("error: ${e.javaClass.simpleName}")
            }
        }
    }

    private fun showPermissions() {
        lifecycleScope.launch {
            val granted = client.permissionController.getGrantedPermissions()
            line("permissions granted: ${granted.containsAll(PERMISSIONS)}")
        }
    }

    private suspend fun activeProfile(): ExportProfile =
        requireNotNull(profiles.getActiveProfile() ?: profiles.getProfiles().firstOrNull()) { "no automation" }

    private suspend fun seed() {
        notesDir().deleteRecursively()
        deleteOwnSteps()
        client.insertRecords(
            (1..LOOKBACK_DAYS).flatMap { ago -> listOf(steps(ago, hour = 8, count = 1_000), steps(ago, hour = 18, count = 500)) },
        )
        val profile = activeProfile()
        entries.delete(profile.id)
        entries.upsert(
            ScheduledProfileEntry(
                profileId = profile.id,
                isEnabled = true,
                anchorEpochDay = today.minusDays(30).toEpochDay(),
                lookbackDays = LOOKBACK_DAYS,
                zoneId = zone.id,
            ),
        )
        line("seeded: $LOOKBACK_DAYS days")
    }

    private suspend fun change() {
        client.insertRecords(listOf(steps(ago = 5, hour = 12, count = 250)))
        client.deleteRecords(StepsRecord::class, emptyList(), listOf(clientId(ago = 3, hour = 18)))
        line("changed: added 5 days ago, deleted 3 days ago")
    }

    private suspend fun leaveResidual() {
        val profile = activeProfile()
        val failedAt = dueMinute().minus(1, ChronoUnit.DAYS).toEpochMilli()
        entries.delete(profile.id)
        entries.upsert(
            ScheduledProfileEntry(
                profileId = profile.id,
                isEnabled = true,
                anchorEpochDay = today.minusDays(30).toEpochDay(),
                lookbackDays = 1,
                zoneId = zone.id,
                lastSuccessEpochMillis = failedAt,
                pendingExports = listOf(
                    ScheduledProfilePendingExport(
                        id = "qa-residual",
                        ownerEpochDays = listOf(today.minusDays(2).toEpochDay()),
                        fireAtMillis = failedAt,
                        settingsSnapshotJson = profile.settingsSnapshotJson,
                        target = profile.target,
                        profileName = profile.name,
                        folderUri = profile.folderUri,
                        folderDisplayName = profile.folderDisplayName,
                    ),
                ),
            ),
        )
    }

    private suspend fun run() {
        val profileId = activeProfile().id
        // Due this minute. The minute the last run was due in is used up, so wait for the next.
        val last = entries.entry(profileId)?.lastSuccessEpochMillis
        while (last != null && dueMinute().toEpochMilli() <= last) delay(500)
        val due = dueMinute()
        val time = LocalTime.ofInstant(due, zone)
        entries.update(profileId) { it.copy(hour = time.hour, minute = time.minute) }

        val before = dayFiles()
        profileScheduler.handleAlarm(profileId, requireNotNull(entries.entry(profileId)).recoveryGeneration)
        val name = ScheduledProfileScheduler.exportWorkName(profileId)
        withTimeout(90_000) {
            WorkManager.getInstance(this@ChangedDaysQaActivity).getWorkInfosForUniqueWorkFlow(name)
                .first { infos -> infos.isNotEmpty() && infos.all { it.state.isFinished } }
        }
        val after = dayFiles()
        val (kept, written) = after.keys.sortedDescending().partition { after[it] == before[it] }
        line("pending left: ${entries.entry(profileId)?.pendingExports?.size}")
        line("run succeeded: ${entries.entry(profileId)?.lastSuccessEpochMillis == due.toEpochMilli()}")
        line("written days ago: ${written.joinToString()}")
        line("new content days ago: ${written.filter { after[it]?.second != before[it]?.second }.joinToString()}")
        line("untouched days ago: ${kept.joinToString()}")
    }

    private fun dueMinute(): Instant = Instant.now().truncatedTo(ChronoUnit.MINUTES)

    private fun notesDir() = File(filesDir, "qa-notes")

    /** Days before today to the day note's modification time and content. */
    private fun dayFiles(): Map<Long, Pair<Long, String>> = notesDir().walkTopDown()
        .mapNotNull { file ->
            val day = DAY_NOTE.matchEntire(file.name)?.let { LocalDate.parse(it.groupValues[1]) } ?: return@mapNotNull null
            ChronoUnit.DAYS.between(day, today) to (file.lastModified() to file.readText())
        }.toMap()

    private fun clientId(ago: Int, hour: Int) = "healthmd-qa-$ago-$hour"

    private fun steps(ago: Int, hour: Int, count: Long): StepsRecord {
        val start = today.minusDays(ago.toLong()).atTime(hour, 0).atZone(zone)
        val end = start.plusMinutes(10)
        return StepsRecord(
            start.toInstant(), start.offset, end.toInstant(), end.offset, count,
            Metadata.manualEntry(clientRecordId = clientId(ago, hour)),
        )
    }

    /** Health Connect lets an app delete only the records it wrote. */
    private suspend fun deleteOwnSteps() =
        client.deleteRecords(StepsRecord::class, TimeRangeFilter.before(Instant.now()))

    private fun line(text: String) {
        column.addView(TextView(this).apply { this.text = text; textSize = 18f })
    }

    private companion object {
        const val LOOKBACK_DAYS = 7
        val DAY_NOTE = Regex("""(\d{4}-\d{2}-\d{2})\.md""")
        val PERMISSIONS = setOf(
            HealthPermission.getReadPermission(StepsRecord::class),
            HealthPermission.getWritePermission(StepsRecord::class),
            HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND,
        )
    }
}
