package com.healthmd.presentation.export

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import android.net.Uri
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.ExportProfileOverlapDetector
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportProfileRules
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSettingsSnapshotView
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.model.resettingExportConfiguration
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import timber.log.Timber

/** One row in the export profiles management screen. */
data class ExportProfileRow(
    val profile: ExportProfile,
    val isActive: Boolean,
    val entry: ScheduledProfileEntry?,
    val snapshot: ExportSettingsSnapshotView?,
    /** Names of other profiles whose exports write the same files (same destination root
     * and matching rendered paths). Empty when there is no overlap. */
    val overlappingProfileNames: List<String> = emptyList(),
)

/**
 * Draft state for the unified full-field profile editor (creation + editing parity with the
 * iOS `ExportProfileEditorSheet`): identity, destination binding, and the editable settings
 * projection all live here until Create/Save persists them.
 */
@Serializable
data class ExportProfileEditorDraft(
    val name: String,
    val target: ExportTarget,
    /** Bound SAF tree URI for DEVICE_FOLDER targets; null follows the default folder (Settings › Vault on this device). */
    val folderUri: String? = null,
    val folderDisplayName: String? = null,
    /** Local Google Drive destination reference; authority remains in destination storage. */
    val destinationId: String? = null,
    /** Raw endpoint URL for API_ENDPOINT targets (validated on save). */
    val apiEndpointUrl: String = "",
    /** Raw gateway base URL for AGENT_DATA_GATEWAY targets (validated on save). */
    val agentDataGatewayUrl: String = "",
    val settings: ExportSettings = ExportSettings(),
) {
    /** Raw snapshots have their own required JSON/NDJSON format, independent of daily formats. */
    val hasOutputFormat: Boolean
        get() = settings.exportMode == ExportMode.RAW_SNAPSHOT || settings.outputPlan.hasOutput

    /**
     * 3.5 Reset to Defaults for this automation: its export settings return to their defaults
     * while its name, target and destination bindings (folder, Drive, endpoint, gateway) stay.
     */
    fun resettingExportConfiguration(): ExportProfileEditorDraft =
        copy(settings = settings.resettingExportConfiguration())
}

data class ExportProfilesUiState(
    val rows: List<ExportProfileRow> = emptyList(),
    val activeProfileName: String? = null,
    val detailProfileId: String? = null,
    val editingScheduleProfileId: String? = null,
    val renamingProfileId: String? = null,
    val pendingDeleteProfileId: String? = null,
    /** Profile being edited in the full-field editor; null when closed. */
    val editingProfileId: String? = null,
    /** True while the creation form (seeded from current settings) is open. */
    val creatingProfile: Boolean = false,
    /** Live device folder / settings the editor drafts resolve against (overlap preview, restore base). */
    val currentFolderUri: String? = null,
    val currentSettings: ExportSettings = ExportSettings(),
    val connectedGoogleDriveDestinationId: String? = null,
)

/** The copy a Duplicate just created: its id (to open it) and the name it was given. */
data class DuplicatedProfile(val id: String, val name: String)

/** Inputs the draft overlap preview resolves against, refreshed with the row stream. */
private data class OverlapPreviewContext(
    val identities: List<ExportProfileOverlapDetector.ProfilePathIdentity> = emptyList(),
    val currentFolderUri: String? = null,
)

/**
 * Dedicated export-profiles management surface (cross-platform parity with the iOS
 * `ExportProfilesView`): every profile at a glance with destination, schedule status,
 * formats, and metric count; detail inspection with the stable profile id used by
 * automation references; and activate / rename / duplicate / delete management.
 *
 * Activation applies the profile's frozen snapshot onto live settings through
 * [ExportProfileCoordinator] (editing-authority decision 1): the Export screen edits the
 * active profile, and edits flush back into it. The full-field editor additionally edits a
 * frozen profile in place — saving an edit to the ACTIVE profile re-applies the new snapshot
 * onto live settings and adopts the new destination binding, while a NON-active profile
 * edit never touches live state.
 */
@HiltViewModel
class ExportProfilesViewModel @Inject constructor(
    private val profileRepository: ExportProfileRepository,
    private val entryStore: ScheduledProfileEntryStore,
    private val profileScheduler: ScheduledProfileScheduler,
    private val snapshotFactory: ScheduledProfileSnapshotFactory,
    private val settingsRepository: SettingsRepository,
    private val profileCoordinator: ExportProfileCoordinator,
    private val googleDriveSelectionStore: GoogleDriveSelectionStore,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ExportProfilesUiState())

    private val duplicatedEvents = Channel<DuplicatedProfile>(Channel.BUFFERED)

    /** One event per finished Duplicate, so the source page can confirm it (snackbar + haptic). */
    val duplicated: Flow<DuplicatedProfile> = duplicatedEvents.receiveAsFlow()
    val uiState: StateFlow<ExportProfilesUiState> = _uiState.asStateFlow()

    private var overlapContext = OverlapPreviewContext()

    init {
        viewModelScope.launch {
            combine(
                profileRepository.profiles,
                profileRepository.activeProfileId,
                entryStore.entries,
                settingsRepository.exportFolderUri,
                settingsRepository.exportSettings,
            ) { profiles, activeId, entries, currentFolderUri, currentSettings ->
                val activeProfile = ExportProfileRules.active(profiles, activeId)
                val identities = ExportProfileOverlapDetector.identities(
                    profiles = profiles,
                    currentFolderUri = currentFolderUri,
                    currentSettings = currentSettings,
                )
                Triple(
                    profiles.map { profile ->
                        ExportProfileRow(
                            profile = profile,
                            isActive = profile.id == activeProfile?.id,
                            entry = entries.firstOrNull { it.profileId == profile.id },
                            snapshot = ExportProfileRules.decodeSnapshot(profile),
                            overlappingProfileNames = ExportProfileOverlapDetector
                                .overlappingProfileNames(profile.id, identities),
                        )
                    },
                    OverlapPreviewContext(identities, currentFolderUri),
                    currentSettings,
                )
            }.collect { (rows, context, currentSettings) ->
                overlapContext = context
                _uiState.update { state ->
                    state.copy(
                        rows = rows,
                        activeProfileName = rows.firstOrNull { it.isActive }?.profile?.name,
                        currentFolderUri = context.currentFolderUri,
                        currentSettings = currentSettings,
                    )
                }
            }
        }
        viewModelScope.launch {
            googleDriveSelectionStore.destinationId.collect { destinationId ->
                _uiState.update { it.copy(connectedGoogleDriveDestinationId = destinationId) }
            }
        }
        // Bootstrap migration + initial arming, matching the schedule surface.
        viewModelScope.launch { runCatching { profileScheduler.reconcile() } }
    }

    // MARK: - Creation form

    /** Opens the creation form seeded from the current live settings snapshot. */
    fun startCreation() {
        _uiState.update { it.copy(creatingProfile = true) }
    }

    fun dismissCreation() {
        _uiState.update { it.copy(creatingProfile = false) }
    }

    /**
     * Creates a profile from the creation form's draft: name, target, destination binding,
     * and a frozen snapshot captured from the draft settings. Seeds the schedule entry
     * (disabled) and activates the new profile, matching the previous instant-create behavior
     * (iOS parity).
     */
    fun createProfile(draft: ExportProfileEditorDraft) {
        viewModelScope.launch {
            runCatching {
                val current = settingsRepository.getExportSettings()
                val snapshotJson = encodeDraftSnapshot(draft)
                val profile = profileRepository.add(
                    name = draft.name.trim(),
                    settingsSnapshotJson = snapshotJson,
                    target = draft.target,
                    apiEndpointUrl = endpointBinding(draft),
                    agentDataGatewayUrl = gatewayBinding(draft),
                    folderUri = folderBinding(draft)?.first,
                    folderDisplayName = folderBinding(draft)?.second,
                    destinationId = driveBinding(draft),
                )
                // Seed the new profile's entry (disabled) so the schedule surface
                // and the row toggle have a cadence to edit immediately.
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
                profileCoordinator.activate(profile.id)
                openDetail(profile.id)
            }.onFailure { Timber.e(it, "Could not create profile") }
            _uiState.update { it.copy(creatingProfile = false) }
        }
    }

    // MARK: - Full-field editor

    fun openEditor(profileId: String?) {
        _uiState.update { it.copy(editingProfileId = profileId, detailProfileId = null) }
    }

    /**
     * Saves a full-field edit: name, target, destination bindings, and a new frozen snapshot
     * in one atomic repository update. When the edited profile is ACTIVE, the new snapshot is
     * re-applied onto live settings and the new destination binding is adopted (iOS parity);
     * editing a NON-active profile never touches live state.
     */
    fun updateProfile(profileId: String, draft: ExportProfileEditorDraft) {
        viewModelScope.launch {
            runCatching { applyEditorUpdate(profileId, draft) }
                .onFailure { Timber.e(it, "Could not update profile") }
            _uiState.update { it.copy(editingProfileId = null) }
        }
    }

    /**
     * Saves one part of a profile, as the automation pages do as they change (iOS
     * `saveSettings(for:_:)`): [change] is applied to a draft freshly restored from the STORED
     * profile, so a page never undoes another page's save with a stale copy. The write is not
     * cancelled when the page that asked for it leaves, so a final change on Back still lands.
     */
    fun saveDraft(profileId: String, change: (ExportProfileEditorDraft) -> ExportProfileEditorDraft) {
        viewModelScope.launch {
            withContext(NonCancellable) {
                runCatching {
                    val profile = profileRepository.profileById(profileId) ?: return@runCatching
                    val stored = initialEditDraft(profile, settingsRepository.getExportSettings(), isActive = isActive(profileId))
                    val updated = change(stored)
                    if (updated == stored) return@runCatching
                    if (profile.isUnboundApi && updated.target == ExportTarget.API_ENDPOINT && updated.apiEndpointUrl.isBlank()) {
                        applyUnboundUpdate(profile, updated)
                    } else {
                        applyEditorUpdate(profileId, updated)
                    }
                }.onFailure { Timber.e(it, "Could not save profile") }
            }
        }
    }

    private fun isActive(profileId: String): Boolean =
        uiState.value.rows.firstOrNull { it.isActive }?.profile?.id == profileId

    /**
     * Saves an automation page's change to an API profile whose endpoint was deleted: it stays
     * unbound ("not configured"), so its other settings can be edited or reset before a new
     * endpoint is chosen.
     */
    private suspend fun applyUnboundUpdate(profile: ExportProfile, draft: ExportProfileEditorDraft) {
        val snapshot = requireNotNull(AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)) {
            "Profile ${profile.id} has no readable settings."
        }
        val storedName = profileRepository.applyEditorUpdate(
            id = profile.id,
            rawName = draft.name.trim(),
            settingsSnapshotJson = snapshotFactory.captureUnbound(draft.settings, snapshot),
            target = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = null,
            folderUri = null,
            folderDisplayName = null,
        )
        require(storedName != null) { "Profile ${profile.id} could not be updated." }
        if (isActive(profile.id)) profileCoordinator.applyUnboundEdit(profile.id)
    }

    /** Name, target, destination bindings and a new frozen snapshot in one repository update. */
    private suspend fun applyEditorUpdate(profileId: String, draft: ExportProfileEditorDraft) {
        val snapshotJson = encodeDraftSnapshot(draft)
        val storedName = profileRepository.applyEditorUpdate(
            id = profileId,
            rawName = draft.name.trim(),
            settingsSnapshotJson = snapshotJson,
            target = draft.target,
            apiEndpointUrl = endpointBinding(draft),
            agentDataGatewayUrl = gatewayBinding(draft),
            folderUri = folderBinding(draft)?.first,
            folderDisplayName = folderBinding(draft)?.second,
            destinationId = driveBinding(draft),
        )
        require(storedName != null) { "Profile $profileId could not be updated." }
        if (isActive(profileId)) {
            // Re-activation applies the new snapshot onto live settings and
            // adopts the new folder binding (same-profile activate path).
            profileCoordinator.activate(profileId)
        }
    }

    /**
     * Live draft overlap preview: names of existing profiles whose exports would write the
     * same files as the draft's target, folder binding, and settings. While editing a
     * profile its own stored identity is excluded so an unchanged draft never flags itself.
     */
    fun draftOverlapPreview(
        editingProfileId: String?,
        target: ExportTarget,
        folderUri: String?,
        settings: ExportSettings,
    ): List<String> {
        val context = overlapContext
        val identities = if (editingProfileId == null) {
            context.identities
        } else {
            context.identities.filter { it.profileId != editingProfileId }
        }
        return ExportProfileOverlapDetector.overlapPreviewNames(
            identities = identities,
            currentFolderUri = context.currentFolderUri,
            candidateTarget = target,
            candidateFolderUri = folderUri,
            candidateSettings = settings,
        )
    }

    // MARK: - Existing management actions

    /** Applies the profile onto live settings and makes it the active editing surface. */
    fun activate(profileId: String) {
        viewModelScope.launch {
            runCatching { profileCoordinator.activate(profileId) }
                .onFailure { Timber.e(it, "Could not activate profile") }
        }
    }

    private var runNowActivation: kotlinx.coroutines.Job? = null

    /**
     * Run now: switches to [profileId] and calls [onReady] only once it owns live settings, so
     * Export now never opens on the previous automation's settings mid-switch. A repeat tap while
     * a switch is in flight is ignored; a switch that fails closed or throws calls [onFailed].
     */
    fun activateForRun(profileId: String, onReady: () -> Unit, onFailed: () -> Unit) {
        if (runNowActivation?.isActive == true) return
        runNowActivation = viewModelScope.launch {
            val activated = try {
                profileCoordinator.activate(profileId)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Timber.e(error, "Could not activate profile for Run now")
                false
            }
            if (activated) onReady() else onFailed()
        }
    }

    fun openDetail(profileId: String?) {
        _uiState.update { it.copy(detailProfileId = profileId) }
    }

    fun openScheduleEditor(profileId: String?) {
        _uiState.update { it.copy(editingScheduleProfileId = profileId) }
    }

    fun startRename(profileId: String?) {
        _uiState.update { it.copy(renamingProfileId = profileId) }
    }

    fun askDelete(profileId: String?) {
        _uiState.update { it.copy(pendingDeleteProfileId = profileId) }
    }

    /** Rename with trim + unique suffixing; invalid names are rejected by the repository. */
    fun rename(profileId: String, rawName: String) {
        viewModelScope.launch {
            runCatching { profileRepository.rename(profileId, rawName) }
                .onFailure { Timber.e(it, "Could not rename profile") }
            _uiState.update { it.copy(renamingProfileId = null) }
        }
    }

    /** Duplicates a profile (frozen snapshot, target, endpoint, folder binding) under a unique name. */
    fun duplicate(profileId: String) {
        viewModelScope.launch {
            runCatching {
                val source = profileRepository.profileById(profileId) ?: return@launch
                val copy = profileRepository.add(
                    name = source.name,
                    settingsSnapshotJson = source.settingsSnapshotJson,
                    target = source.target,
                    apiEndpointUrl = source.apiEndpointUrl,
                    agentDataGatewayUrl = source.agentDataGatewayUrl,
                    folderUri = source.folderUri,
                    folderDisplayName = source.folderDisplayName,
                    destinationId = source.destinationId,
                    // A blocked imported source must not become executable merely by duplication.
                    derivedFromProfileId = source.id,
                )
                openDetail(copy.id)
                duplicatedEvents.trySend(DuplicatedProfile(id = copy.id, name = copy.name))
            }.onFailure { Timber.e(it, "Could not duplicate profile") }
        }
    }

    /**
     * Binds a profile to a newly picked SAF folder (persistable grant already taken by the UI).
     * When the profile is active the live device folder follows the binding so manual exports
     * write to it immediately.
     */
    fun bindProfileFolder(profileId: String, uri: Uri, displayName: String?) {
        viewModelScope.launch {
            runCatching {
                if (uiState.value.rows.firstOrNull { it.isActive }?.profile?.id == profileId) {
                    profileCoordinator.folderWasSelected(uri.toString(), displayName)
                } else {
                    profileRepository.bindFolder(profileId, uri.toString(), displayName)
                }
            }.onFailure { Timber.e(it, "Could not bind profile folder") }
        }
    }

    /** Deletes a profile and its schedule entry; the last remaining profile is never deleted. */
    fun delete(profileId: String) {
        viewModelScope.launch {
            runCatching {
                // Atomic order matters: the last-profile guard can refuse the profile
                // deletion, and then its scheduled entry must survive too.
                val deleted = profileCoordinator.delete(profileId)
                if (deleted || profileRepository.profileById(profileId) == null) {
                    // Keep the id long enough to remove alarms and both unique WorkManager chains;
                    // reconcile cannot discover runtime artifacts after the entry row is gone.
                    profileScheduler.removeEntry(profileId)
                }
                profileScheduler.reconcile()
            }.onFailure { Timber.e(it, "Could not delete profile") }
            _uiState.update {
                it.copy(pendingDeleteProfileId = null, detailProfileId = null)
            }
        }
    }

    /** Saves a schedule; not cancelled when the autosaving Schedule page that asked for it leaves. */
    fun saveEntry(entry: ScheduledProfileEntry) {
        viewModelScope.launch {
            withContext(NonCancellable) {
                runCatching {
                    entryStore.upsert(entry)
                    profileScheduler.reconcile()
                }.onFailure { Timber.e(it, "Could not save schedule entry") }
            }
            _uiState.update { it.copy(editingScheduleProfileId = null) }
        }
    }

    // MARK: - Draft helpers

    /** Endpoint URL persisted for API targets; null keeps the profile unbound for folders. */
    private fun endpointBinding(draft: ExportProfileEditorDraft): String? = when (draft.target) {
        ExportTarget.API_ENDPOINT -> APIExportEndpoint.normalizedOrNull(draft.apiEndpointUrl)
            ?: throw IllegalArgumentException("API target requires a configured endpoint URL.")
        ExportTarget.DEVICE_FOLDER, ExportTarget.GOOGLE_DRIVE -> null
        ExportTarget.AGENT_DATA_GATEWAY -> null
    }

    /** Gateway base URL persisted for gateway targets; null for other destinations. */
    private fun gatewayBinding(draft: ExportProfileEditorDraft): String? = when (draft.target) {
        ExportTarget.AGENT_DATA_GATEWAY -> AgentDataGatewayEndpoint.normalizedOrNull(draft.agentDataGatewayUrl)
            ?: throw IllegalArgumentException("Agent Data gateway target requires a configured gateway URL.")
        ExportTarget.DEVICE_FOLDER, ExportTarget.GOOGLE_DRIVE -> null
        ExportTarget.API_ENDPOINT -> null
    }

    /** Folder binding persisted for folder targets; null for API targets. */
    private fun folderBinding(draft: ExportProfileEditorDraft): Pair<String?, String?>? =
        when (draft.target) {
            ExportTarget.DEVICE_FOLDER -> draft.folderUri to draft.folderDisplayName
            ExportTarget.API_ENDPOINT, ExportTarget.GOOGLE_DRIVE, ExportTarget.AGENT_DATA_GATEWAY -> null
        }

    private fun driveBinding(draft: ExportProfileEditorDraft): String? = when (draft.target) {
        ExportTarget.GOOGLE_DRIVE -> draft.destinationId?.takeIf(String::isNotBlank)
            ?: throw IllegalArgumentException("Google Drive target requires a local destination.")
        ExportTarget.DEVICE_FOLDER, ExportTarget.API_ENDPOINT, ExportTarget.AGENT_DATA_GATEWAY -> null
    }

    /**
     * Freezes the draft's editable settings into a canonical snapshot scoped to the chosen
     * target and endpoint. Capture also freezes the currently planned engine authority, matching
     * every other profile creation path; a null frozen pin remains reserved for explicit legacy.
     */
    private suspend fun encodeDraftSnapshot(draft: ExportProfileEditorDraft): String {
        val scoped = draft.settings.copy(
            exportTarget = draft.target,
            scheduledExportTarget = draft.target,
            apiEndpointUrl = when (draft.target) {
                ExportTarget.API_ENDPOINT -> endpointBinding(draft)
                    ?: throw IllegalArgumentException("API target requires a configured endpoint URL.")
                ExportTarget.DEVICE_FOLDER, ExportTarget.GOOGLE_DRIVE -> draft.settings.apiEndpointUrl
                ExportTarget.AGENT_DATA_GATEWAY -> ""
            },
            agentDataGatewayUrl = when (draft.target) {
                ExportTarget.AGENT_DATA_GATEWAY -> gatewayBinding(draft)
                    ?: throw IllegalArgumentException("Agent Data gateway target requires a configured gateway URL.")
                else -> ""
            },
        )
        return snapshotFactory.captureFromCurrent(
            current = scoped,
            target = draft.target,
            apiEndpointUrl = scoped.apiEndpointUrl.takeIf {
                draft.target == ExportTarget.API_ENDPOINT
            },
            agentDataGatewayUrl = scoped.agentDataGatewayUrl.takeIf {
                draft.target == ExportTarget.AGENT_DATA_GATEWAY
            },
        )
    }

    companion object {
        /**
         * Prefill suggestion for the creation form: "Profile", then "Profile 2", "Profile 3", …
         * skipping names already taken (case-insensitive).
         */
        fun suggestedProfileName(profiles: List<ExportProfile>): String =
            ExportProfileRules.uniquifyName("Profile", profiles)

        /**
         * Creation-form seed: name suggestion, the live target, the active profile's
         * destination binding, and the current live settings the form starts from.
         */
        fun initialCreationDraft(
            rows: List<ExportProfileRow>,
            currentSettings: ExportSettings,
            connectedGoogleDriveDestinationId: String? = null,
        ): ExportProfileEditorDraft {
            val profiles = rows.map { it.profile }
            val active = rows.firstOrNull { it.isActive }?.profile
            return ExportProfileEditorDraft(
                name = suggestedProfileName(profiles),
                target = currentSettings.scheduledExportTarget,
                folderUri = active?.folderUri,
                folderDisplayName = active?.folderDisplayName,
                destinationId = active?.destinationId ?: connectedGoogleDriveDestinationId,
                apiEndpointUrl = active?.apiEndpointUrl?.takeIf { it.isNotBlank() }
                    ?: currentSettings.apiEndpointUrl,
                agentDataGatewayUrl = active?.agentDataGatewayUrl?.takeIf { it.isNotBlank() }
                    ?: currentSettings.agentDataGatewayUrl,
                settings = currentSettings,
            )
        }

        /**
         * Editor seed: the profile's frozen snapshot restored onto current plumbing (the
         * same restore path activation uses); a corrupt or mismatched snapshot falls back
         * to current live settings so the editor still opens. An API profile without an endpoint
         * shows its own frozen settings; when it is active, live settings are its latest edits.
         */
        fun initialEditDraft(
            profile: ExportProfile,
            currentSettings: ExportSettings,
            connectedGoogleDriveDestinationId: String? = null,
            isActive: Boolean = false,
        ): ExportProfileEditorDraft {
            val withProfileDestinations = currentSettings.copy(
                apiEndpointUrl = profile.apiEndpointUrl ?: currentSettings.apiEndpointUrl,
                agentDataGatewayUrl = profile.agentDataGatewayUrl ?: currentSettings.agentDataGatewayUrl,
            )
            val restored = AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)
                ?.let { snapshot ->
                    runCatching {
                        if (profile.isUnboundApi && !isActive) {
                            snapshot.restoreForEditing(withProfileDestinations)
                        } else {
                            snapshot.restoreOnto(withProfileDestinations)
                        }
                    }.getOrNull()
                }
                ?: currentSettings
            return ExportProfileEditorDraft(
                name = profile.name,
                target = profile.target,
                folderUri = profile.folderUri,
                folderDisplayName = profile.folderDisplayName,
                destinationId = profile.destinationId ?: connectedGoogleDriveDestinationId,
                // An API automation whose saved endpoint was deleted is unbound: show it as not
                // configured rather than pre-selecting whatever endpoint the live settings use.
                apiEndpointUrl = profile.apiEndpointUrl
                    ?: if (profile.target == ExportTarget.API_ENDPOINT) "" else currentSettings.apiEndpointUrl,
                agentDataGatewayUrl = profile.agentDataGatewayUrl ?: currentSettings.agentDataGatewayUrl,
                settings = restored,
            )
        }
    }
}
