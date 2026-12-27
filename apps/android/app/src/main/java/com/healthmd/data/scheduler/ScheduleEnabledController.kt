package com.healthmd.data.scheduler

import com.healthmd.automation.resolveAutomationProfileReference
import com.healthmd.data.drive.GoogleDriveConfiguration
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.billing.ClinicExportAuthorization
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.ExportProfileResolution
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.first

/** Outcome of an automation request to turn a scheduled export on or off. */
sealed interface ScheduleEnabledResult {
    /** [enabled] is the schedule's state afterwards; [changed] is false when it already matched. */
    data class Applied(val enabled: Boolean, val changed: Boolean) : ScheduleEnabledResult

    /** Nothing was changed. [reason] is a locale-invariant protocol code. */
    data class Rejected(val reason: String) : ScheduleEnabledResult
}

/**
 * Automation counterpart of the Schedule/Automations enable switches (iOS
 * `SetScheduledExportEnabledIntent`). It applies the same guards and the same persistence and
 * scheduler calls as the in-app switch: configuration protection rejects the change, enabling
 * needs paid access and a ready destination, and WorkManager/exact alarms are re-registered on
 * enable or cancelled on disable. Disabling never discards pending recovery, as in the UI.
 */
@Singleton
class ScheduleEnabledController @Inject constructor(
    private val settingsRepository: SettingsRepository,
    private val profileRepository: ExportProfileRepository,
    private val entryStore: ScheduledProfileEntryStore,
    private val profileScheduler: ScheduledProfileScheduler,
    private val exportScheduler: ExportScheduler,
    private val entitlementRepository: EntitlementRepository,
    private val distributionPolicy: DistributionPolicy,
    private val googleDriveSelectionStore: GoogleDriveSelectionStore,
) {
    suspend fun setEnabled(enabled: Boolean, profileReference: String?): ScheduleEnabledResult {
        if (settingsRepository.preventAccidentalChanges.first()) {
            return ScheduleEnabledResult.Rejected(REASON_CONFIGURATION_LOCKED)
        }
        if (profileRepository.hasOpaqueProfiles()) {
            return ScheduleEnabledResult.Rejected(REASON_PROFILE_UNAVAILABLE)
        }
        val reference = profileReference?.trim().orEmpty()
        val profiles = profileRepository.getProfiles()
        if (reference.isNotEmpty()) {
            if (profiles.isEmpty()) {
                return ScheduleEnabledResult.Rejected("$REASON_PROFILE_NOT_FOUND:$reference")
            }
            return when (val resolution = resolveAutomationProfileReference(profiles, reference)) {
                is ExportProfileResolution.Resolved -> setProfileEnabled(resolution.profile.id, enabled)
                else -> ScheduleEnabledResult.Rejected("$REASON_PROFILE_NOT_FOUND:$reference")
            }
        }
        if (profiles.isEmpty()) return setLegacyEnabled(enabled)
        val active = profileRepository.getActiveProfile()
            ?: return ScheduleEnabledResult.Rejected(REASON_NOT_CONFIGURED)
        return setProfileEnabled(active.id, enabled)
    }

    private suspend fun setProfileEnabled(profileId: String, enabled: Boolean): ScheduleEnabledResult {
        val entry = entryStore.entry(profileId)
            ?: return ScheduleEnabledResult.Rejected(REASON_NOT_CONFIGURED)
        if (entry.isEnabled == enabled) return ScheduleEnabledResult.Applied(enabled, changed = false)
        if (enabled && profileRepository.isSharedSetupV2Blocked(profileId)) {
            return ScheduleEnabledResult.Rejected(REASON_PROFILE_REBIND_REQUIRED)
        }
        // The clinic lock holds below the UI (fix spec S8): the managed clinic profile, or any
        // profile aimed at the clinic endpoint, turns on only with the clinic's grant, consent
        // and sharing. Turning it off is always allowed.
        if (enabled) {
            val endpoint = profileRepository.getProfiles().firstOrNull { it.id == profileId }
                ?.takeIf { it.target == ExportTarget.API_ENDPOINT }?.apiEndpointUrl
            if (entitlementRepository.isClinicBound(profileId, endpoint) &&
                !entitlementRepository.verifyClinicBoundSend(endpoint, refresh = false)) {
                return ScheduleEnabledResult.Rejected(REASON_CLINIC_SHARING_REQUIRED)
            }
        }
        // Same calls as ProfileSchedulesViewModel.setEnabled; reconcile arms or cancels runtime.
        if (!entryStore.update(profileId) { it.copy(isEnabled = enabled) }) {
            return ScheduleEnabledResult.Rejected(REASON_NOT_CONFIGURED)
        }
        profileScheduler.reconcile()
        return ScheduleEnabledResult.Applied(enabled, changed = true)
    }

    private suspend fun setLegacyEnabled(enabled: Boolean): ScheduleEnabledResult {
        val settings = settingsRepository.getExportSettings()
        val purchased = distributionPolicy.fullAccessIncluded ||
            settingsRepository.isPurchased.first() ||
            entitlementRepository.isUnlocked.value
        val sponsoredEndpoint = entitlementRepository.sponsoredEndpoint.value
        val clinicAllowed = settings.scheduledExportTarget == ExportTarget.API_ENDPOINT &&
            settings.exportMode == ExportMode.COMPATIBILITY &&
            sponsoredEndpoint != null &&
            ClinicExportAuthorization.canonicalClinicEndpoint(settings.apiEndpointUrl) ==
            ClinicExportAuthorization.canonicalClinicEndpoint(sponsoredEndpoint)
        // A legacy schedule aimed at the clinic endpoint follows the clinic only (S1/S8).
        val clinicBound = settings.scheduledExportTarget == ExportTarget.API_ENDPOINT &&
            entitlementRepository.isClinicBound(null, settings.apiEndpointUrl)
        if (enabled && clinicBound && !entitlementRepository.verifyClinicBoundSend(settings.apiEndpointUrl, refresh = false)) {
            return ScheduleEnabledResult.Rejected(REASON_CLINIC_SHARING_REQUIRED)
        }
        // The UI shows the switch off unless access is held, whatever the stored flag says.
        val effectivelyEnabled = settings.scheduleEnabled && (purchased || clinicAllowed)
        if (enabled) {
            if (effectivelyEnabled) {
                return ScheduleEnabledResult.Applied(enabled = true, changed = false)
            }
            if (!purchased && !clinicAllowed) {
                return ScheduleEnabledResult.Rejected(REASON_UPGRADE_REQUIRED)
            }
            if (!destinationReady(settings.scheduledExportTarget, settings.apiEndpointUrl, settings.agentDataGatewayUrl)) {
                return ScheduleEnabledResult.Rejected(REASON_DESTINATION_NOT_CONFIGURED)
            }
        } else if (!settings.scheduleEnabled) {
            return ScheduleEnabledResult.Applied(enabled = false, changed = false)
        }
        // Same persistence and scheduler calls as ScheduleViewModel.persistAndRescheduleIfNeeded.
        settingsRepository.updateExportSettingsAtomically { it.copy(scheduleEnabled = enabled) }
        if (enabled) {
            runCatching { exportScheduler.reconcile() }
        } else {
            exportScheduler.cancel()
        }
        return ScheduleEnabledResult.Applied(enabled, changed = effectivelyEnabled != enabled)
    }

    private suspend fun destinationReady(
        target: ExportTarget,
        apiEndpointUrl: String,
        gatewayUrl: String,
    ): Boolean = when (target) {
        ExportTarget.DEVICE_FOLDER -> !settingsRepository.exportFolderUri.first().isNullOrBlank()
        ExportTarget.API_ENDPOINT -> APIExportEndpoint.isConfigured(apiEndpointUrl)
        ExportTarget.GOOGLE_DRIVE ->
            googleDriveSelectionStore.get() != null && GoogleDriveConfiguration.isConfigured()
        ExportTarget.AGENT_DATA_GATEWAY -> AgentDataGatewayEndpoint.isConfigured(gatewayUrl)
        // myself.md belongs to one automation (ExportScheduler): the app-wide schedule can't target it.
        ExportTarget.MYSELF_MD -> false
    }

    companion object {
        const val REASON_CONFIGURATION_LOCKED = "configuration_locked"
        const val REASON_PROFILE_NOT_FOUND = "profile_not_found"
        const val REASON_PROFILE_UNAVAILABLE = "profile_unavailable"
        const val REASON_PROFILE_REBIND_REQUIRED = "profile_rebind_required"
        const val REASON_NOT_CONFIGURED = "schedule_not_configured"
        const val REASON_UPGRADE_REQUIRED = "upgrade_required"
        const val REASON_DESTINATION_NOT_CONFIGURED = "destination_not_configured"
        const val REASON_CLINIC_SHARING_REQUIRED = "clinic_sharing_required"
    }
}
