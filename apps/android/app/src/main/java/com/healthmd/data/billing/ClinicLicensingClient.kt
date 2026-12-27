package com.healthmd.data.billing

import com.healthmd.domain.billing.ClinicExportAuthorization
import com.healthmd.domain.billing.ClinicGrantVerifier
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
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
    /** Revision 2: the signed clinic policy (`p1`); absent from older services. */
    val policy: String? = null,
)

/** `POST /v2/invitations/preview`: what the patient sees before agreeing. Creates nothing. */
@Serializable
data class ClinicPreviewReply(
    val clinicName: String,
    val expiresAtMilliseconds: Long,
    val policy: String? = null,
    /** Display only: the endpoint that counts is the one in the signed grant. */
    val endpointHost: String? = null,
)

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
}

/** Dedicated ephemeral client: no shared interceptors, cookies, credentials or redirect handling. */
class ClinicLicensingClient internal constructor(
    private val configuration: ClinicLicensingConfiguration,
    private val client: OkHttpClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .callTimeout(15, TimeUnit.SECONDS).build(),
    private val requestTimeoutMilliseconds: Long = 15_000,
) : ClinicLicensingAPI {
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

    private suspend fun post(path: String, body: Map<String, String>): String =
        post(path, JsonObject(body.mapValues { JsonPrimitive(it.value) }))

    private suspend fun post(path: String, body: JsonObject): String {
        val request = Request.Builder().url(configuration.baseURL + path)
            .header("Accept", "application/json").header("Cache-Control", "no-store")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        try {
            // Async cancellation bounds UI wait even if system DNS cannot be interrupted.
            return withTimeout(requestTimeoutMilliseconds) {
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
                                    if (it.request.url.toString() != configuration.baseURL + path)
                                        throw ClinicLicensingException(false)
                                    val input = it.body?.byteStream() ?: throw ClinicLicensingException(false)
                                    val output = java.io.ByteArrayOutputStream()
                                    val buffer = ByteArray(1024)
                                    while (true) {
                                        val count = input.read(buffer)
                                        if (count < 0) break
                                        if (output.size() + count > 16384) throw ClinicLicensingException(false)
                                        output.write(buffer, 0, count)
                                    }
                                    val text = output.toByteArray().toString(Charsets.UTF_8)
                                    val denial = runCatching { json.decodeFromString<Map<String, String>>(text) }.getOrNull()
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
