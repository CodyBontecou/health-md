package com.healthmd.presentation.schedule

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.data.scheduler.ProfileRunOverlapPolicy
import com.healthmd.data.scheduler.ProfileRunOverlapPolicyStore
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.scheduler.incremental.IncrementalRunSummary
import com.healthmd.data.scheduler.incremental.IncrementalScheduledExportStore
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.util.runCatchingCancellable
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import timber.log.Timber

/** One row in the profile-schedules section. */
data class ProfileScheduleRow(
    val profile: ExportProfile,
    val entry: ScheduledProfileEntry?,
)

data class ProfileSchedulesUiState(
    val rows: List<ProfileScheduleRow> = emptyList(),
    val editingProfileId: String? = null,
    val discardingRecoveryProfileId: String? = null,
    val recoveryDiscardFailed: Boolean = false,
    /** Whether Alarms & reminders (SCHEDULE_EXACT_ALARM) lets schedules fire on time. */
    val exactTimingAvailable: Boolean = true,
    val requiresHealthConnectBackgroundAccess: Boolean = false,
    /** Non-default Queue/Skip choices by profile id. */
    val overlapPolicies: Map<String, ProfileRunOverlapPolicy> = emptyMap(),
) {
    fun overlapPolicy(profileId: String): ProfileRunOverlapPolicy =
        overlapPolicies[profileId] ?: ProfileRunOverlapPolicy.DEFAULT
}

/** The Schedule page's Last run line (iOS `incrementalStatusText`). */
data class IncrementalRunStatus(val lastRun: IncrementalRunSummary?, val nextRunIsFull: Boolean)

/**
 * Phase-6 QA slice: per-profile schedule management on the Schedule screen. Profile creation
 * duplicates current settings (captured through the frozen snapshot factory); edits go through
 * [ScheduledProfileEntryStore] and every mutation re-arms alarms via [ScheduledProfileScheduler].
 */
@HiltViewModel
class ProfileSchedulesViewModel @Inject constructor(
    private val profileRepository: ExportProfileRepository,
    private val entryStore: ScheduledProfileEntryStore,
    private val profileScheduler: ScheduledProfileScheduler,
    private val snapshotFactory: ScheduledProfileSnapshotFactory,
    private val settingsRepository: SettingsRepository,
    private val profileCoordinator: ExportProfileCoordinator,
    private val overlapPolicyStore: ProfileRunOverlapPolicyStore,
    private val incrementalStore: IncrementalScheduledExportStore,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ProfileSchedulesUiState())
    val uiState: StateFlow<ProfileSchedulesUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            combine(
                profileRepository.profiles,
                profileRepository.activeProfileId,
                entryStore.entries,
            ) { profiles, _, entries ->
                profiles.map { profile ->
                    ProfileScheduleRow(profile, entries.firstOrNull { it.profileId == profile.id })
                }
            }.collect { rows ->
                _uiState.update { state ->
                    state.copy(rows = rows)
                }
            }
        }
        viewModelScope.launch {
            combine(
                settingsRepository.selectedHealthProviderId,
                settingsRepository.connectedHealthProviderIds,
            ) { selectedProviderId, connectedProviderIds ->
                requiresHealthConnectBackgroundAccess(selectedProviderId, connectedProviderIds)
            }.collect { required ->
                _uiState.update { it.copy(requiresHealthConnectBackgroundAccess = required) }
            }
        }
        viewModelScope.launch {
            overlapPolicyStore.policies.collect { policies ->
                _uiState.update { it.copy(overlapPolicies = policies) }
            }
        }
        refreshSchedulingState()
        // Bootstrap migration + initial arming.
        viewModelScope.launch { runCatching { profileScheduler.reconcile() } }
    }

    /** Re-reads exact-alarm access; called on resume after the user returns from settings. */
    fun refreshSchedulingState() {
        _uiState.update { it.copy(exactTimingAvailable = profileScheduler.canScheduleExactAlarms()) }
    }

    /** Creates a profile duplicating current settings, bound to the current target/endpoint. */
    fun addProfileFromCurrentSettings() {
        viewModelScope.launch {
            runCatching {
                val current: ExportSettings = settingsRepository.getExportSettings()
                val profile = profileRepository.add(
                    name = defaultProfileName(),
                    settingsSnapshotJson = snapshotFactory.captureFromCurrent(
                        current = current,
                        target = current.scheduledExportTarget,
                        apiEndpointUrl = current.apiEndpointUrl.takeIf { it.isNotBlank() },
                    ),
                    target = current.scheduledExportTarget,
                    apiEndpointUrl = current.apiEndpointUrl.takeIf { it.isNotBlank() },
                )
                // Seed the new profile's entry from the legacy preferred time.
                entryStore.upsert(
                    ScheduledProfileEntry(
                        profileId = profile.id,
                        isEnabled = false,
                        anchorEpochDay = java.time.LocalDate.now().toEpochDay(),
                        hour = current.scheduleHour.coerceIn(0, 23),
                        minute = current.scheduleMinute.coerceIn(0, 59),
                        cadenceUnit = ScheduledProfileCadenceUnit.DAY,
                        lookbackDays = 1,
                        zoneId = java.time.ZoneId.systemDefault().id,
                    ),
                )
                // This creation flow activates the new profile so the user edits it immediately;
                // the separate management Duplicate action intentionally remains non-active.
                profileCoordinator.activate(profile.id)
            }.onFailure { Timber.e(it, "Could not create profile") }
        }
    }

    fun setEnabled(profileId: String, enabled: Boolean) {
        viewModelScope.launch {
            val existing = entryStore.entry(profileId)
            if (existing == null) {
                val settings = settingsRepository.getExportSettings()
                entryStore.upsert(
                    ScheduledProfileEntry(
                        profileId = profileId,
                        isEnabled = enabled,
                        anchorEpochDay = java.time.LocalDate.now().toEpochDay(),
                        hour = settings.scheduleHour.coerceIn(0, 23),
                        minute = settings.scheduleMinute.coerceIn(0, 59),
                        cadenceUnit = ScheduledProfileCadenceUnit.DAY,
                        lookbackDays = 1,
                        zoneId = java.time.ZoneId.systemDefault().id,
                    ),
                )
            } else {
                entryStore.update(profileId) { it.copy(isEnabled = enabled) }
            }
            profileScheduler.reconcile()
        }
    }

    /** Applies from the next occurrence that comes due; work already queued keeps its place. */
    fun setOverlapPolicy(profileId: String, policy: ProfileRunOverlapPolicy) {
        viewModelScope.launch { overlapPolicyStore.setPolicy(profileId, policy) }
    }

    /** What the profile's last changed-days run did, and whether the next one exports every day. */
    fun incrementalStatus(profileId: String): Flow<IncrementalRunStatus> = incrementalStore.revision
        .map { incrementalStore.record(profileId) }
        .map { IncrementalRunStatus(it.lastSummary, nextRunIsFull = it.committed == null) }

    /** "Re-export everything": the next scheduled run rewrites the whole look-back window. */
    fun reexportEverything(profileId: String) {
        viewModelScope.launch {
            runCatchingCancellable { incrementalStore.reset(profileId) }
                .onFailure { Timber.e(it, "Could not clear the incremental export state") }
        }
    }

    fun saveEntry(entry: ScheduledProfileEntry) {
        viewModelScope.launch {
            entryStore.upsert(entry)
            profileScheduler.reconcile()
            _uiState.update { it.copy(editingProfileId = null) }
        }
    }

    fun discardPendingRecovery(profileId: String) {
        if (_uiState.value.discardingRecoveryProfileId != null) return
        _uiState.update {
            it.copy(discardingRecoveryProfileId = profileId, recoveryDiscardFailed = false)
        }
        viewModelScope.launch {
            val discarded = runCatchingCancellable {
                profileScheduler.discardPendingRecovery(profileId)
            }.onFailure { Timber.e(it, "Could not discard profile scheduled recovery") }
                .getOrDefault(false)
            _uiState.update {
                it.copy(discardingRecoveryProfileId = null, recoveryDiscardFailed = !discarded)
            }
        }
    }

    fun openEditor(profileId: String?) {
        _uiState.update { it.copy(editingProfileId = profileId) }
    }

    fun deleteProfile(profileId: String) {
        viewModelScope.launch {
            runCatching {
                // Atomic order matters: the last-profile guard can refuse the profile
                // deletion, and then its scheduled entry must survive too.
                val deleted = profileCoordinator.delete(profileId)
                if (deleted || profileRepository.profileById(profileId) == null) {
                    profileScheduler.removeEntry(profileId)
                }
                profileScheduler.reconcile()
            }.onFailure { Timber.e(it, "Could not delete profile") }
        }
    }

    private suspend fun defaultProfileName(): String {
        val count = profileRepository.getProfiles().size
        return if (count == 0) "Default" else "Profile ${count + 1}"
    }
}
