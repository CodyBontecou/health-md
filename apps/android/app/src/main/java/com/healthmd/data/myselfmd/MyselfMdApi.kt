package com.healthmd.data.myselfmd

import com.healthmd.BuildConfig
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

// myself.md app API (myself.md docs/cloud/app-api.md), matching the iOS client in
// apps/apple/HealthMd/Shared/Cloud/MyselfMdAPI.swift. The OAuth access token only creates a
// connection and is never stored; everything else uses the upload-only credential (`mup_…`),
// bound to this app, this device and one automation. Health values never pass through these
// calls: uploads use the Agent Data v1 wire format unchanged.

object MyselfMdService {
    const val PRODUCTION_BASE_URL = "https://cloud.healthmd.app"
    val baseUrl: HttpUrl get() = resolveBaseUrl(BuildConfig.BUILD_TYPE, BuildConfig.MYSELFMD_BASE_URL)

    /**
     * The server a build talks to. A release build is production whatever it was built with (the
     * Gradle build already refuses a staging URL on a release); only debug and e2e builds may use
     * the configured staging server.
     */
    internal fun resolveBaseUrl(buildType: String, configured: String): HttpUrl =
        (if (buildType == "release") PRODUCTION_BASE_URL else configured).toHttpUrl()
    const val ISSUER_PATH = "auth/realms/myselfmd"
    const val CLIENT_ID = "healthmd-phone"
    const val REDIRECT_URI = "healthmd://myself-md/oauth"
    const val SCOPE = "myselfmd.connect"
    /** The OAuth resource: the API root of whichever server the build talks to (staging too). */
    val resource: String get() = baseUrl.newBuilder().encodedPath("/v1").build().toString()
    const val APP = "health_md"
    const val PLATFORM = "android"
    /** Google first on Android: skips myself.md's provider chooser (unknown hints are ignored). */
    const val GOOGLE_PROVIDER_HINT = "google"
    const val PRODUCTION_HOST = "cloud.healthmd.app"

    /** False only in debug and e2e builds pointed at a staging server (`-PMYSELFMD_BASE_URL`). */
    val usesProductionServer: Boolean get() = baseUrl.host == PRODUCTION_HOST

    /**
     * "Manage storage on myself.md" / "Open Apps and storage" when the server gave no link: the
     * Cloud apps page the server's own `fix_url` and `open_url` point to.
     */
    fun appsAndStorageUrl(base: HttpUrl = baseUrl): HttpUrl = base.newBuilder().addPathSegments("cloud/apps").build()

    /** Where a parent approves a child's myself.md: the consent error's fixed `fix_url` path. */
    fun familyUrl(base: HttpUrl = baseUrl): HttpUrl = base.newBuilder().addPathSegments("cloud/family").build()
}

/** What the app shows about the signed-in account. Health-free. */
@Serializable
data class MyselfMdConnectionStatus(
    val account: Account,
    val plan: Plan? = null,
    val storage: Storage? = null,
    val backfill: Backfill? = null,
    @SerialName("open_url") val openUrl: String? = null,
) {
    @Serializable
    data class Account(
        @SerialName("display_name") val displayName: String? = null,
        /** Masked by the server (`s•••@example.com`). */
        val email: String? = null,
    )

    @Serializable
    data class Plan(val tier: String, val active: Boolean)

    @Serializable
    data class Storage(
        @SerialName("used_bytes") val usedBytes: Long,
        @SerialName("quota_bytes") val quotaBytes: Long,
        @SerialName("available_bytes") val availableBytes: Long,
    )

    @Serializable
    data class Backfill(
        /** Oldest owner date the plan accepts; null means no limit. */
        @SerialName("earliest_date") val earliestDate: String? = null,
    )
}

/** Proof of Health.md's own Google Play purchase, required to connect (app API §2). */
/** The purchase myself.md checks before connecting (app API `purchase`). */
sealed interface MyselfMdPurchaseProof {
    fun toJson(): JsonObject

    /** A Google Play purchase of the app's own product: what release builds send. */
    data class GooglePlay(val productId: String, val purchaseToken: String) : MyselfMdPurchaseProof {
        override fun toJson() = buildJsonObject {
            put("store", "google_play")
            put("product_id", productId)
            put("purchase_token", purchaseToken)
        }

        override fun toString(): String = "GooglePlay(productId=$productId, purchaseToken=<redacted>)"
    }

    /**
     * A test purchase, which only non-production myself.md servers accept. Debug and e2e builds
     * pointed at staging send it, because staging can't verify Play purchases.
     */
    data class Test(val productId: String, val reference: String) : MyselfMdPurchaseProof {
        override fun toJson() = buildJsonObject {
            put("store", "test")
            put("product_id", productId)
            put("reference", reference)
            put("expires_at", JsonNull)
        }
    }

    companion object {
        fun from(proof: com.healthmd.domain.repository.StorePurchaseProof): MyselfMdPurchaseProof =
            GooglePlay(proof.productId, proof.purchaseToken)

        /** The product staging accepts for Health.md test purchases. */
        const val TEST_PRODUCT_ID = "com.codybontecou.obsidianhealth.unlock"
    }
}

data class MyselfMdConnectRequest(
    val deviceId: String,
    val deviceName: String,
    val profileId: String,
    val profileName: String,
    /** Human schedule summary, e.g. "Daily at 08:00" or "On demand". */
    val schedule: String,
    val purchase: MyselfMdPurchaseProof,
) {
    fun toJson() = buildJsonObject {
        put("app", MyselfMdService.APP)
        put("device", buildJsonObject {
            put("id", deviceId)
            put("name", deviceName)
            put("platform", MyselfMdService.PLATFORM)
        })
        put("profile", buildJsonObject {
            put("id", profileId)
            put("name", profileName)
            put("schedule", schedule)
        })
        put("purchase", purchase.toJson())
    }
}

class MyselfMdConnection(
    val connectionId: String,
    val uploadCredential: String,
    val status: MyselfMdConnectionStatus,
) {
    override fun toString(): String = "MyselfMdConnection(connectionId=$connectionId, uploadCredential=<redacted>)"
}

sealed class MyselfMdApiException(message: String) : IOException(message) {
    /** No Health.md paid plan the server accepts (HTTP 402). */
    class PurchaseRequired : MyselfMdApiException("purchase required")
    /** The upload credential is unknown, revoked, replaced or idle for 30 days (HTTP 401). */
    class SignedOut : MyselfMdApiException("signed out")
    /** The sign-in was refused or expired before connecting. */
    class SignInFailed : MyselfMdApiException("sign-in failed")

    /** The person closed the sign-in page; not an error to show. */
    class Cancelled : MyselfMdApiException("cancelled")

    /** Google Play couldn't be asked about the purchase. */
    class StoreUnavailable : MyselfMdApiException("store unavailable")

    /** A child whose parent or guardian hasn't approved myself.md yet (HTTP 403 `consent_required`). */
    class ConsentRequired : MyselfMdApiException("guardian consent required")
    class Network(cause: IOException) : MyselfMdApiException("network: ${cause.javaClass.simpleName}")
    class InvalidResponse(val status: Int?) : MyselfMdApiException("invalid response $status")
}

/** The answer to a clinic connection report. */
sealed interface MyselfMdClinicReportResult {
    data object Stored : MyselfMdClinicReportResult
    /** 400/413: the body breaks the schema; don't send the same body again. */
    data class Refused(val message: String) : MyselfMdClinicReportResult
}

/** HTTP client for the connection routes. Stateless: callers pass the token or credential. */
class MyselfMdApiClient(
    private val httpClient: OkHttpClient,
    private val baseUrl: HttpUrl = MyselfMdService.baseUrl,
) {
    /** `POST /v1/connections` with the short-lived OAuth access token. */
    suspend fun connect(request: MyselfMdConnectRequest, accessToken: String): MyselfMdConnection {
        val (status, body) = send(
            request(listOf("v1", "connections"), accessToken)
                .post(request.toJson().toString().toRequestBody(JSON)),
        )
        return when (status) {
            200, 201 -> {
                val decoded = runCatching { json.decodeFromString(ConnectResponse.serializer(), body) }.getOrNull()
                    ?.takeIf { isPlausibleCredential(it.uploadCredential) && it.connectionId.isNotBlank() }
                    ?: throw MyselfMdApiException.InvalidResponse(status)
                MyselfMdConnection(decoded.connectionId, decoded.uploadCredential, decoded.status)
            }
            401 -> throw MyselfMdApiException.SignInFailed()
            402 -> throw MyselfMdApiException.PurchaseRequired()
            403 -> if (com.healthmd.data.export.MyselfMdTransportError.isConsentRequired(body.encodeToByteArray())) {
                throw MyselfMdApiException.ConsentRequired()
            } else {
                throw MyselfMdApiException.InvalidResponse(status)
            }
            else -> throw MyselfMdApiException.InvalidResponse(status)
        }
    }

    /** `GET /v1/connection` with the upload credential. */
    suspend fun status(credential: String): MyselfMdConnectionStatus {
        val (status, body) = send(request(listOf("v1", "connection"), credential).get())
        return when (status) {
            200 -> runCatching { json.decodeFromString(MyselfMdConnectionStatus.serializer(), body) }.getOrNull()
                ?: throw MyselfMdApiException.InvalidResponse(status)
            401 -> throw MyselfMdApiException.SignedOut()
            else -> throw MyselfMdApiException.InvalidResponse(status)
        }
    }

    /** `PUT /v1/connection/purchase` after a renewal, restore or upgrade. */
    suspend fun refreshPurchase(proof: MyselfMdPurchaseProof, credential: String) {
        val (status, _) = send(
            request(listOf("v1", "connection", "purchase"), credential)
                .put(proof.toJson().toString().toRequestBody(JSON)),
        )
        when (status) {
            200, 204 -> Unit
            401 -> throw MyselfMdApiException.SignedOut()
            402 -> throw MyselfMdApiException.PurchaseRequired()
            else -> throw MyselfMdApiException.InvalidResponse(status)
        }
    }

    /**
     * `PUT /v1/connection/clinics`: the whole list of this phone's clinic daily connections for
     * this cloud connection (no health values). An empty list clears it. Idempotent.
     */
    suspend fun reportClinics(body: String, credential: String): MyselfMdClinicReportResult {
        val (status, answer) = send(
            request(listOf("v1", "connection", "clinics"), credential).put(body.toRequestBody(JSON)),
        )
        return when (status) {
            200, 204 -> MyselfMdClinicReportResult.Stored
            400, 413 -> MyselfMdClinicReportResult.Refused(
                runCatching { json.parseToJsonElement(answer).jsonObject["message"]?.jsonPrimitive?.content }
                    .getOrNull()?.take(200) ?: "HTTP $status",
            )
            401 -> throw MyselfMdApiException.SignedOut()
            else -> throw MyselfMdApiException.InvalidResponse(status)
        }
    }

    /** `DELETE /v1/connection`: stops uploads from this automation. Data stays; 401 = already gone. */
    suspend fun disconnect(credential: String) {
        val (status, _) = send(request(listOf("v1", "connection"), credential).delete())
        if (status != 200 && status != 204 && status != 401) throw MyselfMdApiException.InvalidResponse(status)
    }

    private fun request(path: List<String>, bearer: String): Request.Builder {
        val url = baseUrl.newBuilder().apply { path.forEach(::addPathSegment) }.build()
        return Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $bearer")
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
    }

    private suspend fun send(builder: Request.Builder): Pair<Int, String> = withContext(Dispatchers.IO) {
        try {
            httpClient.newCall(builder.build()).execute().use { response ->
                // Bodies are small JSON; cap what is read so a bad server can't exhaust memory.
                response.code to (response.body.source().let { source ->
                    source.request(MAX_BODY_BYTES)
                    source.buffer.readUtf8(minOf(source.buffer.size, MAX_BODY_BYTES))
                })
            }
        } catch (error: MyselfMdApiException) {
            throw error
        } catch (error: IOException) {
            throw MyselfMdApiException.Network(error)
        }
    }

    @Serializable
    private data class ConnectResponse(
        @SerialName("connection_id") val connectionId: String,
        @SerialName("upload_credential") val uploadCredential: String,
        val status: MyselfMdConnectionStatus,
    )

    companion object {
        private val JSON = "application/json".toMediaType()
        private const val MAX_BODY_BYTES = 64L * 1024
        internal val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

        fun isPlausibleCredential(value: String): Boolean =
            value.startsWith("mup_") && value.length in 8..256 && value.all { it.code in 0x21..0x7E }

        /** No redirects: a credential must never follow a redirect to another host. */
        fun defaultHttpClient(base: OkHttpClient = OkHttpClient()): OkHttpClient = base.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .callTimeout(30, TimeUnit.SECONDS)
            .build()
    }
}

// MARK: Sign in (OAuth 2.0 authorization code + PKCE S256)

class MyselfMdAuthorizationRequest private constructor(
    val authorizationUrl: HttpUrl,
    val state: String,
    val codeVerifier: String,
) {
    /** The authorization code from the redirect, after checking `state`; else [MyselfMdApiException.SignInFailed]. */
    fun code(callback: String): String {
        if (!callback.startsWith(MyselfMdService.REDIRECT_URI)) throw MyselfMdApiException.SignInFailed()
        val query = callback.substringAfter('?', "")
        // Parse with a placeholder https URL so OkHttp decodes the query the same way.
        val url = "https://callback.invalid/?$query".toHttpUrlOrNull() ?: throw MyselfMdApiException.SignInFailed()
        if (url.queryParameter("state") != state) throw MyselfMdApiException.SignInFailed()
        return url.queryParameter("code")?.takeIf { it.isNotEmpty() } ?: throw MyselfMdApiException.SignInFailed()
    }

    override fun toString(): String = "MyselfMdAuthorizationRequest(<redacted>)"

    companion object {
        fun make(
            authorizationEndpoint: HttpUrl,
            providerHint: String? = MyselfMdService.GOOGLE_PROVIDER_HINT,
            random: SecureRandom = SecureRandom(),
        ): MyselfMdAuthorizationRequest {
            val verifier = randomUrlSafe(32, random)
            val state = randomUrlSafe(16, random)
            val url = authorizationEndpoint.newBuilder()
                .addQueryParameter("response_type", "code")
                .addQueryParameter("client_id", MyselfMdService.CLIENT_ID)
                .addQueryParameter("redirect_uri", MyselfMdService.REDIRECT_URI)
                .addQueryParameter("scope", MyselfMdService.SCOPE)
                .addQueryParameter("resource", MyselfMdService.resource)
                .addQueryParameter("state", state)
                .addQueryParameter("code_challenge", codeChallenge(verifier))
                .addQueryParameter("code_challenge_method", "S256")
                .apply { providerHint?.let { addQueryParameter("kc_idp_hint", it) } }
                .build()
            return MyselfMdAuthorizationRequest(url, state, verifier)
        }

        fun codeChallenge(verifier: String): String =
            base64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

        private fun randomUrlSafe(bytes: Int, random: SecureRandom): String =
            base64Url(ByteArray(bytes).also(random::nextBytes))

        private fun base64Url(data: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(data)
    }
}

class MyselfMdOAuthClient(
    private val httpClient: OkHttpClient,
    private val baseUrl: HttpUrl = MyselfMdService.baseUrl,
) {
    data class Endpoints(val authorization: HttpUrl, val token: HttpUrl)

    @Serializable
    private data class Discovery(
        @SerialName("authorization_endpoint") val authorizationEndpoint: String,
        @SerialName("token_endpoint") val tokenEndpoint: String,
    )

    @Serializable
    private data class TokenResponse(@SerialName("access_token") val accessToken: String)

    suspend fun endpoints(): Endpoints {
        val url = baseUrl.newBuilder()
            .addPathSegments(MyselfMdService.ISSUER_PATH)
            .addPathSegments(".well-known/openid-configuration")
            .build()
        val body = fetch(Request.Builder().url(url).get().build())
        val discovery = runCatching { MyselfMdApiClient.json.decodeFromString(Discovery.serializer(), body) }.getOrNull()
        val authorization = discovery?.authorizationEndpoint?.toHttpUrlOrNull()
        val token = discovery?.tokenEndpoint?.toHttpUrlOrNull()
        // As on iOS: both endpoints must be https (the discovery document itself came over https).
        if (authorization == null || token == null || !authorization.isHttps || !token.isHttps) {
            throw MyselfMdApiException.SignInFailed()
        }
        return Endpoints(authorization, token)
    }

    /** Exchanges the code for the 5-minute connect-only access token; the caller must not store it. */
    suspend fun accessToken(code: String, verifier: String, tokenEndpoint: HttpUrl): String {
        val form: RequestBody = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("code", code)
            .add("redirect_uri", MyselfMdService.REDIRECT_URI)
            .add("client_id", MyselfMdService.CLIENT_ID)
            .add("code_verifier", verifier)
            .add("resource", MyselfMdService.resource)
            .build()
        val body = fetch(Request.Builder().url(tokenEndpoint).post(form).build())
        return runCatching { MyselfMdApiClient.json.decodeFromString(TokenResponse.serializer(), body) }.getOrNull()
            ?.accessToken?.takeIf { it.isNotBlank() }
            ?: throw MyselfMdApiException.SignInFailed()
    }

    private suspend fun fetch(request: Request): String = withContext(Dispatchers.IO) {
        try {
            httpClient.newCall(request).execute().use { response ->
                if (response.code != 200) throw MyselfMdApiException.SignInFailed()
                val source = response.body.source()
                source.request(64L * 1024)
                source.buffer.readUtf8(minOf(source.buffer.size, 64L * 1024))
            }
        } catch (error: MyselfMdApiException) {
            throw error
        } catch (error: IOException) {
            throw MyselfMdApiException.Network(error)
        }
    }
}
