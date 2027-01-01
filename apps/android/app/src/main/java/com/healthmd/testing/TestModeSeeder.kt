package com.healthmd.testing

import com.healthmd.domain.billing.FreemiumPolicy
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.SettingsRepository
import java.time.LocalDate
import kotlinx.coroutines.flow.first

/**
 * Writes a [TestMode.Scenario]'s starting state into the e2e app's own storage, once per test
 * process, before the first screen resolves. Later in-app changes (finishing onboarding, using
 * the free export) then persist normally, as they would for a person using the app.
 */
object TestModeSeeder {
    suspend fun seed(
        scenario: TestMode.Scenario,
        settings: SettingsRepository,
        entitlements: EntitlementRepository,
        history: ExportHistoryRepository? = null,
        today: LocalDate = LocalDate.now(),
    ) {
        // As on a real first launch, defaults are saved before setup counts as finished.
        settings.updateExportSettings(settings.getExportSettings())
        settings.setOnboardingCompleted(scenario.onboardingCompleted)
        if (scenario.showsReleaseNotes) {
            // The seen-version key keeps its `versionName+versionCode` shape; "" means none seen.
            settings.setLastPresentedReleaseVersion(scenario.releaseNotesLastSeenVersion?.let { "$it+0" } ?: "")
        }
        scenario.exportFolderName?.let {
            // Never replace a folder a person (or an earlier run) really chose.
            if (settings.exportFolderUri.first() == null) settings.saveExportFolderUri(TestMode.syntheticFolderUri(it))
        }
        scenario.purchaseUnlocked?.let { unlocked ->
            settings.setPurchased(unlocked)
            entitlements.debugSetUnlocked(unlocked)
        }
        scenario.freeExportsUsed?.let { used ->
            settings.resetFreeExports()
            repeat(used.coerceAtMost(FreemiumPolicy.FREE_EXPORT_LIMIT)) { settings.recordFreeExportUse() }
        }
        scenario.archiveDayFixture?.let { fixture -> seedArchiveDay(fixture, settings, history, today) }
    }

    /**
     * Makes the Archive show yesterday and today as exported to the synthetic folder, so the day
     * page opens a file ([ArchiveDayFixture]) without a system folder picker.
     */
    private suspend fun seedArchiveDay(
        fixture: String,
        settings: SettingsRepository,
        history: ExportHistoryRepository?,
        today: LocalDate,
    ) {
        if (settings.exportFolderUri.first()?.let(TestMode::isSyntheticFolderUri) != true) return
        val format = ArchiveDayFixture.format(fixture)
        settings.updateExportSettings(
            settings.getExportSettings().copy(exportFormat = format, exportFormats = setOf(format)),
        )
        if (history != null && history.getAllEntries().first().isEmpty()) {
            history.insertEntry(
                ExportHistoryEntry(
                    timestamp = System.currentTimeMillis(),
                    source = ExportSource.MANUAL,
                    dateRangeStart = today.minusDays(1),
                    dateRangeEnd = today,
                    successCount = 2,
                    totalCount = 2,
                    fileCount = 2,
                ),
            )
        }
    }
}
