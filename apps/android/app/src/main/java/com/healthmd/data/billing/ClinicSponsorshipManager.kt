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
    /** What the patient chose to send; null before they choose. */
    val choice: ClinicDataChoice? = null,
    /** The clinic's current request, and the part of it the patient has not decided on. */
    val request: ClinicDataRequest? = null,
    val pendingRequest: ClinicPendingRequest? = null,
    val managedProfileId: String? = null,
    /** The clinic ended access (refresh denied); shown until the patient dismisses it. */
    val ended: ClinicEndedNotice? = null,
    /** A membership credential exists (possibly with an expired grant while offline). */
    val hasMembership: Boolean = false,
    /** The 14-day "connection ends on <date>" notice after the clinic ended it. Wording only: it
     *  unlocks nothing and nothing is sent (owner decision 2026-12-27). */
    val grace: ClinicGrace? = null,
    /**
     * The canonical endpoint the stored grant names, also once it has expired: a send there is
     * clinic-bound and never falls back to personal access (fix spec S1).
     */
    val clinicEndpoint: String? = null,
    /** The service issued a signed policy for this membership (revision 2), verified or not. */
    val policyIssued: Boolean = false,
) {
    /** Still a member, but the grant ran out before a refresh renewed it. Not an end of access. */
    val grantLapsed: Boolean get() = hasMembership && !active && !enrollmentPending

    /** The daily send may run: sharing on, a verified policy and at least one chosen type. */
    val mayBeSent: Boolean get() = active && sharingAuthorized && policy != null && !choice?.types.isNullOrEmpty()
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
    /** What the clinic asks for; the review starts from it and the patient decides. */
    val request: ClinicDataRequest? = null,
)

/** The clinic's own server keeps the request and did not answer; joining waits for it. */
class ClinicRequestUnavailableException(val clinicName: String) : Exception("clinic_request_unavailable")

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
        private const val REPORT_DELAY_MILLISECONDS = 2_000L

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
        ClinicSponsorshipSession(storage, configuration.verifier(), configuration.policyVerifier(), dailyConnectionEnabled, sessionClock)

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
            grant != null && current?.sharingAuthorized() == true,
            configuration != null && current == null, current?.pendingEnrollment != null,
            policy = grant?.takeIf { dailyConnectionEnabled }?.let { current?.policy(it) },
            choice = current?.choice, request = current?.request,
            pendingRequest = current?.pendingRequest?.takeIf { dailyConnectionEnabled },
            managedProfileId = current?.managedProfileId,
            ended = current?.ended,
            hasMembership = current?.refreshToken != null,
            grace = runCatching { current?.grace() }.getOrNull(),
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
        val policy = reply.policy?.let(policyVerifier::verifyForPreview)
        val request = if (policy == null) null else reply.request
            ?: clinicServerRequest(policy, ClinicRequestKey.derive(code)) ?: throw ClinicRequestUnavailableException(reply.clinicName)
        return ClinicInvitationPreview(code, reply.clinicName, reply.expiresAtMilliseconds, policy,
            displayHost(reply.endpointHost), request)
    }

    private suspend fun clinicServerRequest(policy: ClinicPolicy, key: String): ClinicDataRequest? =
        policy.api?.let { api ->
            try { client?.clinicRequest(api, key) }
            catch (error: Exception) { if (error is CancellationException) throw error; null }
        }

    /** Called with a new request the patient must decide on. Set once, by the connection coordinator. */
    @Volatile var onNewRequest: () -> Unit = {}
    private val reportMutex = Mutex()
    private var reportJob: Job? = null

    /** Changes what is sent, or answers a request ([answering]), and tells the clinic. */
    fun choose(types: Set<String>, sendAt: String, answering: ClinicDataRequest? = null) {
        synchronized(lock) {
            checkNotNull(session).choose(types, sendAt, answering)
            publish()
            // One report for a run of switches; anything missed goes with the next refresh.
            reportJob?.cancel()
            reportJob = scope.launch { delay(REPORT_DELAY_MILLISECONDS); reportSelection() }
        }
    }

    /**
     * Tells the clinic which types the patient sends and turned off. Carries no health data and
     * never blocks or changes sending.
     */
    suspend fun reportSelection(): Unit = reportMutex.withLock {
        // At most twice: once more when the patient changed something while the first was on its way.
        repeat(2) {
            val api = client ?: return
            val current = synchronized(lock) { session?.takeIf { !disconnectPending } } ?: return
            val report = current.unreportedSelection ?: return
            val operation = revision
            try {
                if (current.requestHeldByLicensing) {
                    api.select(current.refreshToken ?: return, current.installationID, report)
                } else {
                    api.report(report, mutableStatus.value.policy?.api ?: return, current.requestKey ?: return)
                }
            } catch (error: Exception) { if (error is CancellationException) throw error; return }
            synchronized(lock) { if (operation == revision) runCatching { current.markReported(report) } }
        }
    }

    /** After a refresh: the clinic's own server may hold a newer request, and may miss a selection. */
    private suspend fun exchangeRequests(pendingBefore: ClinicPendingRequest?) {
        if (!dailyConnectionEnabled) return
        val current = synchronized(lock) { session } ?: return
        val policy = mutableStatus.value.policy
        val key = current.requestKey
        var reachable = true
        if (!current.requestHeldByLicensing && policy?.api != null && key != null) {
            val operation = revision
            val request = clinicServerRequest(policy, key)
            reachable = request != null
            synchronized(lock) {
                if (request != null && operation == revision) { runCatching { current.receive(request) }; publish() }
            }
        }
        val pending = mutableStatus.value.pendingRequest
        if (pending != null && pending.request != pendingBefore?.request) onNewRequest()
        if (reachable) reportSelection()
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
     * [choice] is what they chose to send in answer to [request].
     * Throws [ClinicAlreadyConnectedException] while a membership exists (S9).
     */
    suspend fun enroll(code: String, reviewed: ClinicPolicy? = null, request: ClinicDataRequest? = null,
        choice: ClinicDataChoice? = null) {
        synchronized(lock) {
            recoverStorage()
            check(!disconnectPending)
            val current = checkNotNull(session)
            if (current.refreshToken != null) throw ClinicAlreadyConnectedException(current.clinicName)
            current.beginEnrollment(code, reviewed?.policyVersion, request, choice)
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
                    pending.first.enrollmentSecret, reply.policy, reply.request)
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
        val pendingBefore = mutableStatus.value.pendingRequest
        try {
            val reply = checkNotNull(client).refresh(pending.first, pending.second)
            synchronized(lock) {
                if (pending.third != revision) return
                session?.accept(reply.grant, null, reply.clinicName, policyToken = reply.policy, request = reply.request)
                publish()
            }
            exchangeRequests(pendingBefore)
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
            reportJob?.cancel()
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
