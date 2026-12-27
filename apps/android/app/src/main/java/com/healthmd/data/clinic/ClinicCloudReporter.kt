package com.healthmd.data.clinic

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.healthmd.data.billing.ClinicSponsorshipStatus
import com.healthmd.data.myselfmd.MyselfMdApiClient
import com.healthmd.data.myselfmd.MyselfMdApiException
import com.healthmd.data.myselfmd.MyselfMdClinicReportResult
import com.healthmd.data.myselfmd.MyselfMdConnectionRecord
import com.healthmd.data.myselfmd.MyselfMdConnectionStore
import dagger.hilt.android.qualifiers.ApplicationContext
import java.net.URI
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import timber.log.Timber

/**
 * The clinic daily connection, as reported to the cloud (`PUT /v1/connection/clinics`,
 * myself.md docs/cloud/clinic-connections.md). Connection facts only: who, where (host only),
 * which types, when, and its state. Never health values, grants, consents or credentials.
 */
@Serializable
data class ClinicCloudReportEntry(
    @SerialName("clinic_id") val clinicId: String,
    @SerialName("clinic_name") val clinicName: String,
    @SerialName("endpoint_host") val endpointHost: String,
    @SerialName("joined_on") val joinedOn: String,
    val data: List<String>,
    @SerialName("send_at") val sendAt: String,
    val sharing: String,
    @SerialName("fresh_data_on_request") val freshDataOnRequest: Boolean,
    @SerialName("last_sent_hour") val lastSentHour: String?,
    @SerialName("grace_ends_on") val graceEndsOn: String?,
    @SerialName("return_url") val returnUrl: String?,
)

@Serializable
data class ClinicCloudReportBody(val clinics: List<ClinicCloudReportEntry>)

/** What the phone needs to build the report, gathered from the clinic session and history. */
data class ClinicCloudReportFacts(
    val status: ClinicSponsorshipStatus,
    /** The patient allowed refresh requests (the doorbell is registered). */
    val refreshRequestsOn: Boolean,
    val lastSentMillis: Long?,
    val joinedAtMillis: Long?,
)

/** Where the last report went and what it said; encrypted, never synced. */
@Serializable
data class ClinicCloudReportState(
    /** The connection the current report lives on, and its body. */
    val connectionId: String? = null,
    val body: String? = null,
    /** A body the server refused (400/413): never sent again. */
    val refusedBody: String? = null,
    /** The last active entry, kept to report the grace period after the clinic ends access. */
    val lastActive: ClinicCloudReportEntry? = null,
    /** The patient left a reported clinic: the empty list is sent once, even if nothing was stored. */
    val clearPending: Boolean = false,
)

interface ClinicCloudReportStorage {
    fun read(): String?
    fun write(value: String)
}

@Singleton
class EncryptedClinicCloudReportStorage @Inject constructor(
    @ApplicationContext context: Context,
) : ClinicCloudReportStorage {
    private val preferences by lazy {
        val key = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        EncryptedSharedPreferences.create(context, "clinic_cloud_report_v1", key,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM)
    }

    override fun read(): String? = preferences.getString("state", null)

    override fun write(value: String) {
        check(preferences.edit().putString("state", value).commit()) { "secure_storage_unavailable" }
    }
}

/**
 * Reports the clinic daily connection to the cloud, only when the person already connected
 * Health.md to it (a myself.md connection exists and isn't signed out). Never prompts anyone to
 * connect for this. Sends after connecting, after managed-profile or sharing changes, after each
 * send, and when the clinic ends access (then once more, empty, when the grace period is over).
 *
 * One report per phone: it goes on the oldest live connection; if that connection goes away, the
 * report moves to the next one and the old one is cleared. 400/413: the same body is not sent
 * again. 401: that connection is marked signed out, so reporting stops until the person connects
 * again. Network failures retry the same body with backoff (the report is idempotent).
 */
@Singleton
class ClinicCloudReporter internal constructor(
    private val connections: MyselfMdConnectionStore,
    private val api: MyselfMdApiClient,
    private val storage: ClinicCloudReportStorage,
    private val zone: () -> ZoneId,
    private val now: () -> Long,
    private val retryDelaysMillis: List<Long>,
) {
    @Inject constructor(
        connections: MyselfMdConnectionStore,
        api: MyselfMdApiClient,
        storage: EncryptedClinicCloudReportStorage,
    ) : this(connections, api, storage, { ZoneId.systemDefault() }, System::currentTimeMillis, RETRY_DELAYS_MILLIS)

    private val mutex = Mutex()
    private var retry: Job? = null

    fun start(scope: CoroutineScope, facts: Flow<ClinicCloudReportFacts>) {
        scope.launch {
            combine(facts, connections.records) { current, _ -> current }
                .distinctUntilChanged()
                .collect { current ->
                    // A newer state replaces a waiting retry; a report already on the wire is
                    // never cancelled (the next one waits for it on the mutex).
                    retry?.cancel()
                    if (!report(current)) {
                        retry = scope.launch {
                            for (wait in retryDelaysMillis) {
                                delay(wait)
                                if (withContext(NonCancellable) { report(current) }) break
                            }
                        }
                    }
                }
        }
    }

    /** Sends the report if it changed. False only when a network failure means it should be retried. */
    suspend fun report(facts: ClinicCloudReportFacts): Boolean = mutex.withLock {
        val state = readState()
        val entry = activeEntry(facts, state.lastActive?.takeIf { it.clinicId == facts.status.clinicId })
        val reported = entry ?: pausedEntry(facts, state.lastActive) ?: graceEntry(facts, state.lastActive)
        val body = encode(ClinicCloudReportBody(listOfNotNull(reported)))
        val left = reported == null && state.lastActive != null
        var next = state.copy(
            lastActive = entry ?: state.lastActive.takeIf { reported != null },
            clearPending = state.clearPending || left,
        )

        val live = liveConnections()
        val target = live.minWithOrNull(compareBy({ it.second.connectedAtMillis }, { it.first }))
        if (target == null) {
            writeState(next)
            return@withLock true
        }
        val (profileId, record) = target
        // Moving to another connection: clear the report the old one still holds (best effort).
        if (state.connectionId != null && state.connectionId != record.connectionId) {
            live.firstOrNull { it.second.connectionId == state.connectionId }?.let { (oldProfile, _) ->
                connections.credential(oldProfile)?.let { credential ->
                    runCatching { api.reportClinics(EMPTY, credential) }
                }
            }
            next = next.copy(connectionId = null, body = null)
        }
        val unchanged = next.connectionId == record.connectionId && next.body == body
        val nothingToClear = next.connectionId == null && body == EMPTY && !next.clearPending
        if (unchanged || nothingToClear || body == next.refusedBody) {
            if (unchanged && body == EMPTY) next = next.copy(clearPending = false)
            writeState(next)
            return@withLock true
        }
        val credential = connections.credential(profileId) ?: return@withLock true
        try {
            when (val result = api.reportClinics(body, credential)) {
                MyselfMdClinicReportResult.Stored ->
                    next = next.copy(connectionId = record.connectionId, body = body, refusedBody = null,
                        clearPending = next.clearPending && body != EMPTY)
                is MyselfMdClinicReportResult.Refused -> {
                    Timber.w("Clinic cloud report refused: %s", result.message)
                    next = next.copy(refusedBody = body)
                }
            }
        } catch (_: MyselfMdApiException.SignedOut) {
            connections.update(profileId) { it.copy(signedOutAtMillis = now()) }
        } catch (error: MyselfMdApiException) {
            Timber.w("Clinic cloud report not sent: %s", error.javaClass.simpleName)
            writeState(next)
            return@withLock error !is MyselfMdApiException.Network
        }
        writeState(next)
        true
    }

    private fun liveConnections(): List<Pair<String, MyselfMdConnectionRecord>> =
        connections.records.value.filter { (profileId, record) ->
            !record.isSignedOut && connections.credential(profileId) != null
        }.toList()

    /** The connection while the clinic sponsors access and its policy is verified. */
    internal fun activeEntry(facts: ClinicCloudReportFacts, previous: ClinicCloudReportEntry?): ClinicCloudReportEntry? {
        val status = facts.status
        val policy = status.policy ?: return null
        if (!status.active) return null
        val clinicId = status.clinicId?.takeIf(CLINIC_ID::matches) ?: return null
        val name = clinicName(status.clinicName) ?: return null
        val host = endpointHost(status.endpoint) ?: return null
        val data = status.effectiveTypes.map { it.wireValue }.distinct()
        if (data.isEmpty() || data.size > 6) return null
        val sendAt = status.effectiveSendAt?.takeIf(SEND_AT::matches) ?: return null
        // Kept while the clinic stays the same (a re-created managed profile doesn't move it);
        // a missing value comes from the managed profile's creation, else today.
        val joinedOn = previous?.joinedOn ?: facts.joinedAtMillis?.let { localDate(it) } ?: localDate(now())
        return ClinicCloudReportEntry(
            clinicId = clinicId,
            clinicName = name,
            endpointHost = host,
            joinedOn = joinedOn,
            data = data,
            sendAt = sendAt,
            sharing = if (status.sharingAuthorized) "on" else "paused",
            freshDataOnRequest = facts.refreshRequestsOn && policy.refreshRequests,
            lastSentHour = facts.lastSentMillis?.let(::utcHour),
            graceEndsOn = null,
            returnUrl = returnUrl(policy.returnURL),
        )
    }

    /**
     * Still a member, but the grant lapsed (expired, not yet renewed or not verifiable now): the
     * last entry stays, paused, instead of disappearing from the report.
     */
    internal fun pausedEntry(facts: ClinicCloudReportFacts, previous: ClinicCloudReportEntry?): ClinicCloudReportEntry? {
        val status = facts.status
        if (status.active || !status.hasMembership) return null
        val last = previous?.takeIf { status.clinicId == null || it.clinicId == status.clinicId } ?: return null
        val grace = status.grace?.takeIf { it.activeAt(now()) }
        return last.copy(sharing = "paused", freshDataOnRequest = false,
            graceEndsOn = grace?.let { localDate(it.endsAtMilliseconds) })
    }

    /** After the clinic ended access: paused, until the grace period's last day; then nothing. */
    internal fun graceEntry(facts: ClinicCloudReportFacts, previous: ClinicCloudReportEntry?): ClinicCloudReportEntry? {
        val grace = facts.status.grace?.takeIf { !facts.status.active && it.activeAt(now()) } ?: return null
        val last = previous?.takeIf { it.clinicName == clinicName(grace.clinicName) } ?: return null
        return last.copy(sharing = "paused", freshDataOnRequest = false, graceEndsOn = localDate(grace.endsAtMilliseconds))
    }

    private fun localDate(millis: Long): String = Instant.ofEpochMilli(millis).atZone(zone()).toLocalDate().toString()

    private fun readState(): ClinicCloudReportState =
        runCatching { storage.read()?.let { json.decodeFromString<ClinicCloudReportState>(it) } }.getOrNull()
            ?: ClinicCloudReportState()

    private fun writeState(state: ClinicCloudReportState) {
        runCatching { storage.write(json.encodeToString(ClinicCloudReportState.serializer(), state)) }
    }

    companion object {
        internal val RETRY_DELAYS_MILLIS = listOf(30_000L, 120_000L, 600_000L)
        private val json = Json { encodeDefaults = true; explicitNulls = true; ignoreUnknownKeys = true }
        private val CLINIC_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        private val SEND_AT = Regex("^([01][0-9]|2[0-3]):[0-5][0-9]$")
        private val CONTROL = Regex("\\p{Cntrl}")
        private val HOUR = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH':00:00Z'").withZone(ZoneOffset.UTC)
        internal val EMPTY = encode(ClinicCloudReportBody(emptyList()))

        fun encode(body: ClinicCloudReportBody): String = json.encodeToString(ClinicCloudReportBody.serializer(), body)

        internal fun clinicName(raw: String?): String? =
            raw?.replace(CONTROL, "")?.trim()?.take(80)?.trim()?.takeIf { it.isNotEmpty() }

        /** Host only: no scheme, port, path or token from the endpoint URL. */
        internal fun endpointHost(endpoint: String?): String? =
            runCatching { URI(endpoint).host }.getOrNull()?.lowercase()?.takeIf { it.isNotEmpty() && it.length <= 253 }

        /** The start of the UTC hour: hour precision only. */
        internal fun utcHour(millis: Long): String = HOUR.format(Instant.ofEpochMilli(millis).truncatedTo(ChronoUnit.HOURS))

        /** As `new URL(value).href` writes it; https only, no user info, at most 512 characters. */
        internal fun returnUrl(raw: String?): String? {
            val url = raw?.toHttpUrlOrNull() ?: return null
            if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty()) return null
            return url.toString().takeIf { it.length <= 512 }
        }
    }
}

