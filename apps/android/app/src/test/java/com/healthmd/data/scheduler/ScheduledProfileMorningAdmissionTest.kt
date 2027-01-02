package com.healthmd.data.scheduler

import android.content.Context
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.RestorableHealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.recordingFolder
import io.mockk.coEvery
import io.mockk.mockk
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ScheduledProfileMorningAdmissionTest {
    @get:Rule val temporary = TemporaryFolder()
    private val zone = ZoneId.of("UTC")
    private val endpoint = "https://profile.example.invalid/health"
    private var preference = SleepDayAttribution.MORNING_ENDS
    private var grant = "00000000-0000-4000-8000-000000000201"
    private var acceptances = 0
    private val settingsRepository = mockk<SettingsRepository>()
    private val source = object : HealthRepository by mockk(relaxed = true), RestorableHealthRepository {
        override suspend fun captureProviderAuthority(): HealthProviderCaptureAuthority {
            acceptances++
            return HealthProviderCaptureAuthority(selectedProviderId = "whoop", providerIds = listOf("whoop"),
                connectionIds = mapOf("whoop" to grant)).validatedCopy()
        }
        override suspend fun restoreProviderAuthority(authority: HealthProviderCaptureAuthority): HealthRepository =
            error("No health read is needed for profile acceptance")
    }
    private lateinit var scope: CoroutineScope
    private lateinit var store: ScheduledProfileEntryStore
    private lateinit var dataStore: androidx.datastore.core.DataStore<androidx.datastore.preferences.core.Preferences>
    private lateinit var preferenceFile: java.io.File
    private val factory get() = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settingsRepository)
    private val live = ExportSettings(exportFormat = ExportFormat.CSV, exportFormats = setOf(ExportFormat.CSV), subfolder = "live")

    @Before fun setup() {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        org.junit.Assume.assumeTrue(!library.isNullOrBlank())
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library!!)
        coEvery { settingsRepository.getSleepDayAttribution() } answers { preference }
        scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        preferenceFile = temporary.newFolder().resolve("entries.preferences_pb")
        dataStore = PreferenceDataStoreFactory.create(scope = scope, produceFile = { preferenceFile })
        store = ScheduledProfileEntryStore(dataStore, mockk<Context>(relaxed = true))
    }
    @After fun teardown() { if (::scope.isInitialized) scope.cancel() }

    private fun definition(): ExportProfile {
        val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            subfolder = "frozen", filenameFormat = "sleep-{date}", exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint)
        return ExportProfile(id = "profile-morning", name = "Frozen profile", target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = endpoint, settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, null, zone)), createdAtEpochMillis = 1L, updatedAtEpochMillis = 1L)
    }

    @Test fun freshOccurrencesPreserveProfileOutputAndAcceptIndependentSources() = runTest {
        val definition = definition()
        val original = definition.settingsSnapshotJson
        val first = requireNotNull(factory.captureForNewOccurrence(definition, live, zone, source))
        val firstSettings = requireNotNull(factory.restoreForRun(first, live, 2))
        assertThat(firstSettings.exportFormats).containsExactly(ExportFormat.JSON)
        assertThat(firstSettings.subfolder).isEqualTo("frozen")
        assertThat(firstSettings.filenameFormat).isEqualTo("sleep-{date}")
        assertThat(firstSettings.executionProviderCaptureAuthority?.connectionIds).containsEntry("whoop", grant)
        grant = "00000000-0000-4000-8000-000000000202"
        val second = requireNotNull(factory.captureForNewOccurrence(definition, live, zone, source))
        assertThat(requireNotNull(factory.restoreForRun(second, live, 2)).executionProviderCaptureAuthority?.connectionIds)
            .containsEntry("whoop", grant)
        assertThat(factory.restoreForRun(first, live, 2)?.executionProviderCaptureAuthority)
            .isEqualTo(firstSettings.executionProviderCaptureAuthority)
        assertThat(definition.settingsSnapshotJson).isEqualTo(original)
        assertThat(acceptances).isEqualTo(2)
        preference = SleepDayAttribution.NIGHT_BEGINS
        assertThat(factory.captureForNewOccurrence(definition, live, zone, source)).isEqualTo(definition)
        assertThat(acceptances).isEqualTo(2)
        val night = requireNotNull(factory.captureForNewOccurrence(first, live, zone, source))
        val restoredNight = requireNotNull(factory.restoreForRun(night, live, 2))
        assertThat(restoredNight.executionSleepCaptureContext?.sleepDayAttribution).isEqualTo(SleepDayAttribution.NIGHT_BEGINS)
        assertThat(restoredNight.executionProviderCaptureAuthority).isNull()
        assertThat(restoredNight.executionEnginePin?.profile).isNotEqualTo(com.healthmd.domain.exportengine.AndroidExportProfile.android_sleep_v6)
        assertThat(firstSettings.executionSleepCaptureContext?.sleepDayAttribution).isEqualTo(SleepDayAttribution.MORNING_ENDS)
        assertThat(acceptances).isEqualTo(2)
    }

    @Test fun dailyNotesOnlyWithNoFormatsRunsAndWritesOnlyTheDailyNote() = runTest {
        val notesOnly = live.copy(exportFormats = emptySet(), dataTypes = DataTypeSelection(),
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true))
        fun profile(json: String) = definition().copy(target = ExportTarget.DEVICE_FOLDER, apiEndpointUrl = null,
            settingsSnapshotJson = json)
        val saved = profile(factory.captureFromCurrent(notesOnly, ExportTarget.DEVICE_FOLDER))
        val occurrence = requireNotNull(factory.captureForNewOccurrence(saved, live, zone, source))
        val run = requireNotNull(factory.restoreForRun(occurrence, live, 1))
        assertThat(run.outputPlan.dailyNotesOnly).isTrue()
        assertThat(run.executionEnginePin?.profile).isEqualTo(com.healthmd.domain.exportengine.AndroidExportProfile.android_sleep_v6)

        val day = LocalDate.of(2026, 7, 1)
        val health = object : HealthRepository by mockk(relaxed = true), RestorableHealthRepository {
            override suspend fun captureProviderAuthority() = source.captureProviderAuthority()
            override suspend fun restoreProviderAuthority(authority: HealthProviderCaptureAuthority): HealthRepository = this
            override suspend fun hasPermissions() = true
            override fun isBeforeFirstUnlock() = false
            override suspend fun fetchHealthDataRange(dates: List<LocalDate>, dataTypes: DataTypeSelection,
                includeGranularData: Boolean, zoneId: ZoneId, pinnedCalendarDays: Boolean,
                sleepDayAttributionOverride: SleepDayAttributionOverride, detail: ExportDetailSelection) =
                dates.map { HealthData(it, activity = ActivityData(steps = 42)) }
        }
        val written = mutableListOf<String>()
        coEvery { settingsRepository.getExportFolderUri() } returns "content://synthetic-tree"
        val exports = ExportRepositoryImpl(recordingFolder(written), MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), settingsRepository)
        val result = ExportOrchestrator(health, exports).exportDates(listOf(day), run)
        assertThat(result.failedDateDetails).isEmpty()
        assertThat(result.successCount).isEqualTo(1)
        assertThat(written).containsExactly("Daily/2026-07-01.md")

        // With the mode off, no formats is still rejected.
        val off = notesOnly.copy(dailyNoteInjection = notesOnly.dailyNoteInjection.copy(dailyNotesOnly = false))
        assertThat(runCatching { factory.captureFromCurrent(off, ExportTarget.DEVICE_FOLDER) }.isFailure).isTrue()

        // Saved formats survive the snapshot untouched and apply again once the mode is off.
        val withFormats = factory.captureFromCurrent(notesOnly.copy(exportFormats = setOf(ExportFormat.JSON, ExportFormat.CSV)),
            ExportTarget.DEVICE_FOLDER)
        val restored = requireNotNull(factory.applyForActivation(profile(withFormats), live))
        assertThat(restored.outputPlan.aggregateFormats).isEmpty()
        assertThat(restored.copy(dailyNoteInjection = restored.dailyNoteInjection.copy(dailyNotesOnly = false))
            .outputPlan.aggregateFormats).containsExactly(ExportFormat.JSON, ExportFormat.CSV)
    }

    @Test fun acceptedRefreshReopensWithExactScopeAndCannotBeReplacedAfterDiscard() = runTest {
        val now = Instant.parse("2026-07-02T00:01:00Z").toEpochMilli()
        val today = LocalDate.of(2026, 7, 2)
        val entry = ScheduledProfileEntry(profileId = "profile-morning", isEnabled = true,
            anchorEpochDay = today.toEpochDay(), hour = 0, zoneId = zone.id, todayRefreshEnabled = true,
            lastSuccessEpochMillis = today.atStartOfDay(zone).toInstant().toEpochMilli())
        assertThat(store.upsert(entry)).isTrue()
        val due = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, now))
        val profile = requireNotNull(factory.captureForNewOccurrence(definition(), live, zone, source))
        val pending = ScheduledProfilePendingExport(id = "accepted", ownerEpochDays = due.exportDates.map(LocalDate::toEpochDay),
            fireAtMillis = due.fireAtMillis, settingsSnapshotJson = profile.settingsSnapshotJson,
            target = profile.target, profileName = profile.name, apiEndpointUrl = endpoint,
            refreshSlotMillis = due.refreshSlotMillis)
        assertThat(store.admitOccurrence(entry, pending)).isTrue()
        val other = pending.copy(id = "replacement", settingsSnapshotJson = pending.settingsSnapshotJson.replace(grant,
            "00000000-0000-4000-8000-000000000202"))
        assertThat(store.admitOccurrence(entry, other)).isFalse()
        val reopened = ScheduledProfileEntryStore(dataStore, mockk<Context>(relaxed = true))
        val recovered = requireNotNull(reopened.entry(entry.profileId))
        preference = SleepDayAttribution.NIGHT_BEGINS
        grant = "00000000-0000-4000-8000-000000000203"
        val retry = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(recovered.copy(zoneId = "America/Los_Angeles"), now + 3_600_000))
        assertThat(retry.pendingExport).isEqualTo(pending)
        assertThat(retry.exportDates).containsExactly(today)
        assertThat(retry.refreshSlotMillis).isEqualTo(due.refreshSlotMillis)
        assertThat(factory.restoreForRun(profile, live, 1)?.executionProviderCaptureAuthority?.connectionIds)
            .containsEntry("whoop", "00000000-0000-4000-8000-000000000201")
        assertThat(acceptances).isEqualTo(1)
        assertThat(store.discardPendingRecovery(entry.profileId)).isTrue()
        assertThat(store.admitOccurrence(entry, other)).isFalse()
        assertThat(store.entry(entry.profileId)?.pendingExports).isEmpty()
    }

    @Test fun competingAdmissionsPublishOnlyOneImmutableSnapshot() = runTest {
        val entry = ScheduledProfileEntry(profileId = "profile-morning", isEnabled = true,
            anchorEpochDay = LocalDate.of(2026, 7, 2).toEpochDay(), zoneId = zone.id)
        store.upsert(entry)
        val profile = requireNotNull(factory.captureForNewOccurrence(definition(), live, zone, source))
        val first = ScheduledProfilePendingExport(id = "first", ownerEpochDays = listOf(LocalDate.of(2026, 7, 1).toEpochDay()),
            fireAtMillis = 1L, settingsSnapshotJson = profile.settingsSnapshotJson, target = profile.target, profileName = profile.name)
        val second = first.copy(id = "second", settingsSnapshotJson = first.settingsSnapshotJson.replace(grant,
            "00000000-0000-4000-8000-000000000202"))
        val outcomes = listOf(first, second).map { candidate -> async(Dispatchers.IO) { store.admitOccurrence(entry, candidate) } }.awaitAll()
        assertThat(outcomes.count { it }).isEqualTo(1)
        assertThat(store.entry(entry.profileId)?.pendingExports?.single()).isEqualTo(if (outcomes.first()) first else second)
    }

    @Test fun admissionKeepsAWaitingResidualAndRejectsItsDays() = runTest {
        val day = LocalDate.of(2026, 7, 1)
        val profile = requireNotNull(factory.captureForNewOccurrence(definition(), live, zone, source))
        val fresh = ScheduledProfilePendingExport(id = "fresh", ownerEpochDays = listOf(day.toEpochDay()),
            fireAtMillis = 2L, settingsSnapshotJson = profile.settingsSnapshotJson, target = profile.target, profileName = profile.name)
        val waiting = fresh.copy(id = "waiting", ownerEpochDays = listOf(day.minusDays(1).toEpochDay()), fireAtMillis = 1L)
        val entry = ScheduledProfileEntry(profileId = "profile-morning", isEnabled = true,
            anchorEpochDay = day.toEpochDay(), zoneId = zone.id, pendingExports = listOf(waiting))
        assertThat(store.upsert(entry)).isTrue()
        assertThat(store.admitOccurrence(entry, fresh.copy(ownerEpochDays = waiting.ownerEpochDays))).isFalse()
        assertThat(store.admitOccurrence(entry, fresh)).isTrue()
        assertThat(store.entry(entry.profileId)?.pendingExports).containsExactly(waiting, fresh).inOrder()
    }

    @Test fun profileDefinitionsDoNotPersistExecutionGrantIdentity() = runTest {
        val supplied = HealthProviderCaptureAuthority(selectedProviderId = "whoop", providerIds = listOf("whoop"), connectionIds = mapOf("whoop" to grant))
        val json = factory.captureFromCurrent(live.copy(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            executionProviderCaptureAuthority = supplied, executionProviderCaptureAuthorityIsFrozen = true), ExportTarget.API_ENDPOINT, endpoint)
        assertThat(AndroidExportSettingsSnapshotCodec.decode(json).providerCaptureAuthority).isNull()
        assertThat(json).doesNotContain(grant)
    }

    @Test fun nightReceiverReopensWithOriginalAccountAfterTheSelectedAccountChanges() = runTest {
        preference = SleepDayAttribution.NIGHT_BEGINS
        val profile = requireNotNull(factory.captureForNewOccurrence(definition(), live, zone, source, forceFresh = true))
        val config = com.healthmd.data.receivercoverage.ReceiverCoverageConfiguration("https://profile.example.invalid/coverage", "synthetic-night", 0).json()
        val pending = ScheduledProfilePendingExport(id = "night-receiver", ownerEpochDays = listOf(LocalDate.of(2026, 7, 1).toEpochDay()),
            fireAtMillis = 1L, settingsSnapshotJson = com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.wrap(
                profile.settingsSnapshotJson, config, "night-receiver", "a".repeat(64), "b".repeat(64)),
            target = profile.target, profileName = profile.name, apiEndpointUrl = endpoint, receiverCoverageJson = config,
            receiverPlanId = "night-receiver",
            receiverDestinationBinding = "a".repeat(64), receiverDestinationFingerprint = "b".repeat(64))
        val entry = ScheduledProfileEntry(profileId = profile.id, isEnabled = true,
            anchorEpochDay = LocalDate.of(2026, 7, 2).toEpochDay(), zoneId = zone.id)
        assertThat(store.upsert(entry)).isTrue()
        assertThat(store.admitOccurrence(entry, pending)).isTrue()
        scope.coroutineContext[Job]!!.cancelAndJoin()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        dataStore = PreferenceDataStoreFactory.create(scope = scope, produceFile = { preferenceFile })
        val reopened = ScheduledProfileEntryStore(dataStore, mockk<Context>(relaxed = true))
        val saved = requireNotNull(reopened.entry(entry.profileId)).pendingExports.single()
        assertThat(saved).isEqualTo(pending)
        grant = "00000000-0000-4000-8000-000000000202"
        val restored = requireNotNull(factory.restoreForRun(profile.copy(settingsSnapshotJson = saved.settingsSnapshotJson), live, 2))
        assertThat(restored.executionProviderCaptureAuthority?.connectionIds)
            .containsEntry("whoop", "00000000-0000-4000-8000-000000000201")
        assertThat(restored.executionProviderCaptureAuthorityIsFrozen).isTrue()
        assertThat(acceptances).isEqualTo(1)
        val next = requireNotNull(factory.captureForNewOccurrence(definition(), live, zone, source, forceFresh = true))
        assertThat(next.settingsSnapshotJson).isNotEqualTo(profile.settingsSnapshotJson)
        assertThat(AndroidExportSettingsSnapshotCodec.decode(next.settingsSnapshotJson).providerCaptureAuthority?.connectionIds)
            .containsEntry("whoop", grant)
    }
}
