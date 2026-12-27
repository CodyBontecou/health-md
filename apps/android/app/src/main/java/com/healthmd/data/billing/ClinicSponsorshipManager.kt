package com.healthmd.data.billing

import com.healthmd.BuildConfig
import com.healthmd.domain.billing.*
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class ClinicSponsorshipStatus(
    val configured: Boolean = false,
    val active: Boolean = false,
    val clinicName: String? = null,
    val endpoint: String? = null,
    val sharingAuthorized: Boolean = false,
    val storageUnavailable: Boolean = false,
    val enrollmentPending: Boolean = false,
    /** The applied, verified policy (revision 2); null for a v1 clinic or an unverifiable policy. */
    val policy: ClinicPolicy? = null,
    val choices: ClinicManagedChoices = ClinicManagedChoices(),
    val managedProfileId: String? = null,
    /** The clinic ended access (refresh denied); shown until the patient dismisses it. */
    val ended: ClinicEndedNotice? = null,
    /** A membership credential exists (possibly with an expired grant while offline). */
    val hasMembership: Boolean = false,
    /** Clinic-paid app access continuing after the clinic ended it; nothing is sent. */
    val grace: ClinicGrace? = null,
    /** The verified grant's clinic id (for the cloud connection report); null without a grant. */
    val clinicId: String? = null,
    /**
     * The canonical endpoint the stored grant names, also once it has expired: a send there is
     * clinic-bound and never falls back to personal access (fix spec S1).
     */
    val clinicEndpoint: String? = null,
    /** The service issued a signed policy for this membership (revision 2), verified or not. */
    val policyIssued: Boolean = false,
) {
    /** The clinic pays for app access now: an active sponsorship or its grace period. */
    fun clinicPaidAccessAt(nowMilliseconds: Long): Boolean = active || grace?.activeAt(nowMilliseconds) == true

    /** Types the managed profile sends now. */
    val effectiveTypes: List<ClinicDataType> get() = policy?.let(choices::effectiveTypes).orEmpty()
    val effectiveSendAt: String? get() = policy?.let(choices::effectiveSendAt)
}

/** What a patient sees before agreeing (no membership exists yet). */
data class ClinicInvitationPreview(
    val code: String,
    val clinicName: String,
    val expiresAtMilliseconds: Long,
    /** Verified signature, display only: no grant exists to bind it to. */
    val policy: ClinicPolicy?,
    /** Display only, and only a plain host name; the signed grant decides where data goes. */
    val endpointHost: String? = null,
)

@Singleton
class ClinicSponsorshipManager internal constructor(
    private val storage: ClinicSponsorshipStorage,
    private val configuration: ClinicLicensingConfiguration?,
    private val client: ClinicLicensingAPI? = configuration?.let { ClinicLicensingClient(it) },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
    /**
     * Revision 2 (signed policy, managed profile, background refresh) follows the clinic access
     * flag, so builds with clinic access off keep v1 behaviour: the policy is stored but not applied.
     */
    private val dailyConnectionEnabled: Boolean = true,
    private val sessionClock: () -> Long = System::currentTimeMillis,
) {
    @Inject constructor(
        storage: EncryptedClinicSponsorshipStorage,
        synthetic: java.util.Optional<ClinicSyntheticEnvironment>,
    ) : this(storage, synthetic.inTestBuild())

    private constructor(storage: ClinicSponsorshipStorage, synthetic: ClinicSyntheticEnvironment?) : this(
        storage,
        synthetic?.configuration ?: bundledConfiguration(),
        synthetic?.client ?: bundledConfiguration()?.let { ClinicLicensingClient(it) },
        dailyConnectionEnabled = BuildConfig.CLINIC_ACCESS_ENABLED,
    )

    companion object {
        /** A DNS host name (no scheme, port, path or user info) for the preview's display-only host. */
        private val HOST = Regex("^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")

        internal fun displayHost(raw: String?): String? = raw?.lowercase()?.takeIf { HOST.matches(it) }

        private fun bundledConfiguration() = runCatching {
            if (BuildConfig.CLINIC_LICENSING_URL.isEmpty()) null else ClinicLicensingConfiguration(
                BuildConfig.CLINIC_LICENSING_URL,
                BuildConfig.CLINIC_LICENSING_ISSUER,
                "healthmd-clinic-access",
                if (BuildConfig.CLINIC_LICENSING_TRUSTED_KEYS_JSON.isNotEmpty()) {
                    Json.parseToJsonElement(BuildConfig.CLINIC_LICENSING_TRUSTED_KEYS_JSON).jsonObject
                        .also { require(it.size in 1..4) }
                        .mapValues { Base64.getDecoder().decode(it.value.jsonPrimitive.content) }
                } else mapOf(BuildConfig.CLINIC_LICENSING_KEY_ID to
                    Base64.getDecoder().decode(BuildConfig.CLINIC_LICENSING_PUBLIC_KEY_DER)))
        }.getOrNull()
    }

    private val lock = Any()
    private var revision = 0L
    private var disconnectPending = false
    private val refreshMutex = Mutex()
    private var session = configuration?.let { runCatching { newSession(it) }.getOrNull() }
    private val mutableStatus = MutableStateFlow(ClinicSponsorshipStatus(configured = configuration != null))
    val status = mutableStatus.asStateFlow()

    init {
        synchronized(lock) { publish() }
        scope.launch { while (isActive) { delay(30_000); synchronized(lock) { publish() } } }
    }

    private fun recoverStorage() {
        if (disconnectPending) {
            try { session?.disconnect(); disconnectPending = false } catch (_: Exception) { return }
        }
        if (session == null) session = configuration?.let { runCatching { newSession(it) }.getOrNull() }
    }

    private fun newSession(configuration: ClinicLicensingConfiguration) =
        ClinicSponsorshipSession(storage, configuration.verifier(), configuration.policyVerifier(), sessionClock)

    private fun publish() {
        if (disconnectPending) {
            mutableStatus.value = ClinicSponsorshipStatus(configured = configuration != null, storageUnavailable = true)
            return
        }
        val current = session
        val grant = runCatching { current?.grant() }.getOrElse {
            mutableStatus.value = ClinicSponsorshipStatus(configured = true, storageUnavailable = true)
            return
        }
        mutableStatus.value = ClinicSponsorshipStatus(configuration != null, grant != null,
            current?.clinicName, grant?.endpoint,
            grant != null && current?.authorize(grant.endpoint)?.isAllowed == true,
            configuration != null && current == null, current?.pendingEnrollment != null,
            policy = grant?.takeIf { dailyConnectionEnabled }?.let { current?.policy(it) },
            choices = current?.choices ?: ClinicManagedChoices(),
            managedProfileId = current?.managedProfileId,
            ended = current?.ended,
            hasMembership = current?.refreshToken != null,
            grace = runCatching { current?.grace() }.getOrNull(),
            clinicId = grant?.clinicID,
            clinicEndpoint = runCatching { current?.clinicEndpoint() }.getOrNull(),
            policyIssued = current?.policyIssued == true)
    }

    /** A signed policy for display (a `policy_changed` reply), verified like a preview's. */
    fun previewPolicy(token: String?): ClinicPolicy? = token?.let { configuration?.policyVerifier()?.verifyForPreview(it) }

    /**
     * Whether a clinic-bound send may go now (S1): an active verified grant for [endpoint] (the
     * grant's own when null), recorded consent with sharing on, and for a revision-2 clinic a
     * verified policy. Personal purchases never count. [refresh] renews the grant first.
     */
    suspend fun authorizeClinicBoundSend(endpoint: String?, refresh: Boolean = true): Boolean {
        if (refresh) refresh()
        val status = synchronized(lock) { publish(); mutableStatus.value }
        val target = endpoint ?: status.endpoint ?: return false
        if (!status.active || !status.sharingAuthorized) return false
        if (status.policyIssued && dailyConnectionEnabled && status.policy == null) return false
        return authorizeCached(target) == ClinicExportDecision.ALLOWED_CLINIC_DESTINATION
    }

    /**
     * Revision 2 preview. Creates no membership and stores nothing: declining leaves no trace.
     * Throws [ClinicLicensingException] with the service's denial (used, unavailable, inactive).
     */
    suspend fun preview(code: String): ClinicInvitationPreview {
        val api = checkNotNull(client)
        val policyVerifier = checkNotNull(configuration).policyVerifier()
        val reply = api.preview(code)
        require(reply.clinicName.length in 1..120 && reply.clinicName.none { it.code < 32 })
        return ClinicInvitationPreview(code, reply.clinicName, reply.expiresAtMilliseconds,
            reply.policy?.let(policyVerifier::verifyForPreview),
            displayHost(reply.endpointHost))
    }

    fun setChoices(choices: ClinicManagedChoices) = synchronized(lock) {
        checkNotNull(session).setChoices(choices)
        publish()
    }


    fun setManagedProfileId(id: String?) = synchronized(lock) {
        session?.setManagedProfileId(id)
        publish()
    }

    fun clearEnded() = synchronized(lock) {
        session?.clearEnded()
        publish()
    }

    /**
     * Agree on the preview: redeems [code]. [reviewed] is the policy the patient saw; its version
     * goes with the redeem so a policy changed since the preview answers `policy_changed` (S5).
     * Throws [ClinicAlreadyConnectedException] while a membership exists (S9).
     */
    suspend fun enroll(code: String, reviewed: ClinicPolicy? = null) {
        synchronized(lock) {
            recoverStorage()
            check(!disconnectPending)
            val current = checkNotNull(session)
            if (current.refreshToken != null) throw ClinicAlreadyConnectedException(current.clinicName)
            current.beginEnrollment(code, reviewed?.policyVersion)
            ++revision
            publish()
        }
        resumeEnrollment()
    }

    suspend fun resumeEnrollment() {
        val pending = synchronized(lock) {
            if (disconnectPending) return
            val current = session ?: return
            val enrollment = current.pendingEnrollment ?: return
            Triple(enrollment, current.installationID, revision)
        }
        try {
            val reply = checkNotNull(client).redeem(pending.first.invitationCode, pending.second,
                pending.first.enrollmentSecret, pending.first.expectedPolicyVersion)
            synchronized(lock) {
                check(pending.third == revision) { "enrollment_cancelled" }
                session?.accept(reply.grant, pending.first.enrollmentSecret, reply.clinicName,
                    pending.first.enrollmentSecret, reply.policy)
                publish()
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            synchronized(lock) {
                // Nothing was created for policy_changed: drop this enrollment, so no background
                // retry redeems it; agreeing to the new policy starts a new one (S5).
                if (pending.third == revision && error is ClinicLicensingException &&
                    (error.inactive || error.denial == "policy_changed")) {
                    session?.cancelEnrollment(pending.first.enrollmentSecret)
                    publish()
                }
            }
            throw error
        }
    }

    suspend fun refresh() = refreshMutex.withLock { performRefresh() }

    private suspend fun performRefresh() {
        val recovering = synchronized(lock) { recoverStorage(); publish(); session?.pendingEnrollment != null }
        if (recovering) {
            try { resumeEnrollment() } catch (error: Exception) { if (error is CancellationException) throw error }
            return
        }
        val pending = synchronized(lock) {
            recoverStorage()
            publish()
            if (disconnectPending) return
            val current = session ?: return
            val token = current.refreshToken ?: return
            Triple(token, current.installationID, revision)
        }
        try {
            val reply = checkNotNull(client).refresh(pending.first, pending.second)
            synchronized(lock) {
                if (pending.third != revision) return
                session?.accept(reply.grant, null, reply.clinicName, policyToken = reply.policy)
                publish()
            }
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            synchronized(lock) {
                if (pending.third != revision) return
                if (error is ClinicLicensingException && error.inactive) {
                    ++revision
                    // The clinic ended access: sharing stops, the patient's own data and purchases stay.
                    val now = sessionClock()
                    val ended = session?.clinicName?.let { ClinicEndedNotice(it, now) }
                    // Revision 2: 14 days of clinic-paid access from now; release keeps v1 (none).
                    val grace = ended?.takeIf { dailyConnectionEnabled }?.let { ClinicGrace.startingAt(it.clinicName, now) }
                    try { session?.disconnect(ended, grace) } catch (_: Exception) { disconnectPending = true }
                }
                publish()
            }
        }
    }

    /** [expectedPolicyDigest]: the digest of the policy the patient agreed to (S5). */
    fun setSharingAuthorized(authorized: Boolean, expectedPolicyDigest: String? = null) = synchronized(lock) {
        checkNotNull(session).setSharingAuthorized(authorized, expectedPolicyDigest)
        publish()
    }

    fun setUploadAuthorization(value: String) = synchronized(lock) {
        checkNotNull(session).setUploadAuthorization(value)
    }

    fun uploadAuthorization(endpoint: String): String? = synchronized(lock) {
        if (disconnectPending) null else runCatching { session?.uploadAuthorization(endpoint) }.getOrNull()
    }

    fun authorizeCached(endpoint: String): ClinicExportDecision = synchronized(lock) {
        if (disconnectPending) return ClinicExportDecision.BLOCKED_ACCESS_EXPIRED
        try {
            val decision = session?.authorize(endpoint) ?: ClinicExportDecision.BLOCKED_ACCESS_EXPIRED
            publish()
            decision
        } catch (_: Exception) { ClinicExportDecision.BLOCKED_ACCESS_EXPIRED }
    }

    suspend fun disconnect() {
        val pending = synchronized(lock) {
            val current = session ?: return
            val credential = listOfNotNull(current.refreshToken, current.pendingEnrollment?.enrollmentSecret).distinct() to current.installationID
            ++revision
            try { current.disconnect() }
            catch (error: Exception) { disconnectPending = true; publish(); throw error }
            publish()
            credential
        }
        pending.first.forEach { token ->
            try { client?.disconnect(token, pending.second) }
            catch (error: Exception) { if (error is kotlinx.coroutines.CancellationException) throw error }
        }
    }
}
