package com.healthmd.presentation.clinic

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.data.clinic.ClinicConnectionCoordinator
import com.healthmd.data.clinic.ClinicFocusedMode
import com.healthmd.data.clinic.ClinicHealthPermissions
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

@HiltViewModel
class ClinicAccessViewModel @Inject constructor(
    private val manager: ClinicSponsorshipManager,
    private val settings: SettingsRepository,
    private val profiles: ExportProfileRepository,
    private val coordinator: ExportProfileCoordinator,
    private val snapshots: ScheduledProfileSnapshotFactory,
    entitlements: com.healthmd.domain.repository.EntitlementRepository,
    private val syncRequests: com.healthmd.data.clinicsync.ClinicSyncDoorbellManager,
    private val connection: ClinicConnectionCoordinator,
    entries: ScheduledProfileEntryStore,
    private val healthConnect: com.healthmd.data.health.HealthConnectManager,
    private val focusedMode: ClinicFocusedMode,
) : ViewModel() {
    val syncRequestState = syncRequests.state
    val syncRequestsAvailable: Boolean get() = syncRequests.pushAvailable
    val syncProgress = syncRequests.progress

    val status = manager.status
    val independentAccess = entitlements.personalUnlocked
    private val mutableBusy = MutableStateFlow(false)
    val busy = mutableBusy.asStateFlow()
    private val mutableError = MutableStateFlow(false)
    val error = mutableError.asStateFlow()

    /** Name of the clinic the patient just disconnected from (the Disconnected screen). */
    private val mutableDisconnected = MutableStateFlow<String?>(null)
    val disconnected = mutableDisconnected.asStateFlow()

    /** Sends have found none of the chosen data since then: usually Health Connect access is off. */
    val noDataSince = connection.noDataSince.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    val lastSent = connection.lastSent.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    /** The managed profile's next daily send, or null while paused. */
    val nextSend = combine(manager.status, entries.entries) { status, all ->
        val entry = all.firstOrNull { it.profileId == status.managedProfileId && it.isEnabled } ?: return@combine null
        ScheduledProfileOccurrenceMath.nextOccurrence(entry, System.currentTimeMillis())?.toEpochMilli()
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun refresh() = run { manager.refresh() }
    fun resumeEnrollment() = run { manager.resumeEnrollment() }
    fun disconnect() = run {
        val name = manager.status.value.clinicName
        syncRequests.disable()
        manager.disconnect()
        // The managed profile goes with the membership; local files and history stay.
        connection.reconcile(manager.status.value)
        mutableDisconnected.value = name ?: ""
    }

    fun dismissDisconnected() { mutableDisconnected.value = null }

    fun dismissEnded() = run { manager.clearEnded() }

    /**
     * Sharing on asks for consent again (bound to the current grant and policy); off pauses the
     * profile. A re-consent then asks Health Connect for any read permission the chosen types
     * need that is not granted yet ([onPermissions], S10).
     */
    fun setSharing(authorized: Boolean, onPermissions: (Set<String>) -> Unit = {}) = run {
        manager.setSharingAuthorized(authorized)
        connection.reconcile(manager.status.value)
        if (authorized) {
            missingPermissions { if (it.isNotEmpty()) onPermissions(it) }
        }
    }

    fun setSyncRequests(enabled: Boolean) {
        viewModelScope.launch {
            if (enabled) syncRequests.enable() else syncRequests.disable()
        }
    }


    /** What is sent and when. The connection coordinator re-derives the managed profile from it. */
    fun choose(types: Set<String>, sendAt: String, answering: com.healthmd.domain.billing.ClinicDataRequest? = null) {
        mutableError.value = runCatching { manager.choose(types, sendAt, answering) }.isFailure
    }

    /** Read permissions the chosen types need and Health Connect has not granted; empty when none. */
    fun missingPermissions(onResult: (Set<String>) -> Unit) {
        viewModelScope.launch {
            val needed = ClinicHealthPermissions.forTypes(manager.status.value.choice?.types.orEmpty(), healthConnect.permissionPlan())
            val granted = runCatching { healthConnect.getGrantedPermissions() }.getOrDefault(emptySet())
            onResult(if (needed.all { it in granted }) emptySet() else needed)
        }
    }

    /** Only the clinic is shown ([ClinicFocusedMode]). */
    val focused = focusedMode.isOn
    fun leaveFocusedMode() = focusedMode.leave()

    fun retrySync() { viewModelScope.launch { syncRequests.retry() } }
    fun clearSyncProgress() = syncRequests.clearProgress()

    /** v1 clinics without a signed policy: the patient's own "Use clinic destination" profile. */
    fun useDestination(uploadToken: String, onDone: () -> Unit) = run {
        val state = status.value
        val endpoint = checkNotNull(state.endpoint)
        check(manager.authorizeCached(endpoint).isAllowed)
        if (uploadToken.isNotEmpty()) manager.setUploadAuthorization("Bearer $uploadToken")
        coordinator.flushEdits()
        val existing = profiles.getProfiles().firstOrNull {
            it.target == ExportTarget.API_ENDPOINT && it.apiEndpointUrl == endpoint
        }
        val profile = existing ?: kotlin.run {
            val current = settings.getExportSettings()
            val clinicSettings = current.copy(exportTarget = ExportTarget.API_ENDPOINT,
                scheduledExportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint,
                exportMode = ExportMode.COMPATIBILITY, exportFormat = ExportFormat.JSON,
                exportFormats = setOf(ExportFormat.JSON),
                dailyNoteInjection = current.dailyNoteInjection.copy(enabled = false))
            profiles.add(state.clinicName ?: "Clinic", snapshots.captureFromCurrent(clinicSettings,
                ExportTarget.API_ENDPOINT, endpoint), ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint)
        }
        check(coordinator.activate(profile.id))
        onDone()
    }

    private fun run(action: suspend () -> Unit) {
        if (mutableBusy.value) return
        mutableBusy.value = true; mutableError.value = false
        viewModelScope.launch {
            try { action() }
            catch (error: Exception) { if (error is CancellationException) throw error; mutableError.value = true }
            finally { mutableBusy.value = false }
        }
    }
}
