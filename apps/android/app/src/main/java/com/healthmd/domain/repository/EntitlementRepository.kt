package com.healthmd.domain.repository

import kotlinx.coroutines.flow.StateFlow

/** Channel-neutral full-access entitlement used by exports, scheduling, automation, and Direct CLI. */
interface EntitlementRepository {
    val isUnlocked: StateFlow<Boolean>

    /** The person's own purchase or included access only; never clinic-paid (plan cards, purchase UI). */
    val personalUnlocked: StateFlow<Boolean> get() = isUnlocked

    /** App navigation can be sponsored without granting arbitrary export access. */
    val canEnterApp: StateFlow<Boolean> get() = isUnlocked
    val sponsoredEndpoint: StateFlow<String?> get() = NO_CLINIC_ENDPOINT
    suspend fun clinicUploadAuthorization(endpoint: String): String? = null

    /**
     * Whether a send is clinic-bound (fix spec S1): the clinic-managed profile, or an endpoint that
     * matches the clinic grant's endpoint (normalized scheme, host, port and path), also while the
     * grant has expired. Such a send never falls back to personal access.
     */
    fun isClinicBound(profileId: String?, endpoint: String?): Boolean = false

    /**
     * A clinic-bound send needs an active verified grant, recorded consent and sharing on,
     * whatever the person has purchased. Renews the grant first unless [refresh] is false.
     */
    suspend fun verifyClinicBoundSend(endpoint: String?, refresh: Boolean = true): Boolean = false

    /**
     * The patient is still a member, but the clinic's grant has run out (phone off or offline for
     * days). Sends wait for the next renewal; nothing was revoked.
     */
    fun clinicGrantLapsed(): Boolean = false

    /**
     * The data types the patient chose for a clinic-bound send to [endpoint] (contract ids, S4), or
     * null when there is no revision-2 clinic to limit it for.
     */
    fun clinicChosenTypes(endpoint: String?): Set<String>? = null

    /** Call with the frozen destination. Clinic-bound endpoints never use personal access. */
    suspend fun verifyExportAccess(target: com.healthmd.domain.model.ExportTarget, endpoint: String?): Boolean = verifyAccess()

    /** Only permanent access may be persisted as the legacy isPurchased flag. */
    val isPermanentlyUnlocked: StateFlow<Boolean> get() = isUnlocked

    /** Fresh admission check for headless work; subscriptions are never cached forever. */
    suspend fun verifyAccess(): Boolean = isUnlocked.value

    /** Refreshes channel-backed entitlement state when one exists; a no-op for included access. */
    fun refresh()

    /** Debug-only entitlement override. Implementations must ignore this in non-debug builds. */
    fun debugSetUnlocked(unlocked: Boolean)

    /** Debug-only reset of channel entitlement state. */
    fun debugReset()

    companion object {
        private val NO_CLINIC_ENDPOINT = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)
    }
}
