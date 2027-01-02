package com.healthmd.presentation.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.domain.model.ExportSettingsSnapshotView
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.MainDispatcherRule
import com.healthmd.testing.syntheticExportEnginePin
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.Runs
import io.mockk.slot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import java.time.ZoneId

@OptIn(ExperimentalCoroutinesApi::class)
class ExportProfilesViewModelTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun `run now opens export only after the switch commits and ignores repeat taps`() = runTest {
        val h = harness()
        val gate = kotlinx.coroutines.CompletableDeferred<Boolean>()
        coEvery { h.profileCoordinator.activate("p2") } coAnswers { gate.await() }
        val vm = h.viewModel()
        val events = mutableListOf<String>()

        vm.activateForRun("p2", onReady = { events += "ready" }, onFailed = { events += "failed" })
        vm.activateForRun("p2", onReady = { events += "ready" }, onFailed = { events += "failed" })
        advanceUntilIdle()
        assertThat(events).isEmpty()

        gate.complete(true)
        advanceUntilIdle()
        assertThat(events).containsExactly("ready")
        io.mockk.coVerify(exactly = 1) { h.profileCoordinator.activate("p2") }
    }

    @Test
    fun `run now reports a switch that fails closed or throws instead of opening export`() = runTest {
        val h = harness()
        coEvery { h.profileCoordinator.activate("p2") } returns false
        coEvery { h.profileCoordinator.activate("p3") } throws IllegalStateException("store unavailable")
        val vm = h.viewModel()
        val events = mutableListOf<String>()

        vm.activateForRun("p2", onReady = { events += "ready:p2" }, onFailed = { events += "failed:p2" })
        advanceUntilIdle()
        vm.activateForRun("p3", onReady = { events += "ready:p3" }, onFailed = { events += "failed:p3" })
        advanceUntilIdle()

        assertThat(events).containsExactly("failed:p2", "failed:p3").inOrder()
    }

    @Test
    fun `raw editor output is valid without inactive compatibility formats`() {
        RawExportFormat.entries.forEach { format ->
            val draft = ExportProfileEditorDraft(
                name = "Raw",
                target = ExportTarget.DEVICE_FOLDER,
                settings = ExportSettings(
                    exportMode = ExportMode.RAW_SNAPSHOT,
                    exportFormats = emptySet(),
                    rawSnapshot = RawSnapshotSettings(format = format),
                ),
            )
            assertThat(draft.hasOutputFormat).isTrue()
        }
    }

    @Test
    fun `compatibility editor still requires at least one daily format`() {
        val draft = ExportProfileEditorDraft(
            name = "Daily",
            target = ExportTarget.DEVICE_FOLDER,
            settings = ExportSettings(exportFormats = emptySet()),
        )
        assertThat(draft.hasOutputFormat).isFalse()
        assertThat(draft.copy(settings = draft.settings.copy(exportFormats = setOf(ExportFormat.JSON))).hasOutputFormat).isTrue()
    }

    @Test
    fun `daily notes only satisfies the output requirement without formats`() {
        val draft = ExportProfileEditorDraft(
            name = "Notes",
            target = ExportTarget.DEVICE_FOLDER,
            settings = ExportSettings(
                exportFormats = emptySet(),
                dailyNoteInjection = com.healthmd.domain.model.DailyNoteInjectionSettings(
                    enabled = true, dailyNotesOnly = true,
                ),
            ),
        )
        assertThat(draft.hasOutputFormat).isTrue()
    }

    private val snapshotJson = kotlinx.serialization.json.Json.encodeToString(
        ExportSettingsSnapshotView.serializer(),
        ExportSettingsSnapshotView(
            exportFormats = setOf("JSON", "MARKDOWN"),
            filenameFormat = "{date}",
            includeGranularData = true,
            metricSelection = ExportSettingsSnapshotView.MetricSelectionView(
                enabledMetrics = setOf("heart_rate", "steps", "sleep_duration"),
            ),
        ),
    )

    private fun profile(
        id: String = "p1",
        name: String = "Daily",
        target: ExportTarget = ExportTarget.DEVICE_FOLDER,
        apiEndpointUrl: String? = null,
        snapshotJson: String = this.snapshotJson,
    ) = ExportProfile(
        id = id,
        name = name,
        settingsSnapshotJson = snapshotJson,
        target = target,
        apiEndpointUrl = apiEndpointUrl,
        isMigrationDefault = false,
        createdAtEpochMillis = 0L,
        updatedAtEpochMillis = 0L,
    )

    private fun entry(
        profileId: String,
        isEnabled: Boolean = false,
    ) = ScheduledProfileEntry(
        profileId = profileId,
        isEnabled = isEnabled,
        anchorEpochDay = 20_000L,
    )

    /** Canonical frozen snapshot the editor path produces (pin-free, target-scoped). */
    private fun canonicalSnapshot(
        settings: ExportSettings,
        target: ExportTarget = ExportTarget.DEVICE_FOLDER,
        apiEndpointUrl: String? = null,
    ): String = AndroidExportSettingsSnapshotCodec.encodeCanonical(
        AndroidExportSettingsSnapshot.capture(
            settings = settings.copy(
                exportTarget = target,
                scheduledExportTarget = target,
                apiEndpointUrl = apiEndpointUrl ?: settings.apiEndpointUrl,
            ),
            pin = null,
            zone = ZoneId.of("UTC"),
        ),
    )

    private class Harness(
        val profiles: MutableStateFlow<List<ExportProfile>>,
        val activeProfileId: MutableStateFlow<String?>,
        val entries: MutableStateFlow<List<ScheduledProfileEntry>>,
        val repository: ExportProfileRepository,
        val entryStore: ScheduledProfileEntryStore,
        val scheduler: ScheduledProfileScheduler,
        val snapshotFactory: ScheduledProfileSnapshotFactory,
        val settingsRepository: SettingsRepository,
        val profileCoordinator: ExportProfileCoordinator,
    ) {
        fun viewModel() = ExportProfilesViewModel(
            repository,
            entryStore,
            scheduler,
            snapshotFactory,
            settingsRepository,
            profileCoordinator,
            mockk(relaxed = true),
        )
    }

    private fun harness(
        initialProfiles: List<ExportProfile> = listOf(profile("p1"), profile("p2", name = "Weekly")),
        initialActiveId: String? = "p1",
        initialEntries: List<ScheduledProfileEntry> = emptyList(),
        currentFolderUri: String? = null,
        currentSettings: ExportSettings = ExportSettings(),
    ): Harness {
        val profiles = MutableStateFlow(initialProfiles)
        val activeProfileId = MutableStateFlow(initialActiveId)
        val entries = MutableStateFlow(initialEntries)

        val repository = mockk<ExportProfileRepository> {
            every { this@mockk.profiles } returns profiles
            every { this@mockk.activeProfileId } returns activeProfileId
            coEvery { getProfiles() } answers { profiles.value }
            coEvery { getActiveProfile() } answers {
                profiles.value.firstOrNull { it.id == activeProfileId.value }
                    ?: profiles.value.firstOrNull()
            }
            coEvery { bindFolder(any(), any(), any()) } returns true
        }
        val entryStore = mockk<ScheduledProfileEntryStore> {
            every { this@mockk.entries } returns entries
            coEvery { upsert(any()) } returns true
            coEvery { delete(any()) } just Runs
        }
        val scheduler = mockk<ScheduledProfileScheduler> {
            coEvery { reconcile(any()) } just Runs
            coEvery { removeEntry(any()) } just Runs
        }
        val snapshotFactory = ScheduledProfileSnapshotFactory(
            settingsRepository = mockk<SettingsRepository> {
                coEvery { getSleepDayAttribution() } returns com.healthmd.domain.model.SleepDayAttribution.NIGHT_BEGINS
            },
            enginePinPlanner = mockk<ExportEnginePinPlanner> {
                every { forScheduledExport(any(), any(), any()) } answers {
                    val settings = firstArg<ExportSettings>()
                    val target = secondArg<ExportTarget>()
                    syntheticExportEnginePin(
                        profile = if (target == ExportTarget.API_ENDPOINT) {
                            AndroidExportProfile.android_frozen_v4
                        } else {
                            when (settings.formatCustomization.compatibilitySchemaProfile) {
                                CompatibilitySchemaProfile.IOS_V4_FROZEN ->
                                    AndroidExportProfile.android_frozen_v4
                                CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5 ->
                                    AndroidExportProfile.android_analytical_v5
                            }
                        },
                        zoneId = thirdArg<ZoneId>().id,
                    )
                }
            },
        )
        val settingsRepository = mockk<SettingsRepository> {
            coEvery { getExportSettings() } returns currentSettings
            every { exportFolderUri } returns kotlinx.coroutines.flow.flowOf(currentFolderUri)
            every { exportSettings } returns kotlinx.coroutines.flow.flowOf(
                currentSettings,
            )
        }
        val profileCoordinator = mockk<ExportProfileCoordinator> {
            coEvery { activate(any()) } returns true
            coEvery { delete(any()) } returns true
        }
        return Harness(
            profiles,
            activeProfileId,
            entries,
            repository,
            entryStore,
            scheduler,
            snapshotFactory,
            settingsRepository,
            profileCoordinator,
        )
    }

    @Test
    fun `protected detail attempt closes modal before publishing blocked notice`() {
        val events = mutableListOf<String>()

        attemptExportProfileDetailChange(
            protectionEnabled = true,
            closeDetail = { events += "close" },
            onBlockedChange = { events += "blocked" },
            action = { events += "mutate" },
        )

        assertThat(events).containsExactly("close", "blocked").inOrder()
    }

    @Test
    fun `unprotected detail attempt performs mutation without closing`() {
        val events = mutableListOf<String>()

        attemptExportProfileDetailChange(
            protectionEnabled = false,
            closeDetail = { events += "close" },
            onBlockedChange = { events += "blocked" },
            action = { events += "mutate" },
        )

        assertThat(events).containsExactly("mutate")
    }

    @Test
    fun `rows pair profiles with active flag entry and decoded snapshot`() = runTest {
        val entries = listOf(entry("p2", isEnabled = true))
        val harness = harness(initialEntries = entries)
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        val rows = viewModel.uiState.value.rows
        assertThat(rows).hasSize(2)
        assertThat(rows.first { it.profile.id == "p1" }.isActive).isTrue()
        assertThat(rows.first { it.profile.id == "p2" }.isActive).isFalse()
        assertThat(rows.first { it.profile.id == "p2" }.entry?.isEnabled).isTrue()
        assertThat(rows.first { it.profile.id == "p1" }.entry).isNull()

        val snapshot = rows.first().snapshot
        assertThat(snapshot).isNotNull()
        assertThat(snapshot!!.exportFormats).containsExactly("JSON", "MARKDOWN")
        assertThat(snapshot.includeGranularData).isTrue()
        assertThat(snapshot.enabledMetricCount).isEqualTo(3)
        assertThat(viewModel.uiState.value.activeProfileName).isEqualTo("Daily")
    }

    @Test
    fun `dangling active id falls back to first profile as active`() = runTest {
        val harness = harness(initialActiveId = "missing")
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        val rows = viewModel.uiState.value.rows
        assertThat(rows.first { it.profile.id == "p1" }.isActive).isTrue()
        assertThat(rows.first { it.profile.id == "p2" }.isActive).isFalse()
    }

    @Test
    fun `undecodable snapshot surfaces as null without breaking rows`() = runTest {
        val harness = harness(
            initialProfiles = listOf(profile("p1", snapshotJson = "not-json")),
        )
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        val row = viewModel.uiState.value.rows.single()
        assertThat(row.snapshot).isNull()
    }

    @Test
    fun `mixed api endpoints keep every profile row observable`() = runTest {
        val firstEndpoint = "https://first.invalid/health"
        val secondEndpoint = "https://second.invalid/health"
        val harness = harness(
            initialProfiles = listOf(
                profile(
                    id = "api-a",
                    target = ExportTarget.API_ENDPOINT,
                    apiEndpointUrl = firstEndpoint,
                    snapshotJson = canonicalSnapshot(
                        settings = ExportSettings(),
                        target = ExportTarget.API_ENDPOINT,
                        apiEndpointUrl = firstEndpoint,
                    ),
                ),
                profile(
                    id = "api-b",
                    target = ExportTarget.API_ENDPOINT,
                    apiEndpointUrl = secondEndpoint,
                    snapshotJson = canonicalSnapshot(
                        settings = ExportSettings(),
                        target = ExportTarget.API_ENDPOINT,
                        apiEndpointUrl = secondEndpoint,
                    ),
                ),
            ),
            initialActiveId = "api-a",
            currentSettings = ExportSettings(
                scheduledExportTarget = ExportTarget.API_ENDPOINT,
                apiEndpointUrl = firstEndpoint,
            ),
        )
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        assertThat(viewModel.uiState.value.rows.map { it.profile.id })
            .containsExactly("api-a", "api-b")
        assertThat(viewModel.uiState.value.rows.flatMap { it.overlappingProfileNames }).isEmpty()
    }

    @Test
    fun `start creation opens the form seeded from current settings with a unique name`() = runTest {
        val harness = harness()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.startCreation()

        assertThat(viewModel.uiState.value.creatingProfile).isTrue()
        val draft = ExportProfilesViewModel.initialCreationDraft(
            rows = viewModel.uiState.value.rows,
            currentSettings = viewModel.uiState.value.currentSettings,
        )
        assertThat(draft.name).isEqualTo("Profile")
        assertThat(draft.target).isEqualTo(ExportTarget.DEVICE_FOLDER)
        assertThat(draft.settings.filenameFormat)
            .isEqualTo(ExportSettings.DEFAULT_FILENAME_FORMAT)
    }

    @Test
    fun `suggested profile name skips taken names case-insensitively`() {
        assertThat(
            ExportProfilesViewModel.suggestedProfileName(
                listOf(profile("p1", name = "Daily"), profile("p2", name = "Weekly")),
            ),
        ).isEqualTo("Profile")
        assertThat(
            ExportProfilesViewModel.suggestedProfileName(
                listOf(
                    profile("p1", name = "profile"),
                    profile("p2", name = "Profile 2"),
                ),
            ),
        ).isEqualTo("Profile 3")
    }

    @Test
    fun `create profile freezes the draft seeds entry activates and opens detail`() = runTest {
        val harness = harness()
        coEvery {
            harness.repository.add(any(), any(), any(), any(), any(), any())
        } answers {
            profile(id = "p-new", name = "Morning")
        }
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.startCreation()
        val draft = ExportProfilesViewModel.initialCreationDraft(
            rows = viewModel.uiState.value.rows,
            currentSettings = viewModel.uiState.value.currentSettings,
        ).copy(
            name = "Morning",
            folderUri = "content://tree/morning",
            folderDisplayName = "Morning",
            settings = viewModel.uiState.value.currentSettings.copy(filenameFormat = "morning-{date}"),
        )
        viewModel.createProfile(draft)
        advanceUntilIdle()

        val jsonSlot = slot<String>()
        coVerify {
            harness.repository.add(
                name = "Morning",
                any(),
                ExportTarget.DEVICE_FOLDER,
                any(),
                "content://tree/morning",
                "Morning",
            )
        }
        coVerify { harness.repository.add(any(), capture(jsonSlot), any(), any(), any(), any()) }
        val decoded = AndroidExportSettingsSnapshotCodec.decodeOrNull(jsonSlot.captured)
        assertThat(decoded).isNotNull()
        assertThat(decoded!!.enginePin).isNotNull()
        assertThat(decoded.filenameFormat).isEqualTo("morning-{date}")
        assertThat(decoded.scheduledExportTarget).isEqualTo(ExportTarget.DEVICE_FOLDER)

        val entrySlot = slot<ScheduledProfileEntry>()
        coVerify { harness.entryStore.upsert(capture(entrySlot)) }
        assertThat(entrySlot.captured.profileId).isEqualTo("p-new")
        assertThat(entrySlot.captured.isEnabled).isFalse()

        // Creation activates the copy (iOS parity).
        coVerify(exactly = 1) { harness.profileCoordinator.activate("p-new") }

        assertThat(viewModel.uiState.value.detailProfileId).isEqualTo("p-new")
        assertThat(viewModel.uiState.value.creatingProfile).isFalse()
    }

    @Test
    fun `initial edit draft restores the frozen snapshot onto current settings`() {
        val frozen = ExportSettings(
            filenameFormat = "frozen-{date}",
            includeGranularData = true,
        )
        val stored = profile(
            "p1",
            snapshotJson = canonicalSnapshot(frozen),
        ).copy(
            folderUri = "content://tree/vault",
            folderDisplayName = "Vault",
        )

        val draft = ExportProfilesViewModel.initialEditDraft(
            profile = stored,
            currentSettings = ExportSettings(filenameFormat = "live-{date}"),
        )

        assertThat(draft.name).isEqualTo("Daily")
        assertThat(draft.target).isEqualTo(ExportTarget.DEVICE_FOLDER)
        assertThat(draft.folderUri).isEqualTo("content://tree/vault")
        assertThat(draft.settings.filenameFormat).isEqualTo("frozen-{date}")
        assertThat(draft.settings.includeGranularData).isTrue()
    }

    @Test
    fun `initial edit draft falls back to live settings for a corrupt snapshot`() {
        val draft = ExportProfilesViewModel.initialEditDraft(
            profile = profile("p1", snapshotJson = "not-json"),
            currentSettings = ExportSettings(filenameFormat = "live-{date}"),
        )

        assertThat(draft.settings.filenameFormat).isEqualTo("live-{date}")
    }

    @Test
    fun `update profile persists the draft atomically and syncs the active profile`() = runTest {
        val harness = harness()
        coEvery {
            harness.repository.applyEditorUpdate(any(), any(), any(), any(), any(), any(), any())
        } returns "Morning"
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.openEditor("p1")
        assertThat(viewModel.uiState.value.editingProfileId).isEqualTo("p1")

        val draft = ExportProfilesViewModel.initialEditDraft(
            profile = profile("p1"),
            currentSettings = viewModel.uiState.value.currentSettings,
        ).copy(name = "Morning")
        viewModel.updateProfile("p1", draft)
        advanceUntilIdle()

        val jsonSlot = slot<String>()
        coVerify {
            harness.repository.applyEditorUpdate(
                "p1",
                "Morning",
                capture(jsonSlot),
                ExportTarget.DEVICE_FOLDER,
                any(),
                any(),
                any(),
            )
        }
        val decoded = AndroidExportSettingsSnapshotCodec.decodeOrNull(jsonSlot.captured)
        assertThat(decoded).isNotNull()
        assertThat(decoded!!.enginePin).isNotNull()

        // Editing the ACTIVE profile re-applies the new snapshot onto live settings.
        coVerify(exactly = 1) { harness.profileCoordinator.activate("p1") }
        assertThat(viewModel.uiState.value.editingProfileId).isNull()
    }

    @Test
    fun `update profile never touches live state for a non-active profile`() = runTest {
        val harness = harness()
        coEvery {
            harness.repository.applyEditorUpdate(any(), any(), any(), any(), any(), any(), any())
        } returns "Renamed"
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        val draft = ExportProfilesViewModel.initialEditDraft(
            profile = profile("p2", name = "Weekly"),
            currentSettings = viewModel.uiState.value.currentSettings,
        )
        viewModel.updateProfile("p2", draft)
        advanceUntilIdle()

        coVerify(exactly = 1) {
            harness.repository.applyEditorUpdate("p2", any(), any(), any(), any(), any(), any())
        }
        coVerify(exactly = 0) { harness.profileCoordinator.activate(any()) }
        assertThat(viewModel.uiState.value.editingProfileId).isNull()
    }

    @Test
    fun `save draft applies the change to the stored profile and saves it`() = runTest {
        val harness = harness()
        coEvery { harness.repository.profileById("p2") } answers { harness.profiles.value.first { it.id == "p2" } }
        coEvery {
            harness.repository.applyEditorUpdate(any(), any(), any(), any(), any(), any(), any())
        } returns "Weekly"
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.saveDraft("p2") { draft ->
            draft.copy(settings = draft.settings.copy(filenameFormat = "{year}-{month}-{day}"))
        }
        advanceUntilIdle()

        val jsonSlot = slot<String>()
        coVerify(exactly = 1) {
            harness.repository.applyEditorUpdate("p2", "Weekly", capture(jsonSlot), ExportTarget.DEVICE_FOLDER, any(), any(), any())
        }
        val decoded = AndroidExportSettingsSnapshotCodec.decodeOrNull(jsonSlot.captured)
        assertThat(decoded).isNotNull()
        val restored = decoded!!.restoreOnto(ExportSettings())
        assertThat(restored.filenameFormat).isEqualTo("{year}-{month}-{day}")
        // A non-active profile never touches live state.
        coVerify(exactly = 0) { harness.profileCoordinator.activate(any()) }
    }

    @Test
    fun `save draft skips unchanged drafts and unknown profiles`() = runTest {
        val harness = harness()
        coEvery { harness.repository.profileById("p1") } answers { harness.profiles.value.first { it.id == "p1" } }
        coEvery { harness.repository.profileById("missing") } returns null
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.saveDraft("p1") { it }
        viewModel.saveDraft("missing") { it.copy(name = "Other") }
        advanceUntilIdle()

        coVerify(exactly = 0) {
            harness.repository.applyEditorUpdate(any(), any(), any(), any(), any(), any(), any())
        }
    }

    /** The saved endpoint was deleted: no URL is bound, and the snapshot keeps the old destination. */
    private val deletedEndpointUrl = "https://deleted.example.com/health"
    private val unboundSettings = ExportSettings(
        filenameFormat = "{year} frozen",
        subfolder = "vault/mine",
        exportFormats = setOf(ExportFormat.JSON),
    )
    private fun unboundProfile(id: String) = profile(
        id,
        name = "Lab",
        target = ExportTarget.API_ENDPOINT,
        snapshotJson = canonicalSnapshot(unboundSettings, ExportTarget.API_ENDPOINT, deletedEndpointUrl),
    )

    private fun Harness.storesEdits() {
        coEvery { repository.profileById(any()) } answers { profiles.value.firstOrNull { it.id == firstArg<String>() } }
        coEvery { repository.applyEditorUpdate(any(), any(), any(), any(), any(), any(), any(), any(), any()) } answers {
            val id = firstArg<String>()
            profiles.value = profiles.value.map {
                if (it.id == id) it.copy(settingsSnapshotJson = thirdArg(), target = arg(3), apiEndpointUrl = arg(4)) else it
            }
            secondArg()
        }
        coEvery { profileCoordinator.applyUnboundEdit(any()) } returns true
    }

    @Test
    fun `resetting an API profile without an endpoint saves its own settings and stays unbound`() = runTest {
        val live = ExportSettings(filenameFormat = "{date} live", subfolder = "live", apiEndpointUrl = "https://other.example.com/in")
        val harness = harness(initialProfiles = listOf(profile("p1"), unboundProfile("p2")), currentSettings = live)
        harness.storesEdits()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        // The page shows this profile's settings, not the active automation's live ones.
        val shown = ExportProfilesViewModel.initialEditDraft(harness.profiles.value[1], live)
        assertThat(shown.settings.filenameFormat).isEqualTo("{year} frozen")
        assertThat(shown.apiEndpointUrl).isEmpty()

        viewModel.saveDraft("p2") { it.resettingExportConfiguration() }
        advanceUntilIdle()

        val saved = harness.profiles.value[1]
        assertThat(saved.target).isEqualTo(ExportTarget.API_ENDPOINT)
        assertThat(saved.apiEndpointUrl).isNull()
        val snapshot = AndroidExportSettingsSnapshotCodec.decodeOrNull(saved.settingsSnapshotJson)!!
        assertThat(snapshot.filenameFormat).isEqualTo(ExportSettings.DEFAULT_FILENAME_FORMAT)
        assertThat(snapshot.exportFormats).containsExactly(ExportFormat.MARKDOWN)
        assertThat(snapshot.subfolder).isEqualTo("vault/mine")
        // Runs keep failing closed: the other automation's endpoint is never picked up.
        assertThat(harness.snapshotFactory.restoreForRun(saved, live, 1)).isNull()
        coVerify(exactly = 0) { harness.profileCoordinator.applyUnboundEdit(any()) }
    }

    @Test
    fun `resetting the active API profile without an endpoint also updates live settings`() = runTest {
        val live = unboundSettings.copy(filenameFormat = "{date} edited", scheduledExportTarget = ExportTarget.API_ENDPOINT)
        val harness = harness(initialProfiles = listOf(unboundProfile("p1")), currentSettings = live)
        harness.storesEdits()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.saveDraft("p1") { draft ->
            // Live settings are the active automation's latest edits.
            assertThat(draft.settings.filenameFormat).isEqualTo("{date} edited")
            draft.resettingExportConfiguration()
        }
        advanceUntilIdle()

        val snapshot = AndroidExportSettingsSnapshotCodec.decodeOrNull(harness.profiles.value[0].settingsSnapshotJson)!!
        assertThat(snapshot.filenameFormat).isEqualTo(ExportSettings.DEFAULT_FILENAME_FORMAT)
        coVerify(exactly = 1) { harness.profileCoordinator.applyUnboundEdit("p1") }
    }

    @Test
    fun `editing an import that awaits its endpoint keeps its inert snapshot`() = runTest {
        val imported = profile("p2", target = ExportTarget.API_ENDPOINT, snapshotJson = canonicalSnapshot(unboundSettings))
        val harness = harness(initialProfiles = listOf(profile("p1"), imported))
        harness.storesEdits()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.saveDraft("p2") { it.resettingExportConfiguration() }
        advanceUntilIdle()

        val saved = harness.profiles.value[1]
        assertThat(saved.isUnboundApi).isTrue()
        val snapshot = AndroidExportSettingsSnapshotCodec.decodeOrNull(saved.settingsSnapshotJson)!!
        assertThat(snapshot.filenameFormat).isEqualTo(ExportSettings.DEFAULT_FILENAME_FORMAT)
        assertThat(snapshot.scheduledExportTarget).isEqualTo(ExportTarget.DEVICE_FOLDER)
        assertThat(snapshot.enginePin).isNull()
    }

    @Test
    fun `choosing an endpoint for an unbound profile binds it with its own settings`() = runTest {
        val harness = harness(initialProfiles = listOf(profile("p1"), unboundProfile("p2")))
        harness.storesEdits()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.saveDraft("p2") { it.copy(apiEndpointUrl = "https://new.example.com/in") }
        advanceUntilIdle()

        val saved = harness.profiles.value[1]
        assertThat(saved.apiEndpointUrl).isEqualTo("https://new.example.com/in")
        assertThat(harness.snapshotFactory.restoreForRun(saved, ExportSettings(), 1)!!.filenameFormat).isEqualTo("{year} frozen")
    }

    @Test
    fun `draft overlap preview names profiles writing the same files as the draft`() = runTest {
        val overlapping = ExportSettings()
        val harness = harness(
            initialProfiles = listOf(
                profile(
                    "p1",
                    name = "Daily",
                    snapshotJson = canonicalSnapshot(overlapping),
                ),
                profile(
                    "p2",
                    name = "Weekly",
                    snapshotJson = canonicalSnapshot(overlapping),
                ).copy(folderUri = "content://tree/weekly"),
            ),
            currentFolderUri = "content://tree/live",
        )
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        // Unbound candidate falls back to the live folder: overlaps the unbound Daily profile.
        assertThat(
            viewModel.draftOverlapPreview(
                editingProfileId = null,
                target = ExportTarget.DEVICE_FOLDER,
                folderUri = null,
                settings = ExportSettings(),
            ),
        ).containsExactly("Daily")

        // A distinct filename template breaks the collision.
        assertThat(
            viewModel.draftOverlapPreview(
                editingProfileId = null,
                target = ExportTarget.DEVICE_FOLDER,
                folderUri = null,
                settings = ExportSettings(filenameFormat = "unique-{date}"),
            ),
        ).isEmpty()

        // Binding the weekly folder collides with Weekly instead.
        assertThat(
            viewModel.draftOverlapPreview(
                editingProfileId = null,
                target = ExportTarget.DEVICE_FOLDER,
                folderUri = "content://tree/weekly",
                settings = ExportSettings(),
            ),
        ).containsExactly("Weekly")

        // Editing Daily excludes its own stored identity from the preview.
        assertThat(
            viewModel.draftOverlapPreview(
                editingProfileId = "p1",
                target = ExportTarget.DEVICE_FOLDER,
                folderUri = null,
                settings = ExportSettings(),
            ),
        ).isEmpty()

        // API endpoint targets never participate in file overlap.
        assertThat(
            viewModel.draftOverlapPreview(
                editingProfileId = null,
                target = ExportTarget.API_ENDPOINT,
                folderUri = null,
                settings = ExportSettings(),
            ),
        ).isEmpty()
    }

    @Test
    fun `activate applies the profile through the coordinator`() = runTest {
        val harness = harness()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.activate("p2")
        advanceUntilIdle()

        coVerify(exactly = 1) { harness.profileCoordinator.activate("p2") }
    }

    @Test
    fun `rename delegates to repository and clears dialog state`() = runTest {
        val harness = harness()
        coEvery { harness.repository.rename("p1", "Morning") } returns "Morning"
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.startRename("p1")
        viewModel.rename("p1", "Morning")
        advanceUntilIdle()

        coVerify(exactly = 1) { harness.repository.rename("p1", "Morning") }
        assertThat(viewModel.uiState.value.renamingProfileId).isNull()
    }

    @Test
    fun `duplicate adds copy with frozen snapshot and opens detail`() = runTest {
        val harness = harness()
        coEvery { harness.repository.profileById("p2") } returns profile("p2", name = "Weekly")
        coEvery {
            harness.repository.add(any(), any(), any(), any(), any(), any(), any(), any())
        } answers {
            profile(id = "p-copy", name = "Weekly 2")
        }
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.duplicate("p2")
        advanceUntilIdle()

        coVerify {
            harness.repository.add(
                name = "Weekly",
                settingsSnapshotJson = snapshotJson,
                target = ExportTarget.DEVICE_FOLDER,
                apiEndpointUrl = null,
                folderUri = null,
                folderDisplayName = null,
                derivedFromProfileId = "p2",
            )
        }
        assertThat(viewModel.uiState.value.detailProfileId).isEqualTo("p-copy")
        // The source page confirms the copy by the name the repository gave it.
        assertThat(viewModel.duplicated.first()).isEqualTo(DuplicatedProfile(id = "p-copy", name = "Weekly 2"))
    }

    @Test
    fun `delete removes entry and reconciles when repository deletes`() = runTest {
        val harness = harness()
        coEvery { harness.profileCoordinator.delete("p2") } returns true
        coEvery { harness.repository.profileById("p2") } returns null
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.askDelete("p2")
        viewModel.delete("p2")
        advanceUntilIdle()

        coVerify(exactly = 1) { harness.profileCoordinator.delete("p2") }
        coVerify(exactly = 1) { harness.scheduler.removeEntry("p2") }
        coVerify(exactly = 0) { harness.entryStore.delete(any()) }
        coVerify(atLeast = 1) { harness.scheduler.reconcile() }
        assertThat(viewModel.uiState.value.pendingDeleteProfileId).isNull()
        assertThat(viewModel.uiState.value.detailProfileId).isNull()
    }

    @Test
    fun `delete keeps entry when last-profile guard refuses`() = runTest {
        val harness = harness(initialProfiles = listOf(profile("p1")))
        coEvery { harness.profileCoordinator.delete("p1") } returns false
        coEvery { harness.repository.profileById("p1") } returns profile("p1")
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        viewModel.delete("p1")
        advanceUntilIdle()

        coVerify(exactly = 0) { harness.scheduler.removeEntry(any()) }
        coVerify(exactly = 0) { harness.entryStore.delete(any()) }
    }

    @Test
    fun `save entry upserts reconciles and closes editor`() = runTest {
        val harness = harness()
        val viewModel = harness.viewModel()
        advanceUntilIdle()

        val draft = entry("p1", isEnabled = true)
        viewModel.openScheduleEditor("p1")
        viewModel.saveEntry(draft)
        advanceUntilIdle()

        coVerify(exactly = 1) { harness.entryStore.upsert(draft) }
        coVerify(atLeast = 1) { harness.scheduler.reconcile() }
        assertThat(viewModel.uiState.value.editingScheduleProfileId).isNull()
    }
}
