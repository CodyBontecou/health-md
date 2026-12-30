package com.healthmd.data.billing

import com.healthmd.domain.billing.ClinicDataRequest
import com.healthmd.domain.billing.ClinicExportAuthorization
import com.healthmd.domain.billing.ClinicGrantVerifier
import com.healthmd.domain.billing.ClinicSelectionReport
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response
import java.io.IOException
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Shipped configuration, never taken from the patient's invitation or a downloaded key set. */
data class ClinicLicensingConfiguration(
    val baseURL: String,
    val issuer: String,
    val audience: String,
    val trustedKeys: Map<String, ByteArray>,
) {
    init {
        require(ClinicExportAuthorization.canonicalClinicEndpoint(baseURL) == baseURL)
        require(baseURL.endsWith('/') && java.net.URI(baseURL).path == "/")
        require(issuer.isNotEmpty() && audience.isNotEmpty() && trustedKeys.isNotEmpty())
    }

    fun verifier() = ClinicGrantVerifier(issuer, audience, trustedKeys)

    /** Policies use the grant issuer and keys with their own audience (`healthmd-clinic-policy`). */
    fun policyVerifier() = com.healthmd.domain.billing.ClinicPolicyVerifier(issuer, trustedKeys)
}

@Serializable
data class ClinicLicensingReply(
    val grant: String,
    val clinicName: String,
    val sponsorshipID: String,
    val refreshToken: String? = null,
    /** Revision 2: the signed clinic policy (`p2`); absent from older services. */
    val policy: String? = null,
    /** What the clinic asks this patient for, unless its own server keeps it. Unreadable reads as none. */
    @Serializable(with = ReadableClinicRequest::class) val request: ClinicDataRequest? = null,
)

/** A request that breaks the contract never costs the grant or the preview it came with. */
internal object ReadableClinicRequest : KSerializer<ClinicDataRequest?> {
    override val descriptor = JsonElement.serializer().descriptor
    override fun deserialize(decoder: Decoder): ClinicDataRequest? {
        val element = (decoder as JsonDecoder).decodeJsonElement()
        return runCatching { decoder.json.decodeFromJsonElement(ClinicDataRequest.serializer(), element) }.getOrNull()
    }
    override fun serialize(encoder: Encoder, value: ClinicDataRequest?) =
        (encoder as JsonEncoder).encodeJsonElement(value?.let { encoder.json.encodeToJsonElement(ClinicDataRequest.serializer(), it) } ?: JsonNull)
}

/** `POST /v2/invitations/preview`: what the patient sees before agreeing. Creates nothing. */
@Serializable
data class ClinicPreviewReply(
    val clinicName: String,
    val expiresAtMilliseconds: Long,
    val policy: String? = null,
    /** Display only: the endpoint that counts is the one in the signed grant. */
    val endpointHost: String? = null,
    @Serializable(with = ReadableClinicRequest::class) val request: ClinicDataRequest? = null,
)

/** `GET <api>request` on the clinic's own server. */
@Serializable
private data class ClinicServerRequestReply(val request: ClinicDataRequest)

/**
 * [inactive] marks a definitive licensing denial (clears recovery proof); [denial] names it:
 * `invitation_used`, `invitation_unavailable`, `sponsorship_inactive` or `unauthorized`.
 * `policy_changed` (409) is not inactive: nothing was created, and [policy] is the clinic's current
 * signed policy, display-only like a preview's.
 */
class ClinicLicensingException(
    val inactive: Boolean,
    val denial: String? = null,
    val policy: String? = null,
) : Exception(
    denial ?: if (inactive) "sponsorship_inactive" else "licensing_unavailable",
)

interface ClinicLicensingAPI {
    /** Display-only invitation preview; never redeems. */
    suspend fun preview(code: String): ClinicPreviewReply = throw ClinicLicensingException(false)
    /** [expectedPolicyVersion]: the policy the patient reviewed (revision 2); a change answers `policy_changed`. */
    suspend fun redeem(code: String, installationID: String, enrollmentSecret: String,
        expectedPolicyVersion: Int? = null): ClinicLicensingReply
    suspend fun refresh(token: String, installationID: String): ClinicLicensingReply
    suspend fun disconnect(token: String, installationID: String)
    /** Reports what the patient sends, for a request licensing holds. Carries no health data. */
    suspend fun select(token: String, installationID: String, selection: ClinicSelectionReport): Unit = throw ClinicLicensingException(false)
    /** The same two calls on the clinic's own server ([api] from the verified policy). */
    suspend fun clinicRequest(api: String, key: String): ClinicDataRequest = throw ClinicLicensingException(false)
    suspend fun report(selection: ClinicSelectionReport, api: String, key: String): Unit = throw ClinicLicensingException(false)
}

/** Dedicated ephemeral client: no shared interceptors, cookies, credentials or redirect handling. */
class ClinicLicensingClient internal constructor(
    private val configuration: ClinicLicensingConfiguration,
    private val client: OkHttpClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .callTimeout(15, TimeUnit.SECONDS).build(),
    private val requestTimeoutMilliseconds: Long = 15_000,
) : ClinicLicensingAPI {
    private companion object {
        const val CLINIC_SERVER_TIMEOUT = 6_000L
        const val MAXIMUM_REPLY = 65_536
    }

    // Replies may gain fields (revision 2 added `policy`); requests stay exact.
    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun preview(code: String): ClinicPreviewReply {
        require(code.matches(Regex("[A-Za-z0-9_-]{32,128}")))
        return json.decodeFromString(post("v2/invitations/preview", mapOf("invitationCode" to code)))
    }

    override suspend fun redeem(code: String, installationID: String, enrollmentSecret: String,
        expectedPolicyVersion: Int?): ClinicLicensingReply {
        require(expectedPolicyVersion == null || expectedPolicyVersion >= 1)
        val body = buildJsonObject {
            put("invitationCode", code); put("installationID", installationID); put("enrollmentSecret", enrollmentSecret)
            expectedPolicyVersion?.let { put("expectedPolicyVersion", it) }
        }
        return json.decodeFromString(post("v2/invitations/redeem", body))
    }

    override suspend fun refresh(token: String, installationID: String): ClinicLicensingReply =
        json.decodeFromString(post("v1/sponsorship/refresh", mapOf("refreshToken" to token, "installationID" to installationID)))

    override suspend fun disconnect(token: String, installationID: String) {
        post("v1/sponsorship/disconnect", mapOf("refreshToken" to token, "installationID" to installationID))
    }

    override suspend fun select(token: String, installationID: String, selection: ClinicSelectionReport) {
        post("v1/sponsorship/selection", buildJsonObject {
            put("refreshToken", token); put("installationID", installationID)
            put("selection", json.encodeToJsonElement(ClinicSelectionReport.serializer(), selection))
        })
    }

    override suspend fun clinicRequest(api: String, key: String): ClinicDataRequest = try {
        json.decodeFromString<ClinicServerRequestReply>(
            send(clinicServer(api, "request", key).get().build(), CLINIC_SERVER_TIMEOUT)).request
    } catch (_: IllegalArgumentException) { throw ClinicLicensingException(false) }

    override suspend fun report(selection: ClinicSelectionReport, api: String, key: String) {
        send(clinicServer(api, "selection", key)
            .put(json.encodeToString(selection).toRequestBody("application/json".toMediaType())).build(), CLINIC_SERVER_TIMEOUT)
    }

    /** The request key goes only to the server in the verified policy; redirects are never followed. */
    private fun clinicServer(api: String, path: String, key: String): Request.Builder {
        require(api.endsWith("/") && ClinicExportAuthorization.canonicalClinicEndpoint(api) == api)
        return Request.Builder().url(api + path).header("Authorization", "Bearer $key")
            .header("Accept", "application/json").header("Cache-Control", "no-store")
    }

    private suspend fun post(path: String, body: Map<String, String>): String =
        post(path, JsonObject(body.mapValues { JsonPrimitive(it.value) }))

    private suspend fun post(path: String, body: JsonObject): String =
        send(Request.Builder().url(configuration.baseURL + path)
            .header("Accept", "application/json").header("Cache-Control", "no-store")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build(), requestTimeoutMilliseconds,
            licensing = true)

    /** [licensing]: only the licensing service can deny a membership; a clinic's server never can. */
    private suspend fun send(request: Request, timeoutMilliseconds: Long, licensing: Boolean = false): String {
        try {
            // Async cancellation bounds UI wait even if system DNS cannot be interrupted.
            return withTimeout(timeoutMilliseconds) {
                suspendCancellableCoroutine { continuation ->
                    val call = client.newCall(request)
                    continuation.invokeOnCancellation { call.cancel() }
                    call.enqueue(object : Callback {
                        override fun onFailure(call: Call, error: IOException) {
                            if (continuation.isActive) continuation.resumeWith(Result.failure(ClinicLicensingException(false)))
                        }
                        override fun onResponse(call: Call, response: Response) {
                            val result = runCatching {
                                response.use {
                                    if (it.request.url != request.url)
                                        throw ClinicLicensingException(false)
                                    val input = it.body?.byteStream() ?: throw ClinicLicensingException(false)
                                    val output = java.io.ByteArrayOutputStream()
                                    val buffer = ByteArray(1024)
                                    while (true) {
                                        val count = input.read(buffer)
                                        if (count < 0) break
                                        if (output.size() + count > MAXIMUM_REPLY) throw ClinicLicensingException(false)
                                        output.write(buffer, 0, count)
                                    }
                                    val text = output.toByteArray().toString(Charsets.UTF_8)
                                    val denial = if (!licensing) null else runCatching { json.decodeFromString<Map<String, String>>(text) }.getOrNull()
                                    // 409 policy_changed carries the current policy (exactly two fields).
                                    if (it.code == 409 && denial?.get("error") == "policy_changed" && denial.keys == setOf("error", "policy"))
                                        throw ClinicLicensingException(false, "policy_changed", denial.getValue("policy"))
                                    val code = denial?.takeIf { value -> value.size == 1 }?.get("error")
                                    if ((it.code == 401 && code == "unauthorized") ||
                                        (it.code == 403 && code in setOf("invitation_used", "invitation_unavailable", "sponsorship_inactive")))
                                        throw ClinicLicensingException(true, code)
                                    if (!it.isSuccessful) throw ClinicLicensingException(false)
                                    text
                                }
                            }
                            if (continuation.isActive) continuation.resumeWith(result)
                        }
                    })
                }
            }
        } catch (_: TimeoutCancellationException) { throw ClinicLicensingException(false) }
    }
}
