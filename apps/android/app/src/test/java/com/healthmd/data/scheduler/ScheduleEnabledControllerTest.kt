package com.healthmd.data.scheduler

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Test

class ScheduleEnabledControllerTest {
    private val settings = mockk<SettingsRepository>(relaxed = true)
    private val profiles = mockk<ExportProfileRepository>(relaxed = true)
    private val entries = mockk<ScheduledProfileEntryStore>(relaxed = true)
    private val profileScheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
    private val legacyScheduler = mockk<ExportScheduler>(relaxed = true)
    private val entitlement = mockk<EntitlementRepository>(relaxed = true)
    private val distribution = mockk<DistributionPolicy>(relaxed = true)
    private val drive = mockk<GoogleDriveSelectionStore>(relaxed = true)

    private val weekly = profile("p1", "Weekly Archive")
    private val other = profile("p2", "Other")

    private fun profile(id: String, name: String): ExportProfile = mockk(relaxed = true) {
        every { this@mockk.id } returns id
        every { this@mockk.name } returns name
    }

    private fun entry(id: String, enabled: Boolean) =
        ScheduledProfileEntry(profileId = id, isEnabled = enabled, anchorEpochDay = 0L)

    private fun controller(
        locked: Boolean = false,
        profileList: List<ExportProfile> = listOf(weekly, other),
        active: ExportProfile? = weekly,
        storedEntries: Map<String, ScheduledProfileEntry> = mapOf(
            "p1" to entry("p1", false),
            "p2" to entry("p2", true),
        ),
        legacy: ExportSettings = ExportSettings(),
        purchased: Boolean = true,
        folder: String? = "content://folder",
    ): ScheduleEnabledController {
        every { settings.preventAccidentalChanges } returns flowOf(locked)
        every { settings.isPurchased } returns flowOf(purchased)
        every { settings.exportFolderUri } returns flowOf(folder)
        coEvery { settings.getExportSettings() } returns legacy
        coEvery { profiles.hasOpaqueProfiles() } returns false
        coEvery { profiles.getProfiles() } returns profileList
        coEvery { profiles.getActiveProfile() } returns active
        coEvery { profiles.isSharedSetupV2Blocked(any()) } returns false
        coEvery { entries.entry(any()) } answers { storedEntries[firstArg()] }
        coEvery { entries.update(any(), any()) } returns true
        every { entitlement.isUnlocked } returns MutableStateFlow(false)
        every { entitlement.sponsoredEndpoint } returns MutableStateFlow(null)
        every { distribution.fullAccessIncluded } returns false
        return ScheduleEnabledController(
            settings, profiles, entries, profileScheduler, legacyScheduler, entitlement, distribution, drive,
        )
    }

    private fun run(c: ScheduleEnabledController, enabled: Boolean, ref: String? = null) =
        runBlocking { c.setEnabled(enabled, ref) }

    @Test fun `enabling the active profile entry updates it and re-arms schedules`() {
        val result = run(controller(), true)
        assertThat(result).isEqualTo(ScheduleEnabledResult.Applied(enabled = true, changed = true))
        coVerify { entries.update("p1", any()) }
        coVerify { profileScheduler.reconcile() }
    }

    @Test fun `disabling a named profile does not touch recovery and reconciles`() {
        val result = run(controller(), false, "other")
        assertThat(result).isEqualTo(ScheduleEnabledResult.Applied(enabled = false, changed = true))
        coVerify { entries.update("p2", any()) }
        coVerify { profileScheduler.reconcile() }
        coVerify(exactly = 0) { profileScheduler.discardPendingRecovery(any()) }
    }

    @Test fun `already in requested state reports unchanged and writes nothing`() {
        val result = run(controller(), true, "p2")
        assertThat(result).isEqualTo(ScheduleEnabledResult.Applied(enabled = true, changed = false))
        coVerify(exactly = 0) { entries.update(any(), any()) }
        coVerify(exactly = 0) { profileScheduler.reconcile() }
    }

    @Test fun `unknown profile fails without changes`() {
        val result = run(controller(), true, "nope")
        assertThat(result).isEqualTo(ScheduleEnabledResult.Rejected("profile_not_found:nope"))
        coVerify(exactly = 0) { entries.update(any(), any()) }
    }

    @Test fun `profile without a schedule entry fails`() {
        val result = run(controller(storedEntries = emptyMap()), true)
        assertThat(result).isEqualTo(ScheduleEnabledResult.Rejected("schedule_not_configured"))
    }

    @Test fun `locked configuration rejects before any change`() {
        val result = run(controller(locked = true), true)
        assertThat(result).isEqualTo(ScheduleEnabledResult.Rejected("configuration_locked"))
        coVerify(exactly = 0) { entries.update(any(), any()) }
        coVerify(exactly = 0) { settings.updateExportSettingsAtomically(any()) }
    }

    @Test fun `legacy schedule enables through settings and reconcile`() {
        val c = controller(profileList = emptyList(), active = null, legacy = ExportSettings(scheduleEnabled = false))
        val result = run(c, true)
        assertThat(result).isEqualTo(ScheduleEnabledResult.Applied(enabled = true, changed = true))
        coVerify { settings.updateExportSettingsAtomically(any()) }
        coVerify { legacyScheduler.reconcile() }
    }

    @Test fun `legacy schedule disables through settings and cancels`() {
        val c = controller(profileList = emptyList(), active = null, legacy = ExportSettings(scheduleEnabled = true))
        val result = run(c, false)
        assertThat(result).isEqualTo(ScheduleEnabledResult.Applied(enabled = false, changed = true))
        coVerify { legacyScheduler.cancel() }
    }

    @Test fun `legacy enable needs paid access and a destination like the switch`() {
        val unpaid = controller(profileList = emptyList(), active = null, purchased = false)
        assertThat(run(unpaid, true)).isEqualTo(ScheduleEnabledResult.Rejected("upgrade_required"))
        val noFolder = controller(
            profileList = emptyList(), active = null,
            legacy = ExportSettings(scheduledExportTarget = ExportTarget.DEVICE_FOLDER), folder = null,
        )
        assertThat(run(noFolder, true)).isEqualTo(ScheduleEnabledResult.Rejected("destination_not_configured"))
        coVerify(exactly = 0) { settings.updateExportSettingsAtomically(any()) }
    }
}
