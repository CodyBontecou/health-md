package com.healthmd.data.scheduler

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.healthmd.data.scheduler.incremental.IncrementalScheduledExportStore
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportProfileRules
import com.healthmd.sharedsetup.SharedSetupV2ProfilePersistence
import com.healthmd.util.runCatchingCancellable
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.intOrNull
import timber.log.Timber

/**
 * DataStore persistence for [ScheduledProfileEntry] (Android phase-6 runtime).
 *
 * One entry per profile; the [ExportProfileRules.MAX_PROFILES] bound keeps the alarm count
 * bounded too. Orphan cleanup (profile deleted) happens in [ScheduledProfileScheduler], not here:
 * this store is inert data persistence only.
 */
@Singleton
class ScheduledProfileEntryStore @Inject constructor(
    private val dataStore: DataStore<Preferences>,
    @ApplicationContext private val context: Context,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val listSerializer = ListSerializer(ScheduledProfileEntry.serializer())

    private object Keys {
        val MINUTE_INTENT = stringPreferencesKey("scheduled_profile_refresh_minutes_v2")
        val ENTRIES = stringPreferencesKey("scheduled_profile_entries")
        val LEGACY_MIGRATION_PENDING_PROFILE_ID =
            stringPreferencesKey("scheduled_profile_legacy_migration_pending_profile_id")
    }

    val entries: Flow<List<ScheduledProfileEntry>> = dataStore.data.map { prefs ->
        // Malformed receiver rows are quarantined per pending export in decode(); a whole-list
        // failure keeps the existing behavior (empty reads, blocked writes) instead of throwing
        // inside every collector.
        decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]).orEmpty()
    }

    suspend fun getEntries(): List<ScheduledProfileEntry> = entries.first()

    suspend fun entry(profileId: String): ScheduledProfileEntry? =
        getEntries().firstOrNull { it.profileId == profileId }

    /**
     * Inserts or replaces the single entry bound to the profile. Returns false when a malformed
     * present payload blocks the write; callers performing migration must not advance source state
     * until this returns true and the entry reads back.
     */
    suspend fun upsert(entry: ScheduledProfileEntry): Boolean {
        var persisted = false
        dataStore.edit { prefs ->
            // A corrupt persisted list must never be rewritten from a failed read;
            // that would silently wipe every other entry. Skip the mutation instead.
            val existing = decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]) ?: return@edit
            if (
                entry.isEnabled &&
                entry.profileId in prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey].orEmpty()
            ) {
                return@edit
            }
            val previous = existing.firstOrNull { it.profileId == entry.profileId }
            // UI drafts may have been opened before a worker recorded success. Configuration
            // saves must never move the durable catch-up frontier backwards.
            val merged = entry.copy(
                lastSuccessEpochMillis = latest(
                    previous?.lastSuccessEpochMillis,
                    entry.lastSuccessEpochMillis,
                ),
                lastRefreshSuccessEpochMillis = latest(
                    previous?.lastRefreshSuccessEpochMillis,
                    entry.lastRefreshSuccessEpochMillis,
                ),
                // A configuration draft may predate a worker's cancellation checkpoint. Preserve
                // exact residual groups until the worker clears them individually.
                pendingExports = previous?.pendingExports ?: entry.pendingExports,
                recoveryGeneration = previous?.recoveryGeneration ?: entry.recoveryGeneration,
            )
            val updated = existing.filterNot { it.profileId == entry.profileId } + merged
            persist(prefs, updated.sortedBy { it.profileId })
            persisted = true
        }
        return persisted
    }

    suspend fun update(
        profileId: String,
        change: (ScheduledProfileEntry) -> ScheduledProfileEntry,
    ): Boolean = updateIfCurrent(profileId, null, change)

    /** Worker-owned configuration changes must also be inert after recovery is discarded. */
    suspend fun updateForGeneration(
        profileId: String,
        expectedRecoveryGeneration: Long,
        change: (ScheduledProfileEntry) -> ScheduledProfileEntry,
    ): Boolean = updateIfCurrent(profileId, expectedRecoveryGeneration, change)

    private suspend fun updateIfCurrent(
        profileId: String,
        expectedRecoveryGeneration: Long?,
        change: (ScheduledProfileEntry) -> ScheduledProfileEntry,
    ): Boolean {
        var persisted = false
        dataStore.edit { prefs ->
            val existing = decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]) ?: return@edit
            val index = existing.indexOfFirst { it.profileId == profileId }
            if (index < 0) return@edit
            if (expectedRecoveryGeneration != null &&
                existing[index].recoveryGeneration != expectedRecoveryGeneration
            ) return@edit
            val changed = change(existing[index])
            require(changed.profileId == profileId) { "Scheduled profile update cannot change identity." }
            if (
                changed.isEnabled &&
                profileId in prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey].orEmpty()
            ) {
                return@edit
            }
            val updated = existing.toMutableList().apply { set(index, changed) }
            persist(prefs, updated.sortedBy { it.profileId })
            persisted = true
        }
        return persisted
    }

    /** Disconnect configuration only: preserve frontiers, minute intent and frozen residual work. */
    internal fun disableForDisconnect(prefs: MutablePreferences, profileIds: List<String>) {
        if (profileIds.isEmpty()) return
        val existing = checkNotNull(decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT])) {
            "Scheduled profile entries are unavailable."
        }
        if (existing.none { it.profileId in profileIds && it.isEnabled }) return
        persist(prefs, existing.map { if (it.profileId in profileIds) it.copy(isEnabled = false) else it })
    }

    /**
     * Abandons frozen retry groups without changing configuration, credentials, history, or
     * completed/refresh frontiers. The atomic generation bump fences late worker checkpoints;
     * cancelling WorkManager alone does not wait for the worker coroutine to finish.
     */
    suspend fun discardPendingRecovery(profileId: String): Boolean = update(profileId) { current ->
        current.copy(
            pendingExports = emptyList(),
            recoveryGeneration = Math.addExact(current.recoveryGeneration, 1L),
        )
    }

    suspend fun delete(profileId: String) {
        dataStore.edit { prefs ->
            val existing = decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]) ?: return@edit
            persist(prefs, existing.filterNot { it.profileId == profileId })
        }
        // Every way of deleting a profile ends here; its record ids must not outlive it.
        runCatchingCancellable { IncrementalScheduledExportStore(context).remove(profileId) }
            .onFailure { Timber.e(it, "Could not remove the incremental export state") }
    }

    /** Records a successful occurrence and clears only the residual group it completed.
     *
     * A null [fireAtMillis] records a Today Refresh-only success: the completed-day catch-up
     * frontier must not move, because that run exported only today's partial file.
     */
    suspend fun recordSuccess(
        profileId: String,
        fireAtMillis: Long?,
        completedPendingID: String? = null,
        expectedRecoveryGeneration: Long? = null,
    ) {
        updateIfCurrent(profileId, expectedRecoveryGeneration) { current ->
            current.copy(
                lastSuccessEpochMillis = fireAtMillis?.let { latest(current.lastSuccessEpochMillis, it) }
                    ?: current.lastSuccessEpochMillis,
                pendingExports = completedPendingID?.let { completedID ->
                    current.pendingExports.filterNot { it.id == completedID }
                } ?: current.pendingExports,
            )
        }
    }

    /** Publishes one immutable capture acceptance before source checks can suspend or read health. */
    suspend fun admitOccurrence(expected: ScheduledProfileEntry, pending: ScheduledProfilePendingExport): Boolean {
        var accepted = false
        dataStore.edit { prefs ->
            val entries = decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]) ?: return@edit
            val index = entries.indexOfFirst { it.profileId == expected.profileId }
            // A waiting residual may stay queued beside an occurrence that shares none of its days.
            val waitingDays = expected.pendingExports.flatMapTo(hashSetOf()) { it.ownerEpochDays }
            if (index < 0 || entries[index] != expected || !expected.isEnabled || pending.ownerEpochDays.any { it in waitingDays } ||
                expected.profileId in prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey].orEmpty()) return@edit
            // 30 look-back days, the boundary's own day (Include Today) and a later refresh day.
            require(pending.ownerEpochDays.size in 1..32 && pending.ownerEpochDays == pending.ownerEpochDays.distinct().sorted())
            val snapshot = com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeScheduled(pending.settingsSnapshotJson)
            // v5 Night begins authority may be admitted without selection when a new occurrence
            // falls back to full lookback (scope rebound); it still carries frozen source authority.
            require((snapshot.version in setOf(com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot.PROVIDER_AUTHORITY_VERSION,
                com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot.RECEIVER_PROVIDER_AUTHORITY_VERSION) ||
                pending.receiverCoverageJson != null) && snapshot.scheduledExportTarget == pending.target && snapshot.ianaTimeZone == expected.zoneId)
            val updated = entries.toMutableList()
            updated[index] = expected.copy(pendingExports = expected.pendingExports + pending)
            persist(prefs, updated.sortedBy { it.profileId })
            accepted = true
        }
        return accepted
    }

    /**
     * Records a successful same-day refresh slot so its occurrence is not re-run. Refresh
     * success is independent of the completed-day frontier: a merged run may satisfy its slot
     * while other dates still fail and stay retryable.
     */
    suspend fun recordRefreshSuccess(
        profileId: String,
        slotMillis: Long,
        expectedRecoveryGeneration: Long? = null,
    ) {
        updateIfCurrent(profileId, expectedRecoveryGeneration) { current ->
            current.copy(
                lastRefreshSuccessEpochMillis = latest(
                    current.lastRefreshSuccessEpochMillis,
                    slotMillis,
                ),
            )
        }
    }

    /**
     * Advances the occurrence frontier while replacing only the attempted residual group with the
     * exact unresolved owner-date groups. Cancellation and backoff retries share this checkpoint
     * so completed dates are not repeated and later profile edits cannot rewrite in-flight work.
     */
    suspend fun recordCancellation(
        profileId: String,
        fireAtMillis: Long?,
        attemptedPendingID: String?,
        replacements: List<ScheduledProfilePendingExport>,
        expectedRecoveryGeneration: Long? = null,
    ): Boolean = recordResiduals(
        profileId = profileId,
        fireAtMillis = fireAtMillis,
        attemptedPendingID = attemptedPendingID,
        replacements = replacements,
        expectedRecoveryGeneration = expectedRecoveryGeneration,
    )

    /** Freezes unresolved work before a WorkManager backoff retry can observe profile edits. */
    suspend fun recordRetry(
        profileId: String,
        fireAtMillis: Long?,
        attemptedPendingID: String?,
        replacements: List<ScheduledProfilePendingExport>,
        expectedRecoveryGeneration: Long? = null,
    ): Boolean = recordResiduals(
        profileId = profileId,
        fireAtMillis = fireAtMillis,
        attemptedPendingID = attemptedPendingID,
        replacements = replacements,
        expectedRecoveryGeneration = expectedRecoveryGeneration,
    )

    private suspend fun recordResiduals(
        profileId: String,
        fireAtMillis: Long?,
        attemptedPendingID: String?,
        replacements: List<ScheduledProfilePendingExport>,
        expectedRecoveryGeneration: Long?,
    ): Boolean = updateIfCurrent(profileId, expectedRecoveryGeneration) { current ->
        val retained = attemptedPendingID?.let { attemptedID ->
            current.pendingExports.filterNot { it.id == attemptedID }
        } ?: current.pendingExports
        val normalized = (retained + replacements)
            .filter { it.ownerEpochDays.isNotEmpty() }
            .distinctBy { it.id }
            .sortedWith(
                compareBy<ScheduledProfilePendingExport> { it.fireAtMillis }
                    .thenBy { it.ownerEpochDays.minOrNull() ?: Long.MAX_VALUE }
                    .thenBy { it.id },
            )
        current.copy(
            lastSuccessEpochMillis = fireAtMillis?.let { latest(current.lastSuccessEpochMillis, it) }
                ?: current.lastSuccessEpochMillis,
            pendingExports = normalized,
        )
    }

    /** Atomically writes the migrated entry plus a durable completion marker. */
    suspend fun beginLegacyMigration(entry: ScheduledProfileEntry): Boolean {
        var persisted = false
        dataStore.edit { prefs ->
            val existing = decode(prefs[Keys.ENTRIES], prefs[Keys.MINUTE_INTENT]) ?: return@edit
            if (
                existing.isNotEmpty() ||
                entry.profileId in prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey].orEmpty()
            ) {
                return@edit
            }
            persist(prefs, listOf(entry))
            prefs[Keys.LEGACY_MIGRATION_PENDING_PROFILE_ID] = entry.profileId
            persisted = true
        }
        return persisted
    }

    suspend fun pendingLegacyMigrationProfileId(): String? =
        dataStore.data.map { it[Keys.LEGACY_MIGRATION_PENDING_PROFILE_ID] }.first()

    /** Clears the marker only after legacy settings and runtime work are disabled. */
    suspend fun finishLegacyMigration(profileId: String): Boolean {
        var finished = false
        dataStore.edit { prefs ->
            if (prefs[Keys.LEGACY_MIGRATION_PENDING_PROFILE_ID] == profileId) {
                prefs.remove(Keys.LEGACY_MIGRATION_PENDING_PROFILE_ID)
                finished = true
            }
        }
        return finished
    }

    /**
     * Decodes the persisted list. A missing or blank key is the legitimate fresh-store state and
     * behaves as an empty list. Only a malformed *present* payload returns null, so write paths
     * still fail closed instead of overwriting other entries after a corrupt read.
     */
    private fun latest(first: Long?, second: Long?): Long? =
        listOfNotNull(first, second).maxOrNull()

    private fun persist(prefs: MutablePreferences, entries: List<ScheduledProfileEntry>) {
        prefs[Keys.MINUTE_INTENT] = JsonObject(entries.mapNotNull { entry ->
            entry.todayRefreshIntervalMinutes?.let { entry.profileId to JsonPrimitive(it) }
        }.toMap()).toString()
        prefs[Keys.ENTRIES] = json.encodeToString(listSerializer, entries)
    }

    private fun decode(raw: String?, archived: String? = null): List<ScheduledProfileEntry>? {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val decoded = json.decodeFromString(listSerializer, raw)
            val objects = json.parseToJsonElement(raw) as JsonArray
            val choices = archived?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }
            decoded.mapIndexed { index, original ->
                val entry = original.copy(pendingExports = original.pendingExports.map { pending ->
                    val read = runCatching {
                        com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.authority(pending.settingsSnapshotJson)
                    }
                    val authority = read.getOrNull()
                    val inconsistent = read.isFailure || authority != null && (
                        (pending.receiverPlanId != null && pending.receiverPlanId != authority.planId) ||
                            (pending.receiverCoverageJson != null && pending.receiverCoverageJson != authority.configuration) ||
                            (pending.receiverDestinationFingerprint != null && pending.receiverDestinationFingerprint != authority.fingerprint) ||
                            (pending.receiverDestinationBinding != null && pending.receiverDestinationBinding != authority.binding))
                    when {
                        // Keep the stored bytes for explicit recovery; only this entry stops running.
                        inconsistent -> pending.copy(receiverPlanId =
                            com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.QUARANTINED_PLAN_ID)
                        authority == null -> pending
                        else -> pending.copy(receiverCoverageJson = authority.configuration, receiverPlanId = authority.planId,
                            receiverDestinationBinding = authority.binding, receiverDestinationFingerprint = authority.fingerprint)
                    }
                })
                val minutes = choices?.get(entry.profileId)?.jsonPrimitive?.intOrNull
                if (objects[index].jsonObject["todayRefreshPersistenceVersion"] == null &&
                    !entry.todayRefreshEnabled && minutes in listOf(30, 60)
                ) entry.copy(todayRefreshIntervalMinutes = minutes) else entry
            }
        }.getOrElse {
            // Parser exceptions can embed the private queued snapshot. Never log their payload.
            Timber.e("Scheduled profile entries failed to decode; blocking entry writes")
            null
        }
    }
}
