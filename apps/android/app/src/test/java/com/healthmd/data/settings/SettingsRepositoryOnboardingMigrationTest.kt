package com.healthmd.data.settings

import android.content.Context
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.google.common.truth.Truth.assertThat
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SettingsRepositoryOnboardingMigrationTest {

    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private lateinit var dataStoreScope: CoroutineScope
    private lateinit var repository: SettingsRepositoryImpl

    @Before
    fun setUp() {
        dataStoreScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val dataStoreFile = temporaryFolder.newFolder().resolve("settings.preferences_pb")
        val dataStore = PreferenceDataStoreFactory.create(
            scope = dataStoreScope,
            produceFile = { dataStoreFile },
        )
        repository = SettingsRepositoryImpl(
            dataStore = dataStore,
            context = mockk<Context>(relaxed = true),
        )
    }

    @After
    fun tearDown() {
        dataStoreScope.cancel()
    }

    @Test
    fun `purchase restore and expiry preserve first export usage`() = runTest {
        assertThat(repository.getFreeExportsRemaining()).isEqualTo(1)
        repository.recordFreeExportUse()
        repository.setPurchased(true)
        repository.setPurchased(true)
        repository.setPurchased(false)
        assertThat(repository.getFreeExportsUsed()).isEqualTo(1)
        assertThat(repository.getFreeExportsRemaining()).isEqualTo(0)
    }

    @Test
    fun `setup save leaves the free export for after setup`() = runTest {
        repository.resolveOnboardingCompletion()
        assertThat(repository.setupExportAvailable.first()).isTrue()

        repository.recordSetupExportUse()
        repository.setOnboardingCompleted(true)

        assertThat(repository.getFreeExportsRemaining()).isEqualTo(1)
        assertThat(repository.setupExportAvailable.first()).isFalse()
    }

    @Test
    fun `repeating setup spends the free export and never adds one`() = runTest {
        // Saved, then the app was closed before setup finished: the second save is the free export.
        repository.recordSetupExportUse()
        repository.recordSetupExportUse()
        assertThat(repository.getFreeExportsRemaining()).isEqualTo(0)

        repository.setOnboardingCompleted(true)
        repeat(3) { repository.recordSetupExportUse() }
        assertThat(repository.getFreeExportsRemaining()).isEqualTo(0)
        assertThat(repository.setupExportAvailable.first()).isFalse()
    }

    @Test
    fun `replaying setup after skipping its save uses the free export`() = runTest {
        repository.setOnboardingCompleted(true)
        assertThat(repository.setupExportAvailable.first()).isFalse()

        repository.recordSetupExportUse()

        assertThat(repository.getFreeExportsRemaining()).isEqualTo(0)
    }

    @Test
    fun `an install that already used its free export gets no setup allowance`() = runTest {
        repository.recordFreeExportUse()
        assertThat(repository.setupExportAvailable.first()).isFalse()
        repository.setPurchased(true)
        repository.setPurchased(false)
        assertThat(repository.setupExportAvailable.first()).isFalse()
    }

    @Test
    fun `fresh install persists incomplete state before folder selection`() = runTest {
        assertThat(repository.resolveOnboardingCompletion()).isFalse()

        repository.saveExportFolderUri("content://folder-selected-during-onboarding")

        assertThat(repository.resolveOnboardingCompletion()).isFalse()
        assertThat(repository.hasCompletedOnboarding.first()).isFalse()
    }

    @Test
    fun `pre-onboarding install with a folder migrates to completed`() = runTest {
        repository.saveExportFolderUri("content://legacy-folder")

        assertThat(repository.resolveOnboardingCompletion()).isTrue()
        assertThat(repository.hasCompletedOnboarding.first()).isTrue()
    }

    @Test
    fun `explicit completed state wins when folder is absent`() = runTest {
        repository.setOnboardingCompleted(true)

        assertThat(repository.resolveOnboardingCompletion()).isTrue()
    }
}
