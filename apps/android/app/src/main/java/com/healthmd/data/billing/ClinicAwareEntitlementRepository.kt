package com.healthmd.data.billing

import com.healthmd.domain.billing.ClinicDataType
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
 * (fix spec S1). The 14-day grace period after a clinic ends access is clinic-paid access for the
 * patient's own destinations, never the clinic's (S7).
 */
class ClinicAwareEntitlementRepository(
    private val personal: EntitlementRepository,
    private val clinic: ClinicSponsorshipManager,
    private val clock: () -> Long = System::currentTimeMillis,
) : EntitlementRepository by personal {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    // The manager republishes status every 30 s, so a grace period that runs out is noticed.
    override val canEnterApp = combine(personal.isUnlocked, clinic.status) { unlocked, sponsorship ->
        unlocked || sponsorship.clinicPaidAccessAt(clock())
    }.stateIn(scope, SharingStarted.Eagerly, personal.isUnlocked.value)

    private fun graceActive(status: ClinicSponsorshipStatus = clinic.status.value) = status.grace?.activeAt(clock()) == true

    override val personalUnlocked: StateFlow<Boolean> get() = personal.isUnlocked

    override val isUnlocked: StateFlow<Boolean> = combine(personal.isUnlocked, clinic.status) { unlocked, sponsorship ->
        unlocked || graceActive(sponsorship)
    }.stateIn(scope, SharingStarted.Eagerly, personal.isUnlocked.value || graceActive())

    override suspend fun verifyAccess(): Boolean = personal.verifyAccess() || graceActive()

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

    override fun clinicPolicyTypes(endpoint: String?): Set<ClinicDataType>? {
        val status = clinic.status.value
        if (!isClinicBound(null, endpoint)) return null
        // A revision-2 clinic without a verified policy sends nothing; an empty set says so.
        if (status.policy == null) return if (status.policyIssued) emptySet() else null
        return status.effectiveTypes.toSet()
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
