package com.healthmd.data.myselfmd

import com.google.common.truth.Truth.assertThat
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

/** Synthetic values only; mirrors apps/apple/HealthMdTests/Managers/MyselfMdAPITests.swift. */
class MyselfMdApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: MyselfMdApiClient

    @Before
    fun setUp() {
        server = MockWebServer().apply { start() }
        api = MyselfMdApiClient(MyselfMdApiClient.defaultHttpClient(OkHttpClient()), server.url("/"))
    }

    @After
    fun tearDown() = server.shutdown()

    @Test
    fun `connect posts the Play purchase proof and returns the upload credential`() = runTest {
        server.enqueue(json(201, CONNECTED))

        val connection = api.connect(request(), accessToken = "at_synthetic")

        assertThat(connection.connectionId).isEqualTo("con_synthetic")
        assertThat(connection.uploadCredential).isEqualTo("mup_synthetic_0001")
        assertThat(connection.status.account.email).isEqualTo("j•••@example.com")
        val recorded = server.takeRequest()
        assertThat(recorded.method).isEqualTo("POST")
        assertThat(recorded.requestUrl!!.encodedPath).isEqualTo("/v1/connections")
        assertThat(recorded.getHeader("Authorization")).isEqualTo("Bearer at_synthetic")
        val body = Json.parseToJsonElement(recorded.body.readUtf8()).jsonObject
        assertThat(body.getValue("app").jsonPrimitive.content).isEqualTo("health_md")
        assertThat(body.getValue("device").jsonObject.getValue("platform").jsonPrimitive.content).isEqualTo("android")
        val purchase = body.getValue("purchase").jsonObject
        assertThat(purchase.getValue("store").jsonPrimitive.content).isEqualTo("google_play")
        assertThat(purchase.getValue("product_id").jsonPrimitive.content).isEqualTo("health_md_premium_yearly")
        assertThat(purchase.getValue("purchase_token").jsonPrimitive.content).isEqualTo("synthetic-token")
    }

    @Test
    fun `connect maps 401 to sign-in failed and 402 to purchase required`() = runTest {
        server.enqueue(json(401, "{}"))
        server.enqueue(json(402, "{}"))
        assertThrows(MyselfMdApiException.SignInFailed::class.java) { kotlinx.coroutines.runBlocking { api.connect(request(), "at") } }
        assertThrows(MyselfMdApiException.PurchaseRequired::class.java) { kotlinx.coroutines.runBlocking { api.connect(request(), "at") } }
    }

    @Test
    fun `connect maps a consent_required 403 to guardian consent and any other 403 to invalid`() = runTest {
        server.enqueue(
            json(
                403,
                """{"schema":"myselfmd.transport_error","error":"consent_required",""" +
                    """"reason":"guardian_consent_required","fix_url":"https://myself.md/cloud/family"}""",
            ),
        )
        server.enqueue(json(403, """{"error":"forbidden"}"""))
        assertThrows(MyselfMdApiException.ConsentRequired::class.java) { kotlinx.coroutines.runBlocking { api.connect(request(), "at") } }
        assertThrows(MyselfMdApiException.InvalidResponse::class.java) { kotlinx.coroutines.runBlocking { api.connect(request(), "at") } }
        assertThat(MyselfMdService.familyUrl(server.url("/")).encodedPath).isEqualTo("/cloud/family")
    }

    @Test
    fun `connect refuses a response whose credential is not an upload credential`() = runTest {
        server.enqueue(json(201, CONNECTED.replace("mup_synthetic_0001", "secret_admin_key")))
        assertThrows(MyselfMdApiException.InvalidResponse::class.java) { kotlinx.coroutines.runBlocking { api.connect(request(), "at") } }
    }

    @Test
    fun `status reads the account and storage, ignoring unknown fields`() = runTest {
        server.enqueue(json(200, STATUS))

        val status = api.status("mup_synthetic_0001")

        assertThat(status.storage?.availableBytes).isEqualTo(0L)
        assertThat(status.openUrl).isEqualTo("https://myself.md/apps")
        assertThat(server.takeRequest().getHeader("Authorization")).isEqualTo("Bearer mup_synthetic_0001")
    }

    @Test
    fun `status 401 is signed out, and disconnect treats 401 as already gone`() = runTest {
        server.enqueue(json(401, "{}"))
        server.enqueue(MockResponse().setResponseCode(401))
        assertThrows(MyselfMdApiException.SignedOut::class.java) { kotlinx.coroutines.runBlocking { api.status("mup_synthetic_0001") } }
        api.disconnect("mup_synthetic_0001")
        assertThat(server.takeRequest().method).isEqualTo("GET")
        assertThat(server.takeRequest().method).isEqualTo("DELETE")
    }

    @Test
    fun `a redirect is never followed with the credential`() = runTest {
        server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "https://elsewhere.invalid/"))
        assertThrows(MyselfMdApiException.InvalidResponse::class.java) { kotlinx.coroutines.runBlocking { api.status("mup_synthetic_0001") } }
        assertThat(server.requestCount).isEqualTo(1)
    }

    @Test
    fun `authorization request carries PKCE S256, the exact scope and the Google hint`() {
        val request = MyselfMdAuthorizationRequest.make("https://myself.md/auth/realms/myselfmd/protocol/openid-connect/auth".toHttpUrl())
        val url = request.authorizationUrl

        assertThat(url.queryParameter("client_id")).isEqualTo("healthmd-phone")
        assertThat(url.queryParameter("redirect_uri")).isEqualTo("healthmd://myself-md/oauth")
        assertThat(url.queryParameter("scope")).isEqualTo("myselfmd.connect")
        assertThat(url.queryParameter("resource")).isEqualTo("https://cloud.healthmd.app/v1")
        assertThat(url.queryParameter("code_challenge_method")).isEqualTo("S256")
        assertThat(url.queryParameter("code_challenge")).isEqualTo(MyselfMdAuthorizationRequest.codeChallenge(request.codeVerifier))
        assertThat(url.queryParameter("kc_idp_hint")).isEqualTo("google")
        assertThat(request.codeVerifier.length).isAtLeast(43)
    }

    @Test
    fun `web links and the oauth resource follow the server`() {
        val staging = "https://staging.example.invalid".toHttpUrl()
        assertThat(MyselfMdService.appsAndStorageUrl(staging).toString()).isEqualTo("https://staging.example.invalid/cloud/apps")
        assertThat(MyselfMdService.resource).isEqualTo(MyselfMdService.baseUrl.newBuilder().encodedPath("/v1").build().toString())
    }

    @Test
    fun `code challenge matches RFC 7636 appendix B`() {
        assertThat(MyselfMdAuthorizationRequest.codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
            .isEqualTo("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test
    fun `callback code is returned only for the matching state and redirect`() {
        val request = MyselfMdAuthorizationRequest.make("https://myself.md/auth".toHttpUrl())

        assertThat(request.code("healthmd://myself-md/oauth?code=abc&state=${request.state}")).isEqualTo("abc")
        assertThrows(MyselfMdApiException.SignInFailed::class.java) { request.code("healthmd://myself-md/oauth?code=abc&state=other") }
        assertThrows(MyselfMdApiException.SignInFailed::class.java) { request.code("healthmd://elsewhere?code=abc&state=${request.state}") }
        assertThrows(MyselfMdApiException.SignInFailed::class.java) { request.code("healthmd://myself-md/oauth?error=access_denied&state=${request.state}") }
    }

    @Test
    fun `discovery and token exchange use the issuer and send the verifier`() = runTest {
        val oauth = MyselfMdOAuthClient(OkHttpClient(), server.url("/"))
        server.enqueue(json(200, """{"authorization_endpoint":"https://myself.md/a","token_endpoint":"https://myself.md/t","issuer":"x"}"""))
        server.enqueue(json(200, """{"access_token":"at_synthetic","expires_in":300,"token_type":"Bearer"}"""))

        val endpoints = oauth.endpoints()
        val discovery = server.takeRequest()
        assertThat(discovery.requestUrl!!.encodedPath).isEqualTo("/auth/realms/myselfmd/.well-known/openid-configuration")
        assertThat(endpoints.token.toString()).isEqualTo("https://myself.md/t")

        val token = oauth.accessToken("code-1", "verifier-1", server.url("/token"))
        assertThat(token).isEqualTo("at_synthetic")
        val form = server.takeRequest().body.readUtf8()
        assertThat(form).contains("grant_type=authorization_code")
        assertThat(form).contains("code_verifier=verifier-1")
        assertThat(form).contains("client_id=healthmd-phone")
    }

    @Test
    fun `discovery refuses non-https endpoints`() = runTest {
        val oauth = MyselfMdOAuthClient(OkHttpClient(), server.url("/"))
        server.enqueue(json(200, """{"authorization_endpoint":"http://myself.md/a","token_endpoint":"https://myself.md/t"}"""))
        assertThrows(MyselfMdApiException.SignInFailed::class.java) { kotlinx.coroutines.runBlocking { oauth.endpoints() } }
    }

    @Test
    fun `secrets are redacted from toString`() {
        assertThat(MyselfMdPurchaseProof.GooglePlay("p", "synthetic-token").toString()).doesNotContain("synthetic-token")
    }

    private fun request() = MyselfMdConnectRequest(
        deviceId = "device-synthetic",
        deviceName = "Pixel (synthetic)",
        profileId = "auto-3f2a",
        profileName = "Daily notes",
        schedule = "Daily at 08:00",
        purchase = MyselfMdPurchaseProof.GooglePlay("health_md_premium_yearly", "synthetic-token"),
    )

    private fun json(code: Int, body: String) =
        MockResponse().setResponseCode(code).addHeader("Content-Type", "application/json").setBody(body)

    private companion object {
        const val STATUS = """{"account":{"display_name":"Jordan","email":"j•••@example.com"},"plan":{"tier":"free","active":true},"storage":{"used_bytes":10,"quota_bytes":10,"available_bytes":0},"backfill":{"earliest_date":null},"open_url":"https://myself.md/apps","future_field":1}"""
        const val CONNECTED = """{"connection_id":"con_synthetic","upload_credential":"mup_synthetic_0001","status":$STATUS}"""
    }

    @Test
    fun aReleaseBuildAlwaysTalksToProductionHealthMdCloud() {
        val staging = "https://myselfmd-staging.example.workers.dev"
        assertThat(MyselfMdService.resolveBaseUrl("release", staging).toString()).isEqualTo("https://cloud.healthmd.app/")
        assertThat(MyselfMdService.resolveBaseUrl("release", "https://cloud.healthmd.app").host).isEqualTo(MyselfMdService.PRODUCTION_HOST)
        assertThat(MyselfMdService.resolveBaseUrl("debug", staging).host).isEqualTo("myselfmd-staging.example.workers.dev")
        assertThat(MyselfMdService.resolveBaseUrl("e2e", staging).host).isEqualTo("myselfmd-staging.example.workers.dev")
    }
}
