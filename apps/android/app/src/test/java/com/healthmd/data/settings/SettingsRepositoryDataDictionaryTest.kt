package com.healthmd.data.settings

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.ExportSettings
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

/** Issue #1120: on for new installs, off for everyone who used the app before the data dictionary. */
class SettingsRepositoryDataDictionaryTest {
    @get:Rule val temporaryFolder = TemporaryFolder()
    private lateinit var scope: CoroutineScope
    private lateinit var dataStore: DataStore<Preferences>
    private lateinit var repository: SettingsRepositoryImpl

    @Before fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        dataStore = PreferenceDataStoreFactory.create(scope = scope, produceFile = { temporaryFolder.root.resolve("s.preferences_pb") })
        repository = SettingsRepositoryImpl(dataStore, mockk<Context>(relaxed = true))
    }

    @After fun tearDown() = scope.cancel()

    private suspend fun store(json: String) = dataStore.edit { it[stringPreferencesKey("export_settings")] = json }

    @Test fun `a new install keeps it on through its first launch and setup`() = runTest {
        assertThat(repository.exportSettings.first().includeDataDictionary).isTrue()
        repository.updateExportSettings(repository.getExportSettings())
        repository.setOnboardingCompleted(true)
        repository.saveExportFolderUri("content://vault")
        assertThat(repository.getExportSettings().includeDataDictionary).isTrue()
    }

    @Test fun `settings saved by an earlier version keep it off`() = runTest {
        store("{}")
        assertThat(repository.getExportSettings().includeDataDictionary).isFalse()
        store("not json")
        assertThat(repository.getExportSettings().includeDataDictionary).isFalse()
        assertThat(repository.updateExportSettingsAtomically { it }.includeDataDictionary).isFalse()
    }

    @Test fun `an earlier install that never saved settings keeps it off`() = runTest {
        repository.setOnboardingCompleted(true)
        assertThat(repository.exportSettings.first()).isEqualTo(ExportSettings.newInstallDefaults().copy(includeDataDictionary = false))
        assertThat(repository.updateExportSettingsAtomically { it }.includeDataDictionary).isFalse()
    }
}
