package com.healthmd.data.billing

import com.google.common.truth.Truth.assertThat
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Test

class PlaySubscriptionCancelApiTest {
    private fun fixture(test: (MockWebServer, PlaySubscriptionCancelApi) -> Unit) {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        val server = MockWebServer()
        server.useHttps(serverCertificates.sslSocketFactory(), false)
        server.start()
        try {
            val client = OkHttpClient.Builder()
                .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager).build()
            test(server, PlaySubscriptionCancelApi(client, server.url("/")))
        } finally { server.shutdown() }
    }

    @Test fun sendsBothTokensAndReportsConfirmedCancel() = fixture { server, api ->
        server.enqueue(MockResponse().setBody("""{"cancelled":true}"""))
        assertThat(runBlocking { api.cancel("sub-token", "life-token") }).isTrue()
        val request = server.takeRequest()
        assertThat(request.method).isEqualTo("POST")
        assertThat(request.path).isEqualTo("/api/health-md/play-subscription/cancel")
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertThat(body.keys).containsExactly("purchaseToken", "lifetimePurchaseToken")
        assertThat(body.getValue("purchaseToken").jsonPrimitive.content).isEqualTo("sub-token")
        assertThat(body.getValue("lifetimePurchaseToken").jsonPrimitive.content).isEqualTo("life-token")
    }

    @Test fun anythingButAConfirmedCancelIsAFailure() = fixture { server, api ->
        for (response in listOf(
            MockResponse().setBody("""{"cancelled":false}"""),
            MockResponse().setResponseCode(403).setBody("""{"cancelled":true}"""),
            MockResponse().setResponseCode(503),
            MockResponse().setResponseCode(302).setHeader("Location", server.url("/elsewhere")),
            MockResponse().setBody("not json"),
            MockResponse().setBody("{\"cancelled\":true,\"x\":\"" + "x".repeat(2_000) + "\"}"),
        )) {
            server.enqueue(response)
            assertThat(runBlocking { api.cancel("a", "b") }).isFalse()
        }
    }

    @Test fun blankOrOversizedTokensAreNeverSent() = fixture { server, api ->
        assertThat(runBlocking { api.cancel("", "b") }).isFalse()
        assertThat(runBlocking { api.cancel("a", "") }).isFalse()
        assertThat(runBlocking { api.cancel("x".repeat(30_001), "b") }).isFalse()
        assertThat(server.requestCount).isEqualTo(0)
    }
}
