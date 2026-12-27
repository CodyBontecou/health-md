package com.healthmd.testing

import com.healthmd.BuildConfig
import com.healthmd.data.myselfmd.MyselfMdService
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/**
 * A synthetic myself.md for the e2e build (Apple's `MyselfMdTestServer.swift`): with
 * `UITEST_MYSELFMD=<scenario>` the app's myself.md requests are answered on the device and never
 * reach a network. Sign-in skips the browser, connecting returns a synthetic upload credential,
 * and uploads answer with the scenario's receipt; request bodies are never read or kept.
 *
 * `staging` answers nothing locally: the build talks to the server it was built for
 * (`-PMYSELFMD_BASE_URL`), with the real sign-in page.
 */
object MyselfMdTestServer {
    const val CONNECTED = "connected"
    const val SIGNED_OUT = "signed_out"
    const val STORAGE_FULL = "storage_full"
    const val CONSENT_REQUIRED = "consent_required"
    const val CONSENT_REQUIRED_CONNECT = "consent_required_connect"
    /** Refuses history (`Myselfmd-Upload: backfill`) as older than the plan keeps; the run's own days go through. */
    const val HISTORY_LIMIT = "history_limit"
    const val STAGING = "staging"

    val SCENARIOS = setOf(CONNECTED, SIGNED_OUT, STORAGE_FULL, CONSENT_REQUIRED, CONSENT_REQUIRED_CONNECT, HISTORY_LIMIT, STAGING)

    const val SYNTHETIC_CREDENTIAL = "mup_syntheticSYNTHETICsyntheticSYNTHETIC0123"

    /** The active scenario, from test mode; null outside the e2e build or without the key. */
    val scenario: String?
        get() = if (BuildConfig.TEST_MODE_AVAILABLE) TestMode.scenario?.myselfMd else null

    /** Whether myself.md is answered on the device (every scenario but `staging`). */
    val answersLocally: Boolean get() = scenario.let { it != null && it != STAGING }

    /** The redirect the browser would deliver, for the synthetic sign-in. */
    fun syntheticCallback(state: String): String =
        "${MyselfMdService.REDIRECT_URI}?code=synthetic-code&state=$state"

    /** Answers myself.md requests locally while [answersLocally]; everything else passes through. */
    val interceptor = Interceptor { chain ->
        val request = chain.request()
        val scenario = scenario
        if (scenario == null || scenario == STAGING || request.url.host != MyselfMdService.baseUrl.host) {
            return@Interceptor chain.proceed(request)
        }
        val path = request.url.encodedPath
        val (code, body) = when {
            path.endsWith("/.well-known/openid-configuration") -> 200 to discovery()
            path.endsWith("/protocol/openid-connect/token") -> 200 to """{"access_token":"synthetic-access-token","token_type":"Bearer","expires_in":300}"""
            path == "/v1/connections" && request.method == "POST" ->
                if (scenario == CONSENT_REQUIRED_CONNECT) 403 to consentError() else 201 to connectResponse()
            path == "/v1/connection" && request.method == "GET" ->
                if (scenario == SIGNED_OUT) 401 to transportError("unauthorized", "signed_out", null) else 200 to status()
            path == "/v1/connection" && request.method == "DELETE" -> 204 to ""
            path == "/v1/connection/purchase" -> 204 to ""
            path == "/v1/ingest" -> when (scenario) {
                SIGNED_OUT -> 401 to transportError("unauthorized", "signed_out", null)
                STORAGE_FULL -> 403 to transportError("quota_exceeded", "storage_full", "${MyselfMdService.baseUrl}cloud/apps")
                CONSENT_REQUIRED -> 403 to consentError()
                HISTORY_LIMIT -> if (request.header("Myselfmd-Upload") == "backfill") {
                    403 to transportError("history_limit", "history_limit", "${MyselfMdService.baseUrl}cloud/apps")
                } else {
                    200 to acceptedReceipt()
                }
                else -> 200 to acceptedReceipt()
            }
            else -> 404 to """{"error":"not_found"}"""
        }
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("Synthetic")
            .body(body.toResponseBody("application/json".toMediaType()))
            .build()
    }

    private fun discovery(): String {
        val issuer = "${MyselfMdService.baseUrl}${MyselfMdService.ISSUER_PATH}"
        return """{"issuer":"$issuer","authorization_endpoint":"$issuer/protocol/openid-connect/auth",""" +
            """"token_endpoint":"$issuer/protocol/openid-connect/token"}"""
    }

    private fun status(): String =
        """{"account":{"display_name":"Jordan","email":"j•••@example.com"},"plan":{"tier":"included","active":true},""" +
            """"storage":{"used_bytes":1048576,"quota_bytes":1073741824,"available_bytes":1072693248},""" +
            """"open_url":"${MyselfMdService.baseUrl}cloud/apps"}"""

    private fun connectResponse(): String =
        """{"connection_id":"conn_synthetic","upload_credential":"$SYNTHETIC_CREDENTIAL","status":${status()}}"""

    private fun consentError(): String =
        transportError("consent_required", "guardian_consent_required", "${MyselfMdService.baseUrl}cloud/family")

    private fun transportError(error: String, reason: String, fixUrl: String?): String =
        """{"schema":"myselfmd.transport_error","schema_version":1,"error":"$error","reason":"$reason",""" +
            """"fix_url":${fixUrl?.let { "\"$it\"" } ?: "null"}}"""

    private fun acceptedReceipt(): String =
        """{"schema":"healthmd.agent_ingest_response","schema_version":1,"outcome":"accepted",""" +
            """"stored":{"revision_id":"${"0".repeat(64)}","byte_count":1,"completeness":{"type":"complete"}}}"""
}
