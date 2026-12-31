package com.healthmd.data.billing

import com.healthmd.domain.billing.ClinicExportAuthorization
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.EntitlementRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn

/**
 * Personal access plus the clinic. Clinic-bound sends (the managed profile, or the clinic grant's
 * endpoint) are admitted only by the clinic's grant, consent and sharing, never by a purchase
 * (fix spec S1). A sponsorship pays only for sending to the clinic: it never unlocks the patient's
 * own exports, neither while active nor in the 14 days after the clinic ends it, which are a
 * wording-only notice (owner decision 2026-12-27, reversing S7). Paid access is [personal]'s alone.
 */
class ClinicAwareEntitlementRepository(
    private val personal: EntitlementRepository,
    private val clinic: ClinicSponsorshipManager,
) : EntitlementRepository by personal {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    override val canEnterApp = combine(personal.isUnlocked, clinic.status) { unlocked, sponsorship ->
        unlocked || sponsorship.active
    }.stateIn(scope, SharingStarted.Eagerly, personal.isUnlocked.value)

    override val personalUnlocked: StateFlow<Boolean> get() = personal.isUnlocked

    override val sponsoredEndpoint = clinic.status.map {
        it.endpoint.takeIf { _ -> it.active && it.sharingAuthorized }
    }.stateIn(scope, SharingStarted.Eagerly, null)

    override fun isClinicBound(profileId: String?, endpoint: String?): Boolean {
        val status = clinic.status.value
        if (profileId != null && profileId == status.managedProfileId) return true
        val requested = endpoint?.let(ClinicExportAuthorization::canonicalClinicEndpoint) ?: return false
        return listOfNotNull(status.clinicEndpoint, status.endpoint)
            .any { ClinicExportAuthorization.canonicalClinicEndpoint(it) == requested }
    }

    override suspend fun verifyClinicBoundSend(endpoint: String?, refresh: Boolean): Boolean =
        clinic.authorizeClinicBoundSend(endpoint, refresh)

    override fun clinicGrantLapsed(): Boolean = clinic.status.value.grantLapsed

    override fun clinicChosenTypes(endpoint: String?): Set<String>? {
        val status = clinic.status.value
        if (!isClinicBound(null, endpoint)) return null
        // A revision-2 clinic without a verified policy sends nothing; an empty set says so.
        if (status.policy == null) return if (status.policyIssued) emptySet() else null
        return status.choice?.types.orEmpty().toSet()
    }

    override suspend fun verifyExportAccess(target: ExportTarget, endpoint: String?): Boolean {
        if (target == ExportTarget.API_ENDPOINT && isClinicBound(null, endpoint)) return verifyClinicBoundSend(endpoint)
        if (verifyAccess()) return true
        if (target != ExportTarget.API_ENDPOINT || endpoint == null) return false
        clinic.refresh()
        return clinic.authorizeCached(endpoint).isAllowed
    }

    override suspend fun clinicUploadAuthorization(endpoint: String): String? = clinic.uploadAuthorization(endpoint)
}
