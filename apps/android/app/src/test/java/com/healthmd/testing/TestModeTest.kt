package com.healthmd.testing

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthConnectReadAccessState
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.export.FakeBillingRepository
import com.healthmd.export.FakeExportHistoryRepository
import com.healthmd.export.FakeSettingsRepository
import io.mockk.mockk
import java.time.LocalDate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Test

class TestModeTest {
    @After
    fun tearDown() = TestMode.activateForTesting(null)

    @Test
    fun `parse requires the uitesting flag and an e2e build`() {
        val values = mapOf(TestMode.EXTRA_ENABLED to "true", TestMode.KEY_HEALTH_AUTHORIZED to "true")

        assertThat(TestMode.parse(values, available = false)).isNull()
        assertThat(TestMode.parse(values - TestMode.EXTRA_ENABLED)).isNull()
        assertThat(TestMode.parse(values)?.healthAuthorized).isTrue()
    }

    @Test
    fun `parse mirrors Apple defaults and accepts adb string or primitive extras`() {
        val defaults = TestMode.parse(mapOf(TestMode.EXTRA_ENABLED to "1"))!!
        assertThat(defaults.healthAuthorized).isFalse()
        assertThat(defaults.onboardingCompleted).isTrue()
        assertThat(defaults.purchaseUnlocked).isNull()
        assertThat(defaults.freeExportsUsed).isNull()

        val scenario = TestMode.parse(
            mapOf(
                TestMode.EXTRA_ENABLED to "true",
                TestMode.KEY_SHOW_ONBOARDING to "TRUE",
                TestMode.KEY_PURCHASE_UNLOCKED to "false",
                TestMode.KEY_FREE_EXPORTS_USED to " 1 ",
                TestMode.KEY_STATIC_PURCHASE_PRICES to "yes",
                TestMode.KEY_TRIAL_INELIGIBLE to "1",
            ),
        )!!
        assertThat(scenario.onboardingCompleted).isFalse()
        assertThat(scenario.purchaseUnlocked).isFalse()
        assertThat(scenario.freeExportsUsed).isEqualTo(1)
        assertThat(scenario.staticPurchasePrices).isTrue()
        assertThat(scenario.trialIneligible).isTrue()
        assertThat(TestMode.parse(mapOf(TestMode.EXTRA_ENABLED to "true"))!!.trialIneligible).isFalse()

        val notCompleted = TestMode.parse(
            mapOf(TestMode.EXTRA_ENABLED to "true", TestMode.KEY_HAS_COMPLETED_ONBOARDING to "false"),
        )!!
        assertThat(notCompleted.onboardingCompleted).isFalse()
    }

    @Test
    fun `fixtures are deterministic synthetic days`() {
        val date = LocalDate.of(2026, 11, 12)
        val day = TestModeHealthFixtures.day(date)

        assertThat(day).isEqualTo(TestModeHealthFixtures.day(date))
        assertThat(day.hasAnyData).isTrue()
        assertThat(day.activity.steps).isNotEqualTo(TestModeHealthFixtures.day(date.minusDays(1)).activity.steps)
    }

    @Test
    fun `health connect manager never touches the client in test mode`() = runTest {
        // A strict mock fails on any call, proving no real Health Connect read or permission check.
        val manager = HealthConnectManager(mockk<Context>(relaxed = true), mockk<HealthConnectClient>())
        val today = LocalDate.now()

        TestMode.activateForTesting(TestMode.Scenario(healthAuthorized = true))
        assertThat(manager.isAvailable()).isTrue()
        assertThat(manager.hasAnyReadPermission()).isTrue()
        assertThat(manager.hasBackgroundReadPermission()).isTrue()
        assertThat(manager.getEarliestDataDate()).isEqualTo(TestModeHealthFixtures.earliestDate(today))
        assertThat(manager.fetchHealthData(today).hasAnyData).isTrue()
        val range = manager.fetchHealthDataRange(
            listOf(today.minusDays(1), today.plusDays(1)),
            DataTypeSelection(),
            includeGranularData = false,
        )
        assertThat(range.map { it.hasAnyData }).containsExactly(true, false).inOrder()

        TestMode.activateForTesting(TestMode.Scenario(healthAuthorized = false))
        assertThat(manager.hasAnyReadPermission()).isFalse()
        assertThat(manager.getGrantedPermissions()).isEmpty()
        assertThat(manager.fetchHealthData(today).hasAnyData).isFalse()
    }

    @Test
    fun `partial scenario grants a fixed subset that still allows exports`() = runTest {
        assertThat(
            TestMode.parse(mapOf(TestMode.EXTRA_ENABLED to "true", TestMode.KEY_HEALTH_PARTIAL to "true"))
                ?.healthPartiallyAuthorized,
        ).isTrue()
        val manager = HealthConnectManager(mockk<Context>(relaxed = true), mockk<HealthConnectClient>())

        TestMode.activateForTesting(TestMode.Scenario(healthPartiallyAuthorized = true))
        assertThat(manager.hasAnyReadPermission()).isTrue()
        val partial = manager.readAccess()
        assertThat(partial.state).isEqualTo(HealthConnectReadAccessState.PARTIAL)
        assertThat(partial.granted).containsExactlyElementsIn(TestMode.PARTIAL_GRANT_PERMISSIONS)

        TestMode.activateForTesting(TestMode.Scenario(healthAuthorized = true))
        assertThat(manager.readAccess().state).isEqualTo(HealthConnectReadAccessState.ALL)

        TestMode.activateForTesting(TestMode.Scenario())
        assertThat(manager.readAccess().state).isEqualTo(HealthConnectReadAccessState.NONE)
    }

    @Test
    fun `seeder writes the scenario's starting state`() = runTest {
        val settings = FakeSettingsRepository(initialPurchased = true)
        val entitlements = FakeBillingRepository(initialUnlocked = true)

        TestModeSeeder.seed(
            TestMode.Scenario(showsOnboarding = true, purchaseUnlocked = false, freeExportsUsed = 5),
            settings,
            entitlements,
        )

        assertThat(settings.hasCompletedOnboarding.first()).isFalse()
        assertThat(settings.isPurchased.first()).isFalse()
        assertThat(entitlements.isUnlocked.value).isFalse()
        assertThat(settings.getFreeExportsUsed()).isEqualTo(1)
    }

    @Test
    fun `archive day fixture seeds an exported day in the synthetic folder`() = runTest {
        val settings = FakeSettingsRepository(initialFolderUri = "content://${TestMode.SYNTHETIC_FOLDER_AUTHORITY}/tree/QA%20Notes")
        val history = FakeExportHistoryRepository()
        val scenario = TestMode.parse(
            mapOf(
                TestMode.EXTRA_ENABLED to "true",
                TestMode.KEY_EXPORT_FOLDER_NAME to TestMode.QA_FOLDER_NAME,
                TestMode.KEY_ARCHIVE_DAY_FIXTURE to ArchiveDayFixture.BASES,
            ),
        )!!
        assertThat(scenario.archiveDayFixture).isEqualTo("bases")

        TestModeSeeder.seed(scenario, settings, FakeBillingRepository(), history, today = LocalDate.of(2026, 12, 18))

        val entry = history.getAllEntries().first().single()
        assertThat(entry.dateRangeStart).isEqualTo(LocalDate.of(2026, 12, 17))
        assertThat(entry.isFullSuccess).isTrue()
        assertThat(settings.getExportSettings().exportFormats).containsExactly(ExportFormat.OBSIDIAN_BASES)
        // Seeding twice (an app restart) keeps one entry.
        TestModeSeeder.seed(scenario, settings, FakeBillingRepository(), history, today = LocalDate.of(2026, 12, 18))
        assertThat(history.getAllEntries().first()).hasSize(1)
    }

    @Test
    fun `archive day fixture notes cover markdown, health-viz and bases`() {
        assertThat(TestMode.parse(mapOf(TestMode.EXTRA_ENABLED to "true", TestMode.KEY_ARCHIVE_DAY_FIXTURE to "nope"))!!
            .archiveDayFixture).isNull()
        assertThat(ArchiveDayFixture.note("markdown", "2026-12-17")).doesNotContain("health-viz")
        assertThat(ArchiveDayFixture.note("health-viz", "2026-12-17")).contains("```health-viz")
        assertThat(ArchiveDayFixture.note("bases", "2026-12-17")).contains("```base")
        assertThat(ArchiveDayFixture.note("markdown", "2026-12-17")).contains("date: 2026-12-17")
    }

    @Test
    fun plainQaLaunchIsSyntheticUnlockedAndOnboarded() {
        val scenario = TestMode.parse(TestMode.withDefaultQaLaunch(emptyMap()))!!
        assertThat(scenario.archiveDayFixture).isEqualTo(ArchiveDayFixture.HEALTH_VIZ)
        assertThat(scenario.healthAuthorized).isTrue()
        assertThat(scenario.purchaseUnlocked).isTrue()
        assertThat(scenario.onboardingCompleted).isTrue()
        assertThat(scenario.exportFolderName).isEqualTo(TestMode.QA_FOLDER_NAME)
    }

    @Test
    fun plainLaunchIsQaOnlyForBrandNewOrSyntheticFolderState() {
        val synthetic = "content://com.healthmd.testmode/tree/QA%20Notes"
        assertThat(TestMode.shouldDefaultToQa(onboardingCompleted = false, storedFolderUri = null)).isTrue()
        assertThat(TestMode.shouldDefaultToQa(onboardingCompleted = true, storedFolderUri = synthetic)).isTrue()
        // Real state (onboarded with a real folder, or none) stays outside test mode.
        val real = "content://com.android.externalstorage.documents/tree/primary%3ANotes"
        assertThat(TestMode.shouldDefaultToQa(onboardingCompleted = true, storedFolderUri = real)).isFalse()
        assertThat(TestMode.shouldDefaultToQa(onboardingCompleted = true, storedFolderUri = null)).isFalse()
    }

    @Test
    fun explicitUitestingValueIsNeverOverridden() {
        val off = mapOf(TestMode.EXTRA_ENABLED to "false")
        assertThat(TestMode.parse(TestMode.withDefaultQaLaunch(off))).isNull()
        val onboarding = mapOf(TestMode.EXTRA_ENABLED to "true", TestMode.KEY_SHOW_ONBOARDING to "true")
        assertThat(TestMode.parse(TestMode.withDefaultQaLaunch(onboarding))!!.showsOnboarding).isTrue()
    }
}
