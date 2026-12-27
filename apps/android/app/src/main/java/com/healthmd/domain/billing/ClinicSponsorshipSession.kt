package com.healthmd.domain.billing

import java.util.UUID
import java.security.SecureRandom
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** A single atomically persisted secure record; never export this with settings or diagnostics. */
@Serializable
data class ClinicSponsorshipRecord(
    val installationID: String,
    val grantToken: String? = null,
    val refreshToken: String? = null,
    val clinicName: String? = null,
    val consentBinding: String? = null,
    val uploadAuthorization: String? = null,
    val pendingEnrollment: ClinicPendingEnrollment? = null,
    val highestObservedMilliseconds: Long = 0,
    /** Signed `p1` clinic policy; applied only while it matches the verified grant. */
    val policyToken: String? = null,
    /** Types the patient turned off; honoured only while the policy lets the patient change them. */
    val patientDisabledTypes: List<String> = emptyList(),
    /** The patient's own send time (`HH:MM`), same rule. */
    val patientSendAt: String? = null,
    /**
     * Retired: an earlier test build had a separate "Refresh in the background" switch. Allowing
     * refresh requests now means background sends on Android, so this is never read. Kept so
     * records written by that build still decode (unknown keys are rejected).
     */
    val backgroundRefresh: Boolean = false,
    /** The managed clinic export profile; kept past disconnect so it can still be removed. */
    val managedProfileId: String? = null,
    /** Set when the clinic ended access (refresh denied); cleared when the patient dismisses it. */
    val ended: ClinicEndedNotice? = null,
    /** Clinic-paid app access after the clinic ended it; never set when the patient disconnects. */
    val grace: ClinicGrace? = null,
    /**
     * The service sent a signed policy for this membership (a revision-2 clinic), even if it did
     * not verify. Such a clinic never gets the v1 "Use clinic destination" profile (fix spec S3).
     */
    val policyIssued: Boolean = false,
)

@Serializable
data class ClinicEndedNotice(val clinicName: String, val atMilliseconds: Long)

/**
 * The 14-day "connection ends on <date>" notice after the clinic ends the sponsorship, counted from
 * when the phone learned it. Wording only: it unlocks nothing, and nothing is sent during it.
 * Phone-side only (contract "What the phone does" 5; owner decision 2026-12-27).
 */
@Serializable
data class ClinicGrace(val clinicName: String, val learnedAtMilliseconds: Long, val endsAtMilliseconds: Long) {
    /** Capped at learnedAt + 14 days; a clock earlier than learnedAt counts as ended. */
    fun activeAt(nowMilliseconds: Long): Boolean = nowMilliseconds >= learnedAtMilliseconds &&
        nowMilliseconds < minOf(endsAtMilliseconds, learnedAtMilliseconds + PERIOD_MILLISECONDS)

    companion object {
        const val PERIOD_MILLISECONDS = 14L * 24 * 60 * 60 * 1_000

        fun startingAt(clinicName: String, learnedAtMilliseconds: Long) =
            ClinicGrace(clinicName, learnedAtMilliseconds, learnedAtMilliseconds + PERIOD_MILLISECONDS)
    }
}

@Serializable
data class ClinicPendingEnrollment(
    val invitationCode: String,
    val enrollmentSecret: String,
    /** The `policyVersion` the patient reviewed; sent with every redeem of this enrollment (S5). */
    val expectedPolicyVersion: Int? = null,
)

/** Joining a second clinic while a member of one (fix spec S9): "Leave <clinic> first". */
class ClinicAlreadyConnectedException(val clinicName: String?) : IllegalStateException("already_connected")

/** The policy changed between what the patient reviewed and what applies now (fix spec S5). */
class ClinicPolicyChangedException : IllegalStateException("policy_changed")

interface ClinicSponsorshipStorage {
    /** Failure must throw; corrupt/unavailable storage must never silently create a new identity. */
    fun read(): String?
    fun write(value: String)
}

/** Pure session authority; callers serialize mutations. Verified grant bytes are rechecked on every use. */
class ClinicSponsorshipSession(
    private val storage: ClinicSponsorshipStorage,
    private val verifier: ClinicGrantVerifier,
    private val policyVerifier: ClinicPolicyVerifier? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val json = Json { ignoreUnknownKeys = false }
    private var record = storage.read()?.let { json.decodeFromString<ClinicSponsorshipRecord>(it) }
        ?: ClinicSponsorshipRecord(UUID.randomUUID().toString()).also(::persist)

    val installationID: String get() = record.installationID
    val refreshToken: String? get() = record.refreshToken
    val clinicName: String? get() = record.clinicName
    val pendingEnrollment: ClinicPendingEnrollment? get() = record.pendingEnrollment
    val managedProfileId: String? get() = record.managedProfileId
    val ended: ClinicEndedNotice? get() = record.ended

    /** The "connection ends" notice, only while it is running. */
    fun grace(nowMilliseconds: Long = clock()): ClinicGrace? = record.grace?.takeIf { it.activeAt(nowMilliseconds) }

    /** The applied clinic policy, verified against the current grant on every read. */
    fun policy(grant: ClinicExportGrant? = grant()): ClinicPolicy? {
        val token = record.policyToken ?: return null
        return grant?.let { policyVerifier?.verify(token, it) }
    }

    /** The patient's choices; only meaningful through [ClinicManagedChoices.effectiveTypes]. */
    val choices: ClinicManagedChoices
        get() = ClinicManagedChoices(record.patientDisabledTypes.mapNotNull(ClinicDataType::fromWire).toSet(),
            record.patientSendAt)

    /** Turns types off or moves the time; allowed only when the policy lets the patient change them. */
    fun setChoices(choices: ClinicManagedChoices) {
        val policy = requireNotNull(policy()) { "policy_unavailable" }
        require(policy.patientMayChange)
        require(choices.disabled.all { it in policy.data } && policy.data.any { it !in choices.disabled })
        require(choices.sendAt == null || ClinicPolicy.SEND_AT.matches(choices.sendAt))
        replace(record.copy(patientDisabledTypes = policy.data.filter { it in choices.disabled }.map { it.wireValue },
            patientSendAt = choices.sendAt))
    }

    fun setManagedProfileId(id: String?) {
        if (record.managedProfileId != id) replace(record.copy(managedProfileId = id))
    }

    fun clearEnded() {
        if (record.ended != null) replace(record.copy(ended = null))
    }

    /** The endpoint the stored grant names, even once expired; recognises clinic-bound sends (S1). */
    fun clinicEndpoint(): String? = record.grantToken?.let { verifier.signedEndpoint(it, installationID) }

    val policyIssued: Boolean get() = record.policyIssued

    fun beginEnrollment(code: String, expectedPolicyVersion: Int? = null): ClinicPendingEnrollment {
        require(code.matches(Regex("[A-Za-z0-9_-]{32,128}")))
        // One clinic at a time: never redeem a second invitation over a membership (S9).
        if (record.refreshToken != null) throw ClinicAlreadyConnectedException(record.clinicName)
        record.pendingEnrollment?.let {
            require(it.invitationCode == code)
            if (expectedPolicyVersion == null || it.expectedPolicyVersion == expectedPolicyVersion) return it
            return it.copy(expectedPolicyVersion = expectedPolicyVersion).also { updated -> replace(record.copy(pendingEnrollment = updated)) }
        }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val pending = ClinicPendingEnrollment(code, Base64.getUrlEncoder().withoutPadding().encodeToString(bytes),
            expectedPolicyVersion)
        replace(record.copy(pendingEnrollment = pending))
        return pending
    }

    fun cancelEnrollment(secret: String) {
        if (record.pendingEnrollment?.enrollmentSecret == secret) replace(record.copy(pendingEnrollment = null))
    }

    private fun persist(value: ClinicSponsorshipRecord) {
        storage.write(json.encodeToString(value))
    }

    private fun replace(value: ClinicSponsorshipRecord) {
        persist(value)
        record = value
    }

    private fun now(): Long {
        val current = maxOf(clock(), record.highestObservedMilliseconds)
        require(current >= 0)
        if (current > record.highestObservedMilliseconds) replace(record.copy(highestObservedMilliseconds = current))
        return current
    }

    fun grant(): ClinicExportGrant? = record.grantToken?.let {
        verifier.verify(it, installationID, now())
    }

    fun accept(
        grantToken: String,
        refreshToken: String?,
        clinicName: String,
        completingEnrollmentSecret: String? = null,
        policyToken: String? = null,
    ) {
        require(completingEnrollmentSecret == null || record.pendingEnrollment?.enrollmentSecret == completingEnrollmentSecret)
        require(clinicName.length in 1..120 && clinicName.none { it.code < 32 })
        val verified = requireNotNull(verifier.verify(grantToken, installationID, now())) { "invalid_grant" }
        val credential = refreshToken ?: record.refreshToken
        require(credential != null && credential.matches(Regex("[A-Za-z0-9_-]{32,128}")))
        val old = grant()
        // A new policy applies only once it verifies against the new grant; otherwise the last
        // applied one stays while it still matches. Anything else means "no policy".
        val policy = listOfNotNull(policyToken, record.policyToken)
            .firstOrNull { token -> policyVerifier?.verify(token, verified) != null }
        // Same clinic, destination, policy version, endpoint and policy content (digest, S5).
        val sameBinding = old != null && binding(old) == binding(verified, policy)
        val retainedConsent = record.consentBinding.takeIf { sameBinding }
        val retainedChoices = sameBinding
        replace(record.copy(grantToken = grantToken, refreshToken = credential,
            clinicName = clinicName, consentBinding = retainedConsent, policyToken = policy,
            patientDisabledTypes = if (retainedChoices) record.patientDisabledTypes else emptyList(),
            patientSendAt = if (retainedChoices) record.patientSendAt else null,
            backgroundRefresh = false, ended = null, grace = null,
            policyIssued = record.policyIssued || policyToken != null,
            pendingEnrollment = if (completingEnrollmentSecret != null) null else record.pendingEnrollment,
            uploadAuthorization = record.uploadAuthorization.takeIf { old != null && binding(old) == binding(verified) }))
    }

    /**
     * Records (or withdraws) consent. [expectedPolicyDigest] is the digest of the policy the
     * patient was shown: consent is refused when the applied policy differs (S5).
     */
    fun setSharingAuthorized(authorized: Boolean, expectedPolicyDigest: String? = null) {
        val binding = if (authorized) {
            val grant = requireNotNull(grant()) { "sponsorship_inactive" }
            if (expectedPolicyDigest != null && policy(grant)?.digest != expectedPolicyDigest) throw ClinicPolicyChangedException()
            binding(grant)
        } else null
        replace(record.copy(consentBinding = binding))
    }

    fun authorize(endpoint: String): ClinicExportDecision {
        val grant = grant()
        return ClinicExportAuthorization.decide(false, grant,
            ClinicExportRequest(true, grant?.clinicID, grant?.destinationID, grant?.policyVersion, endpoint,
                grant != null && record.consentBinding == binding(grant)), now())
    }

    fun setUploadAuthorization(value: String) {
        require(grant() != null && value.length <= 4096 && value.all { it.code in 32..126 })
        replace(record.copy(uploadAuthorization = value.takeIf { it.isNotEmpty() }))
    }

    fun uploadAuthorization(endpoint: String): String? =
        record.uploadAuthorization.takeIf { authorize(endpoint) == ClinicExportDecision.ALLOWED_CLINIC_DESTINATION }

    /**
     * Local disconnection takes effect even if the network is unavailable. Identity is retained,
     * and so is the managed profile id, so the profile can still be removed afterwards.
     */
    /** [grace] only when the clinic ended it; a patient's own disconnect ends access at once. */
    fun disconnect(ended: ClinicEndedNotice? = null, grace: ClinicGrace? = null) = replace(ClinicSponsorshipRecord(installationID,
        highestObservedMilliseconds = record.highestObservedMilliseconds,
        managedProfileId = record.managedProfileId, ended = ended, grace = grace))

    /**
     * Consent binding: clinic, destination, policy version and endpoint (v1), plus the policy
     * content digest when a revision-2 policy applies, so a same-version content change needs a
     * new consent (S5). Without a policy the v1 form is unchanged, so v1 consents stay valid.
     */
    private fun binding(grant: ClinicExportGrant, policyToken: String? = record.policyToken): String {
        val v1 = listOf(grant.clinicID, grant.destinationID, grant.policyVersion.toString(),
            requireNotNull(ClinicExportAuthorization.canonicalClinicEndpoint(grant.endpoint)))
        val digest = policyToken?.let { policyVerifier?.verify(it, grant) }?.digest
        return json.encodeToString(if (digest == null) v1 else v1 + digest)
    }
}
