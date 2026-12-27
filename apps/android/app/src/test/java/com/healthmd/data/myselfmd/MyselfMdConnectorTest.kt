package com.healthmd.data.myselfmd

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.StorePurchaseProof
import com.healthmd.domain.repository.StoreUnavailableException
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertThrows
import org.junit.Test

/** Synthetic only: a made-up account, credential and purchase token, answered in process. */
class MyselfMdConnectorTest {
    private val base = "https://myself.md/".toHttpUrl()
    private val profileId = "6f1c2b3a-0000-4000-8000-000000000002"
    private val credential = "mup_syntheticSYNTHETICsyntheticSYNTHETIC0456"
    private val requests = mutableListOf<Pair<Request, String>>()
    private var connectCode = 201
    private val store = FakeStore()
    private val broker = MyselfMdAuthorizationBroker()

    private val http = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
        val request = chain.request()
        val body = request.body?.let { Buffer().also(it::writeTo).readUtf8() }.orEmpty()
        requests += request to body
        val path = request.url.encodedPath
        val (code, json) = when {
            path.endsWith("openid-configuration") ->
                200 to """{"authorization_endpoint":"https://myself.md/auth/realms/myselfmd/protocol/openid-connect/auth","token_endpoint":"https://myself.md/auth/realms/myselfmd/protocol/openid-connect/token"}"""
            path.endsWith("/token") -> 200 to """{"access_token":"synthetic-access-token"}"""
            path == "/v1/connections" && connectCode == 403 -> 403 to
                """{"schema":"myselfmd.transport_error","schema_version":1,"error":"consent_required","reason":"guardian_consent_required","fix_url":null}"""
            path == "/v1/connections" -> connectCode to
                """{"connection_id":"conn_synthetic","upload_credential":"$credential","status":{"account":{"display_name":"Jordan","email":"j•••@example.com"}}}"""
            path == "/v1/connection" -> 204 to ""
            else -> 404 to "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("")
            .body(json.toResponseBody("application/json".toMediaType())).build()
    }).build()

    private fun connector(proof: StorePurchaseProof? = StorePurchaseProof("health_md_premium_yearly", "synthetic-token")): MyselfMdConnector {
        val purchases = mockk<PurchaseRepository>(relaxed = true)
        coEvery { purchases.cloudPurchaseProof() } returns proof
        return MyselfMdConnector(store, MyselfMdApiClient(http, base), MyselfMdOAuthClient(http, base), broker, purchases)
    }

    /** Plays the browser: answers the sign-in page with its own `state`. */
    private suspend fun signIn(connector: MyselfMdConnector) = kotlinx.coroutines.coroutineScope {
        val connecting = async { connector.connect(profileId, "Morning", "Every 1 day(s) at 08:00", nowMillis = 1_000L) }
        val url = broker.launches.first().toHttpUrl()
        broker.complete("${MyselfMdService.REDIRECT_URI}?code=synthetic-code&state=${url.queryParameter("state")}")
        connecting.await() to url
    }

    @Test
    fun connectsWithGooglePlayProofAndKeepsOnlyTheUploadCredential() = runTest {
        val (connection, url) = signIn(connector())

        assertThat(url.queryParameter("kc_idp_hint")).isEqualTo("google")
        assertThat(connection.connectionId).isEqualTo("conn_synthetic")
        assertThat(store.credential(profileId)).isEqualTo(credential)
        assertThat(store.records.value.getValue(profileId).accountLabel).isEqualTo("j•••@example.com")
        val (connect, body) = requests.single { it.first.url.encodedPath == "/v1/connections" }
        assertThat(connect.header("Authorization")).isEqualTo("Bearer synthetic-access-token")
        val json = Json.parseToJsonElement(body).jsonObject
        assertThat(json.getValue("purchase").jsonObject.getValue("store").jsonPrimitive.content).isEqualTo("google_play")
        assertThat(json.getValue("profile").jsonObject.getValue("id").jsonPrimitive.content).isEqualTo(profileId)
    }

    @Test
    fun signingInAgainKeepsTheHistoryPlanAndItsProgress() = runTest {
        signIn(connector())
        store.update(profileId) {
            it.copy(
                historyRange = MyselfMdHistoryRange.YEAR, historyQueuedAtMillis = 1,
                historyFrom = "2025-12-22", historyNext = "2026-06-01", signedOutAtMillis = 2,
            )
        }

        signIn(connector())

        val record = store.records.value.getValue(profileId)
        assertThat(record.isSignedOut).isFalse()
        assertThat(record.historyRange).isEqualTo(MyselfMdHistoryRange.YEAR)
        assertThat(record.historyQueuedAtMillis).isEqualTo(1)
        assertThat(record.historyFrom).isEqualTo("2025-12-22")
        assertThat(record.historyNext).isEqualTo("2026-06-01")
    }

    @Test
    fun stagingDebugBuildsSendATestPurchaseAndNoProviderHint() = runTest {
        val connector = connector(proof = null).apply {
            usesProductionServer = { false }
            isReleaseBuild = false
        }
        val (_, url) = signIn(connector)

        assertThat(url.queryParameter("kc_idp_hint")).isNull()
        val purchase = Json.parseToJsonElement(requests.single { it.first.url.encodedPath == "/v1/connections" }.second)
            .jsonObject.getValue("purchase").jsonObject
        assertThat(purchase.getValue("store").jsonPrimitive.content).isEqualTo("test")
        assertThat(purchase.getValue("product_id").jsonPrimitive.content).isEqualTo(MyselfMdPurchaseProof.TEST_PRODUCT_ID)
    }

    @Test
    fun releaseBuildsNeverSendATestPurchase() = runTest {
        val connector = connector(proof = null).apply {
            usesProductionServer = { false }
            isReleaseBuild = true
        }
        assertThrows(MyselfMdApiException.PurchaseRequired::class.java) {
            kotlinx.coroutines.runBlocking { connector.connect(profileId, "Morning", "On demand") }
        }
        assertThat(requests).isEmpty()
    }

    @Test
    fun withoutAPurchaseNoSignInPageOpens() = runTest {
        val connector = connector(proof = null)
        assertThrows(MyselfMdApiException.PurchaseRequired::class.java) {
            kotlinx.coroutines.runBlocking { connector.connect(profileId, "Morning", "On demand") }
        }
        assertThat(requests).isEmpty()
        assertThat(broker.isWaiting).isFalse()
    }

    @Test
    fun playUnavailableIsItsOwnError() = runTest {
        val purchases = mockk<PurchaseRepository>(relaxed = true)
        coEvery { purchases.cloudPurchaseProof() } throws StoreUnavailableException()
        val connector = MyselfMdConnector(store, MyselfMdApiClient(http, base), MyselfMdOAuthClient(http, base), broker, purchases)
        assertThrows(MyselfMdApiException.StoreUnavailable::class.java) {
            kotlinx.coroutines.runBlocking { connector.connect(profileId, "Morning", "On demand") }
        }
    }

    @Test
    fun aClosedSignInPageCancelsWithoutSavingAnything() = runTest {
        val connector = connector()
        val connecting = async { runCatching { connector.connect(profileId, "Morning", "On demand") } }
        broker.launches.first()
        broker.fail()

        assertThat(connecting.await().exceptionOrNull()).isInstanceOf(MyselfMdApiException.Cancelled::class.java)
        assertThat(store.records.value).isEmpty()
    }

    @Test
    fun aRedirectWithAnotherStateIsRefused() = runTest {
        val connector = connector()
        val connecting = async { runCatching { connector.connect(profileId, "Morning", "On demand") } }
        broker.launches.first()
        broker.complete("${MyselfMdService.REDIRECT_URI}?code=synthetic-code&state=someone-else")

        assertThat(connecting.await().exceptionOrNull()).isInstanceOf(MyselfMdApiException.SignInFailed::class.java)
        assertThat(store.records.value).isEmpty()
    }

    @Test
    fun consentRequiredOnConnectStoresNothing() = runTest {
        connectCode = 403
        val result = runCatching { signIn(connector()) }
        assertThat(result.exceptionOrNull()).isInstanceOf(MyselfMdApiException.ConsentRequired::class.java)
        assertThat(store.credential(profileId)).isNull()
    }

    @Test
    fun stopSendingForgetsLocallyThenRevokes() = runTest {
        store.save(profileId, MyselfMdConnectionRecord("conn_synthetic", "j•••@example.com", 1L), credential)

        connector().disconnect(profileId)

        assertThat(store.records.value).isEmpty()
        val revoke = requests.single().first
        assertThat(revoke.method).isEqualTo("DELETE")
        assertThat(revoke.header("Authorization")).isEqualTo("Bearer $credential")
    }

    @Test
    fun aRedirectNobodyWaitsForIsDropped() {
        assertThat(broker.complete("${MyselfMdService.REDIRECT_URI}?code=x&state=y")).isFalse()
    }

    private class FakeStore : MyselfMdConnectionStore {
        private val credentials = mutableMapOf<String, String>()
        override val records = MutableStateFlow<Map<String, MyselfMdConnectionRecord>>(emptyMap())
        override fun deviceId() = "device-synthetic"
        override fun credential(profileId: String) = credentials[profileId]
        override fun save(profileId: String, record: MyselfMdConnectionRecord, credential: String) {
            credentials[profileId] = credential
            records.value = records.value + (profileId to record)
        }
        override fun update(profileId: String, transform: (MyselfMdConnectionRecord) -> MyselfMdConnectionRecord) {
            val record = records.value[profileId] ?: return
            records.value = records.value + (profileId to transform(record))
        }
        override fun remove(profileId: String) {
            credentials -= profileId
            records.value = records.value - profileId
        }
    }
}
