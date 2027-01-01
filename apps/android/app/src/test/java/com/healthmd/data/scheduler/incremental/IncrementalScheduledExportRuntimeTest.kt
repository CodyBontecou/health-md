package com.healthmd.data.scheduler.incremental

import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Mass
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.incremental.HealthConnectIncrementalChangeSource.Companion.toChange
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.presentation.schedule.incrementalDayList
import com.healthmd.rawexport.ExportMode
import io.mockk.coEvery
import io.mockk.mockk
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class IncrementalScheduledExportRuntimeTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val zone = ZoneId.of("UTC")
    private val today = LocalDate.of(2026, 11, 20)
    private val window = (7L downTo 1L).map(today::minusDays)
    private val profile = ExportProfile(
        id = "profile/../1", name = "Daily", settingsSnapshotJson = "snapshot", target = ExportTarget.DEVICE_FOLDER,
        folderUri = "content://folder", createdAtEpochMillis = 1, updatedAtEpochMillis = 1,
    )
    private val entry = ScheduledProfileEntry(profileId = profile.id, anchorEpochDay = 0, lookbackDays = 7)
    private val settings = ExportSettings(exportFormats = setOf(ExportFormat.MARKDOWN))

    private class FakeSource : IncrementalHealthChangeSource {
        var next: () -> List<IncrementalTypeChanges> = { error("unavailable") }
        val tokens = mutableListOf<Map<String, String>>()
        val windowStarts = mutableListOf<Instant>()
        override suspend fun changes(selection: DataTypeSelection, tokens: Map<String, String>, windowStart: Instant) =
            next().also {
                this.tokens += tokens
                windowStarts += windowStart
            }
    }

    private val source = FakeSource()
    private val settingsRepository = mockk<SettingsRepository> {
        coEvery { getSelectedHealthProviderId() } returns "health_connect"
        coEvery { getExportFolderUri() } returns "content://live"
    }
    private val existingFiles = mutableSetOf<String>()
    private var checkFiles = false
    private val store by lazy { IncrementalScheduledExportStore(folder.root) }
    private val runtime by lazy {
        IncrementalScheduledExportRuntime(store, source, settingsRepository) { _, path -> !checkFiles || path in existingFiles }
    }

    private fun steps(vararg records: IncrementalRecordChange, fresh: Boolean = false, token: String) =
        listOf(IncrementalTypeChanges("steps", fresh, records.toList(), newToken = token))

    private fun record(id: String, day: LocalDate) =
        day.atTime(9, 0).atZone(zone).toInstant().let { IncrementalRecordChange(id, it, it) }

    private suspend fun plan(
        operation: String,
        entry: ScheduledProfileEntry = this.entry,
        profile: ExportProfile = this.profile,
        settings: ExportSettings = this.settings,
    ) = runtime.plan(
        ScheduledProfileEntry.DueOccurrence(entry, 0, window), operation, profile, profile, settings, today,
    )

    private suspend fun commitFirstRun() {
        source.next = { steps(record("a", window[0]), record("b", window[6]), fresh = true, token = "t1") }
        assertThat(plan("run-1")).isEqualTo(window)
        runtime.commit(profile.id, "run-1")
    }

    @Test
    fun `tokens are saved only after success and a failed run finds its changes again`() = runTest {
        commitFirstRun()

        source.next = { steps(record("c", window[2]), token = "t2") }
        assertThat(plan("run-2")).containsExactly(window[2], window[6]).inOrder()
        assertThat(store.record(profile.id).committed!!.tokens).containsExactly("steps", "t1")
        runtime.commit(profile.id, "another run")

        // run-2 failed: run-3 starts from the first run's token.
        assertThat(plan("run-3")).containsExactly(window[2], window[6]).inOrder()
        assertThat(source.tokens).containsExactly(
            emptyMap<String, String>(), mapOf("steps" to "t1"), mapOf("steps" to "t1"),
        ).inOrder()
        runtime.commit(profile.id, "run-3")

        // A new process reads the same state.
        val saved = IncrementalScheduledExportStore(folder.root).record(profile.id)
        assertThat(saved.committed!!.tokens).containsExactly("steps", "t2")
        assertThat(saved.lastSummary!!.changedDayCount).isEqualTo(1)
        assertThat(saved.staged).isNull()
    }

    @Test
    fun `a stopped attempt keeps the days it planned first`() = runTest {
        commitFirstRun()
        source.next = { steps(record("c", window[2]), token = "t2") }
        val first = plan("run-2")
        source.next = { error("must not ask again") }
        assertThat(plan("run-2")).isEqualTo(first)
    }

    @Test
    fun `settings, destination, time zone and look-back changes read the index again`() = runTest {
        commitFirstRun()
        source.next = { steps(fresh = true, token = "t2") }
        val changed = listOf(
            entry to profile.copy(settingsSnapshotJson = "other"),
            entry to profile.copy(folderUri = "content://other"),
            entry.copy(zoneId = "Europe/Madrid") to profile,
            entry.copy(lookbackDays = 8) to profile,
            entry.withIncludeToday(true) to profile,
        )
        changed.forEachIndexed { index, (entry, profile) ->
            assertThat(plan("run-$index-changed", entry, profile)).isEqualTo(window)
            assertThat(store.record(profile.id).staged!!.summary.fullReason)
                .isEqualTo(IncrementalExportFullReason.SETTINGS_CHANGED)
            assertThat(source.tokens.last()).isEmpty()
        }
    }

    @Test
    fun `records count for the days of the export's time zone, not the schedule's`() = runTest {
        // Scheduled in Madrid, then edited in New York: files are split on New York days.
        val newYork = ZoneId.of("America/New_York")
        val madridEntry = entry.copy(zoneId = "Europe/Madrid")
        val captured = settings.copy(
            executionSleepCaptureContext = AndroidCaptureContext(newYork, SleepDayAttribution.NIGHT_BEGINS),
        )
        fun evening(id: String, day: LocalDate) = day.atTime(20, 0).atZone(newYork).toInstant()
            .let { IncrementalRecordChange(id, it, it) }

        source.next = { steps(evening("a", window[0]), evening("b", window[6]), fresh = true, token = "t1") }
        assertThat(plan("run-1", madridEntry, settings = captured)).isEqualTo(window)
        assertThat(source.windowStarts.last()).isEqualTo(window[0].atStartOfDay(newYork).toInstant())
        runtime.commit(profile.id, "run-1")

        // 20:00 in New York is already the next day in Madrid.
        source.next = { steps(evening("c", window[2]), token = "t2") }
        assertThat(plan("run-2", madridEntry, settings = captured)).containsExactly(window[2], window[6]).inOrder()
        runtime.commit(profile.id, "run-2")

        // The missing-file check looks for the same days.
        checkFiles = true
        existingFiles += listOf(window[0], window[6]).map { settings.aggregateRelativePath(it, ExportFormat.MARKDOWN) }
        source.next = { steps(token = "t3") }
        assertThat(plan("run-3", madridEntry, settings = captured)).containsExactly(window[2], window[6]).inOrder()

        // Editing the automation in another time zone moves the days, so the index is read again.
        val moved = settings.copy(executionSleepCaptureContext = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS))
        assertThat(plan("run-4", madridEntry, settings = moved)).isEqualTo(window)
    }

    @Test
    fun `failed changes export every day and keep the saved tokens`() = runTest {
        commitFirstRun()
        source.next = { error("unavailable") }
        assertThat(plan("run-2")).isEqualTo(window)
        runtime.commit(profile.id, "run-2")
        val saved = store.record(profile.id)
        assertThat(saved.committed!!.tokens).containsExactly("steps", "t1")
        assertThat(saved.lastSummary!!.fullReason).isEqualTo(IncrementalExportFullReason.CHANGES_FAILED)
    }

    @Test
    fun `another health source exports every day and drops the saved state`() = runTest {
        commitFirstRun()
        coEvery { settingsRepository.getSelectedHealthProviderId() } returns "all_connected"
        coEvery { settingsRepository.getConnectedHealthProviderIds() } returns setOf("health_connect", "oura")
        assertThat(plan("run-2")).isEqualTo(window)
        runtime.commit(profile.id, "run-2")
        assertThat(store.record(profile.id).committed).isNull()
    }

    @Test
    fun `missing files are exported only for days that have records`() = runTest {
        commitFirstRun()
        checkFiles = true
        source.next = { steps(token = "t2") }
        existingFiles += settings.aggregateRelativePath(window[6], ExportFormat.MARKDOWN)
        assertThat(plan("run-2")).containsExactly(window[0], window[6]).inOrder()
        // A zip holds no loose files to check.
        store.reset(profile.id)
        commitFirstRun()
        source.next = { steps(token = "t2") }
        assertThat(plan("run-3", settings = settings.copy(archiveExportFiles = true))).containsExactly(window[6])
    }

    @Test
    fun `the setting off, raw snapshots and clinic catch-up keep the whole window`() = runTest {
        commitFirstRun()
        source.next = { error("must not be asked") }
        assertThat(plan("off", entry.copy(onlyUpdateChangedDays = false))).isEqualTo(window)
        assertThat(plan("raw", settings = settings.copy(exportMode = ExportMode.RAW_SNAPSHOT))).isEqualTo(window)
        assertThat(plan("clinic", entry.copy(catchUpFromEpochDay = 0))).isEqualTo(window)
        assertThat(store.record(profile.id).staged).isNull()
    }

    @Test
    fun `a folder run with a range summary keeps the whole window the summary covers`() = runTest {
        commitFirstRun()
        source.next = { steps(record("c", window[2]), token = "t2") }
        val summary = settings.copy(generateRangeSummary = true)
        assertThat(plan("summary", settings = summary)).isEqualTo(window)
        assertThat(plan("summary-only", settings = summary.copy(summaryOnlyExport = true))).isEqualTo(window)
        assertThat(store.record(profile.id).staged).isNull()
        // Other destinations write no summary, so their runs are still narrowed.
        val api = profile.copy(id = "api", target = ExportTarget.API_ENDPOINT, folderUri = null)
        source.next = { steps(record("a", window[0]), fresh = true, token = "t1") }
        plan("api-1", profile = api, settings = summary)
        runtime.commit(api.id, "api-1")
        source.next = { steps(record("c", window[2]), token = "t2") }
        assertThat(plan("api-2", profile = api, settings = summary)).containsExactly(window[2], window[6]).inOrder()
    }

    @Test
    fun `re-export everything clears saved and staged state but keeps the last status`() = runTest {
        commitFirstRun()
        source.next = { steps(token = "t2") }
        plan("run-2")
        store.reset(profile.id)
        runtime.commit(profile.id, "run-2")

        val record = store.record(profile.id)
        assertThat(record.committed).isNull()
        assertThat(record.lastSummary).isNotNull()
        assertThat(plan("run-3")).isEqualTo(window)
    }

    @Test
    fun `unreadable or newer state reads as none and a removed profile leaves no file`() = runTest {
        commitFirstRun()
        val file = folder.root.listFiles()!!.single()
        val json = file.readText()
        file.writeText(json.replace("\"fingerprint\":", "\"version\":99,\"fingerprint\":"))
        assertThat(store.record(profile.id).committed).isNull()
        file.writeText("{")
        assertThat(store.record(profile.id)).isEqualTo(IncrementalExportProfileRecord())
        store.remove(profile.id)
        assertThat(folder.root.listFiles()!!.toList()).isEmpty()
    }

    @Test
    fun `sleep counts for both days either sleep-day setting can file it under`() {
        fun sleep(start: String, end: String) = SleepSessionRecord(
            startTime = Instant.parse(start), startZoneOffset = null, endTime = Instant.parse(end), endZoneOffset = null,
            metadata = Metadata.manualEntryWithId("s", null),
        ).toChange().let { IncrementalExportDayMapper.days(it.start, it.end, zone) }
        val nov10 = LocalDate.of(2026, 11, 10)
        // Night begins files a night that started after midnight under the day before.
        assertThat(sleep("2026-11-11T00:30:00Z", "2026-11-11T07:00:00Z")).containsExactly(nov10, nov10.plusDays(1))
        // Morning ends files it under the day it ends on, midnight included.
        assertThat(sleep("2026-11-10T20:00:00Z", "2026-11-11T00:00:00Z")).containsExactly(nov10, nov10.plusDays(1))

        val weight = WeightRecord(Instant.parse("2026-11-10T00:00:00Z"), null, Mass.kilograms(70.0), Metadata.manualEntryWithId("w", null))
        assertThat(weight.toChange().let { IncrementalExportDayMapper.days(it.start, it.end, zone) }).containsExactly(nov10)
    }

    @Test
    fun `watched record types follow the exported metrics`() {
        val none = DataTypeSelection().deselectAll()
        fun types(selection: DataTypeSelection) =
            HealthConnectIncrementalChangeSource.recordTypes(selection).map { it.recordClass }
        assertThat(types(none)).isEmpty()
        assertThat(types(none.copy(sleep = true))).containsExactly(SleepSessionRecord::class)
        assertThat(types(none.copy(workouts = true))).containsAtLeast(ExerciseSessionRecord::class, HeartRateRecord::class)
        assertThat(types(none.copy(activity = true))).contains(StepsRecord::class)
        // Medical resources report no changes; every other exported type does.
        assertThat(types(DataTypeSelection())).hasSize(com.healthmd.rawexport.HealthConnectRecordCatalog.records.size)
    }

    @Test
    fun `updated days repeat the month only when it changes`() {
        val days = listOf(LocalDate.of(2026, 10, 31), LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 18))
        assertThat(incrementalDayList(days, "MMM d", "d", Locale.US)).isEqualTo("Oct 31, Nov 1, 18")
    }
}
