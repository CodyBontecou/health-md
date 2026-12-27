package com.healthmd.domain.repository

import com.healthmd.domain.export.ReviewPromptState
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.SleepDayAttribution
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import java.time.LocalDate

interface SettingsRepository {
    val exportSettings: Flow<ExportSettings>
    suspend fun updateExportSettings(settings: ExportSettings)
    suspend fun getExportSettings(): ExportSettings

    /**
     * Atomically transforms the latest persisted settings. Production storage overrides this so a
     * cancellation checkpoint cannot restore stale schedule/configuration fields after a race.
     */
    suspend fun updateExportSettingsAtomically(
        transform: (ExportSettings) -> ExportSettings,
    ): ExportSettings {
        val updated = transform(getExportSettings()).normalized()
        updateExportSettings(updated)
        return updated
    }

    // Device-local, non-security guard for user-initiated in-app configuration changes.
    // Default implementations keep existing test fakes source-compatible.
    val preventAccidentalChanges: Flow<Boolean>
        get() = flowOf(false)
    suspend fun setPreventAccidentalChanges(enabled: Boolean) = Unit

    // Device-local capture preference (issue #104): which daily note owns a
    // midnight-spanning sleep session. Read live on every Health Connect capture;
    // deliberately excluded from portable setup sharing. Default implementations
    // keep existing test fakes source-compatible.
    val sleepDayAttribution: Flow<SleepDayAttribution>
        get() = flowOf(SleepDayAttribution.DEFAULT)
    suspend fun getSleepDayAttribution(): SleepDayAttribution = SleepDayAttribution.DEFAULT
    suspend fun setSleepDayAttribution(mode: SleepDayAttribution) = Unit

    // Export folder URI (persisted separately for SAF)
    val exportFolderUri: Flow<String?>
    suspend fun saveExportFolderUri(uri: String)
    suspend fun getExportFolderUri(): String?

    // Free export counter
    val freeExportsUsed: Flow<Int>
    val freeExportsRemaining: Flow<Int>
    suspend fun recordFreeExportUse()
    suspend fun recordFreeExportUseOnce(reservationId: String): Boolean {
        recordFreeExportUse()
        return true
    }
    suspend fun decrementFreeExports()
    /** True while first-run setup may still save its notes without using the free export. */
    val setupExportAvailable: Flow<Boolean> get() = flowOf(false)
    /**
     * Accounts one successful setup save. The first one before setup is ever finished is on top of
     * the free export; every later one, including replayed setup, uses the free export.
     */
    suspend fun recordSetupExportUse() = recordFreeExportUse()
    suspend fun resetFreeExports()
    suspend fun getFreeExportsUsed(): Int
    suspend fun getFreeExportsRemaining(): Int

    // Purchase status
    val isPurchased: Flow<Boolean>
    suspend fun setPurchased(purchased: Boolean)

    // Onboarding
    val hasCompletedOnboarding: Flow<Boolean>
    /** Resolves and persists the legacy-folder migration before navigation chooses its first route. */
    suspend fun resolveOnboardingCompletion(): Boolean
    suspend fun setOnboardingCompleted(completed: Boolean)

    // In-app review tracking
    suspend fun getSuccessfulExportCount(): Int
    /** Counts one full success toward the review threshold, and its calendar day. */
    suspend fun recordReviewEligibleSuccess(epochDay: Long)
    /**
     * Counts one scheduled full success like [recordReviewEligibleSuccess] and leaves a
     * review moment for the next foreground Archive visit (see [takeScheduledReviewMoment]).
     */
    suspend fun recordScheduledReviewSuccess(epochDay: Long)
    /** Whether a scheduled success is waiting for a foreground review moment; clears it. */
    suspend fun takeScheduledReviewMoment(): Boolean
    /** Atomically persists one success and its opaque operation receipt across retries. */
    suspend fun recordSuccessfulExportOnce(operationId: String): Boolean
    /** Resolves review-request inputs, migrating the legacy one-shot flag to a timestamp. */
    suspend fun getReviewPromptState(migrationEpochMillis: Long): ReviewPromptState
    /** A completed Play review flow: starts the long cooldown for this app version. */
    suspend fun recordReviewAttempt(epochMillis: Long, appVersionCode: Long)
    /** A failed Play request: starts the short retry cooldown only. */
    suspend fun recordReviewRequestFailure(epochMillis: Long)

    // Health provider selection / direct-provider connection state
    val selectedHealthProviderId: Flow<String>
    val connectedHealthProviderIds: Flow<Set<String>>
    suspend fun getSelectedHealthProviderId(): String
    suspend fun setSelectedHealthProviderId(providerId: String)
    suspend fun getConnectedHealthProviderIds(): Set<String>
    suspend fun setHealthProviderConnected(providerId: String, connected: Boolean)

    // Health Connect permission history tracking
    val firstHealthPermissionGrantDate: Flow<LocalDate?>
    suspend fun getFirstHealthPermissionGrantDate(): LocalDate?
    suspend fun recordHealthPermissionGrantDateIfAbsent(date: LocalDate)

    // In-app release notes tracking
    val lastPresentedReleaseVersion: Flow<String?>
    suspend fun getLastPresentedReleaseVersion(): String?
    suspend fun setLastPresentedReleaseVersion(version: String)
}
