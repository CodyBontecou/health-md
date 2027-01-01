package com.healthmd.data.scheduler.incremental

import com.healthmd.data.health.HealthDataMerger
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import com.healthmd.util.runCatchingCancellable
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import timber.log.Timber

/** Everything that changes which bytes a run writes, or where; hashed, so no address is stored twice. */
internal object IncrementalExportFingerprint {
    private const val VERSION = 1

    fun of(
        profile: ExportProfile,
        folderUri: String?,
        entry: ScheduledProfileEntry,
        zone: ZoneId,
        sleepDayAttribution: String?,
    ): String = sha256(
        listOf(
            VERSION, profile.settingsSnapshotJson, profile.target.name, profile.apiEndpointUrl,
            profile.agentDataGatewayUrl, folderUri, profile.destinationId, zone.id,
            entry.lookbackDays, entry.includeToday, sleepDayAttribution,
        ).joinToString("\u0000") { it?.toString() ?: "\u0001" },
    )
}

/**
 * Glue between the profile worker and the pure planner (iOS `IncrementalScheduledExportRuntime`):
 * reads Health Connect changes, plans the run and stages its next state, and commits that state
 * only after the run succeeds.
 */
class IncrementalScheduledExportRuntime internal constructor(
    private val store: IncrementalScheduledExportStore,
    private val changeSource: IncrementalHealthChangeSource,
    private val settingsRepository: SettingsRepository,
    private val fileExists: (folderUri: String, relativePath: String) -> Boolean,
) {
    @Inject
    constructor(
        store: IncrementalScheduledExportStore,
        changeSource: HealthConnectIncrementalChangeSource,
        settingsRepository: SettingsRepository,
        files: FileExportManager,
    ) : this(store, changeSource, settingsRepository, files::fileExistsAtRelativePath)

    /**
     * The days of a fresh completed-day occurrence to export, out of [ScheduledProfileEntry.DueOccurrence.exportDates].
     * [storedProfile] is the profile as saved; [occurrenceProfile] carries the occurrence's own snapshot.
     */
    suspend fun plan(
        due: ScheduledProfileEntry.DueOccurrence,
        operationId: String,
        storedProfile: ExportProfile,
        occurrenceProfile: ExportProfile,
        settings: ExportSettings,
        today: LocalDate,
    ): List<LocalDate> {
        val entry = due.entry
        val window = due.exportDates
        // A raw snapshot is one file for its whole range, and a clinic's catch-up window already
        // starts at the last success.
        if (!entry.onlyUpdateChangedDays || settings.exportMode == ExportMode.RAW_SNAPSHOT ||
            entry.catchUpFromEpochDay != null || window.isEmpty()
        ) return window
        // A folder run's range summary covers exactly the days it exports, under the window's name:
        // fewer days would replace the complete summary.
        if (storedProfile.target == ExportTarget.DEVICE_FOLDER && settings.outputPlan.rangeSummary) return window

        // The export files records under the days of its capture time zone, which can differ from the
        // schedule's: the profile's snapshot keeps the zone of its last edit.
        val zone = settings.executionSleepCaptureContext?.zoneId ?: entry.zone
        val profileId = storedProfile.id
        // Another source reports no changes. Saved tokens would miss what it wrote meanwhile.
        val healthConnectOnly = usesHealthConnectOnly()
        if (!healthConnectOnly) store.reset(profileId)

        val record = store.record(profileId)
        val folderUri = if (storedProfile.target == ExportTarget.DEVICE_FOLDER) {
            storedProfile.folderUri?.takeIf { it.isNotBlank() } ?: settingsRepository.getExportFolderUri()
        } else {
            null
        }
        val attribution = AndroidExportSettingsSnapshotCodec.decodeOrNull(occurrenceProfile.settingsSnapshotJson)
            ?.sleepCaptureContext?.sleepDayAttribution?.wireValue
        val fingerprint = IncrementalExportFingerprint.of(storedProfile, folderUri, entry, zone, attribution)

        // An attempt Android stopped runs again under the same operation, and its journal holds
        // exactly the days planned first.
        record.staged?.takeIf { it.operationId == operationId && it.fingerprint == fingerprint }?.let { staged ->
            val planned = staged.summary.updatedEpochDays.toSet()
            val known = staged.windowEpochDays.toSet()
            return window.filter { it.toEpochDay() in planned || it.toEpochDay() !in known }
        }

        val previous = record.committed
        val changes = if (healthConnectOnly) {
            runCatchingCancellable {
                changeSource.changes(
                    selection = settings.effectiveDataTypeSelection(),
                    // Changed settings can move or add days, so the index is read again too.
                    tokens = previous?.takeIf { it.fingerprint == fingerprint }?.tokens.orEmpty(),
                    windowStart = window.min().atStartOfDay(zone).toInstant(),
                )
            }.onFailure {
                // The class only: a provider's message can echo the token.
                Timber.w("Health Connect changes unavailable, exporting every day: %s", it.javaClass.simpleName)
            }.getOrNull()
        } else {
            null
        }
        val plan = IncrementalExportPlanner.plan(
            IncrementalExportPlanner.Input(
                windowDates = window,
                zone = zone,
                today = today,
                previous = previous,
                fingerprint = fingerprint,
                changes = changes,
                missingFileDays = if (previous?.fingerprint == fingerprint && changes != null && folderUri != null) {
                    missingFileDays(window, previous, settings, folderUri)
                } else {
                    emptySet()
                },
                pendingDays = entry.pendingExports.flatMapTo(hashSetOf()) { it.ownerDates },
            ),
        )
        val staged = runCatchingCancellable {
            store.stage(
                profileId,
                IncrementalExportProfileRecord.Staged(
                    operationId = operationId,
                    fingerprint = fingerprint,
                    windowEpochDays = window.map(LocalDate::toEpochDay),
                    summary = plan.summary,
                    state = plan.nextState,
                ),
            )
        }.onFailure { Timber.e(it, "Could not save the incremental export plan") }
        // A plan that was not saved could not be repeated by a second attempt.
        return if (staged.isSuccess) plan.datesToExport else window
    }

    /** Saves the run's tokens and index. Does nothing when [operationId] planned nothing. */
    suspend fun commit(profileId: String, operationId: String) {
        runCatchingCancellable { store.commit(profileId, operationId) }
            .onFailure { Timber.e(it, "Could not save the incremental export state") }
    }

    private suspend fun usesHealthConnectOnly(): Boolean {
        val selected = settingsRepository.getSelectedHealthProviderId()
        val sources = if (selected == HealthDataMerger.ALL_CONNECTED_PROVIDER_ID) {
            settingsRepository.getConnectedHealthProviderIds()
        } else {
            setOf(selected)
        }
        return sources == setOf(HEALTH_CONNECT_PROVIDER_ID)
    }

    /**
     * Days whose daily files are gone. Only loose daily files can be checked, and a day without
     * Health Connect records legitimately has none.
     */
    private suspend fun missingFileDays(
        window: List<LocalDate>,
        state: IncrementalExportCommittedState,
        settings: ExportSettings,
        folderUri: String,
    ): Set<LocalDate> = withContext(Dispatchers.IO) {
        val output = settings.outputPlan
        if (output.archive || output.aggregateFormats.isEmpty()) return@withContext emptySet()
        val withData = state.recordDays.values.flatMapTo(hashSetOf()) { records -> records.values.flatten() }
        window.filterTo(hashSetOf()) { day ->
            day.toEpochDay() in withData &&
                output.aggregateFormats.any { !fileExists(folderUri, settings.aggregateRelativePath(day, it)) }
        }
    }

    private companion object {
        const val HEALTH_CONNECT_PROVIDER_ID = "health_connect"
    }
}
