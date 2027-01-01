package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.APIExportClient
import com.healthmd.data.export.APIExportClientException
import com.healthmd.data.export.APIExportRequestHeader
import com.healthmd.domain.model.ExportFailureReason
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Before
import org.junit.Test

class APIExportClientTest {
    private lateinit var server: MockWebServer
    private lateinit var client: APIExportClient
    private lateinit var entitlements: com.healthmd.testing.FakeExportEntitlements

    @Before
    fun setUp() {
        val certificate = HeldCertificate.Builder()
            .addSubjectAlternativeName("localhost")
            .addSubjectAlternativeName("intake.clinic.example")
            .build()
        val serverCertificates = HandshakeCertificates.Builder()
            .heldCertificate(certificate)
            .build()
        val clientCertificates = HandshakeCertificates.Builder()
            .addTrustedCertificate(certificate.certificate)
            .build()

        server = MockWebServer()
        server.useHttps(serverCertificates.sslSocketFactory(), false)
        server.start()
        entitlements = com.healthmd.testing.FakeExportEntitlements()
        client = APIExportClient(
            OkHttpClient.Builder()
                .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager)
                // A clinic endpoint needs a real host name; it resolves here.
                .dns { listOf(java.net.InetAddress.getByName("localhost")) }
                .followRedirects(true)
                .followSslRedirects(true)
                .build(),
            entitlements
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun postsJsonWithAuthorizationAndAcceptsAny2xx() = runTest {
        server.enqueue(MockResponse().setResponseCode(202).setBody("accepted"))

        val result = client.upload(
            endpointUrl = server.url("/healthmd").toString(),
            payload = "{\"schema\":\"healthmd.api_export\"}",
            authorizationHeader = "Bearer secret",
            requestHeaders = listOf(
                APIExportRequestHeader("X-API-Key", "api-secret"),
                APIExportRequestHeader("Accept", "application/health+json"),
            ),
        )

        assertThat(result.statusCode).isEqualTo(202)
        val request = server.takeRequest()
        assertThat(request.method).isEqualTo("POST")
        assertThat(request.getHeader("Content-Type")).startsWith("application/json")
        assertThat(request.getHeader("Accept")).isEqualTo("application/health+json")
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer secret")
        assertThat(request.getHeader("X-API-Key")).isEqualTo("api-secret")
        assertThat(request.getHeader("User-Agent")).isEqualTo("Health.md Android API Export")
        assertThat(request.body.readUtf8()).contains("healthmd.api_export")
    }

    /** Lab results use this: their own type, the clinic's credential, and never a personal destination. */
    @Test
    fun clinicMessagesGoOnlyToTheClinicWithItsAuthorization() = runTest {
        val endpoint = "https://intake.clinic.example:${server.port}/upload"
        entitlements.clinicEndpoint = endpoint
        entitlements.clinicAuthorization = "Bearer clinic"
        entitlements.sponsoredEndpoint.value = endpoint
        server.enqueue(MockResponse().setResponseCode(202))
        server.enqueue(MockResponse().setResponseCode(503))

        client.sendClinicControlMessage(endpoint, "clinic-lab-results.v1", "{}")
        val request = server.takeRequest()
        assertThat(request.getHeader("X-HealthMd-Message")).isEqualTo("clinic-lab-results.v1")
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer clinic")

        val rejected = runCatching { client.sendClinicControlMessage(endpoint, "clinic-lab-results.v1", "{}") }.exceptionOrNull()
        assertThat((rejected as APIExportClientException).statusCode).isEqualTo(503)
        val other = runCatching { client.sendClinicControlMessage("https://intake.clinic.example:${server.port}/own", "clinic-lab-results.v1", "{}") }
        assertThat(other.exceptionOrNull()).isInstanceOf(APIExportClientException::class.java)
        assertThat(server.requestCount).isEqualTo(2)
    }

    @Test
    fun postsToHttpEndpoint() = runTest {
        val httpServer = MockWebServer()
        httpServer.start()
        try {
            httpServer.enqueue(MockResponse().setResponseCode(200))

            val result = client.upload(
                endpointUrl = httpServer.url("/healthmd").toString(),
                payload = "{}",
                authorizationHeader = null,
                requestHeaders = emptyList(),
            )

            assertThat(result.statusCode).isEqualTo(200)
            assertThat(httpServer.takeRequest().method).isEqualTo("POST")
        } finally {
            httpServer.shutdown()
        }
    }

    @Test
    fun rawAuthorizationOverridesConvenienceAuthorization() = runTest {
        server.enqueue(MockResponse().setResponseCode(200))

        client.upload(
            endpointUrl = server.url("/healthmd").toString(),
            payload = "{}",
            authorizationHeader = "Bearer old-token",
            requestHeaders = listOf(APIExportRequestHeader("Authorization", "Token custom-token")),
        )

        assertThat(server.takeRequest().getHeader("Authorization")).isEqualTo("Token custom-token")
    }

    @Test
    fun rejectsUnsafeHeadersBeforeSending() = runTest {
        val error = runCatching {
            client.upload(
                endpointUrl = server.url("/healthmd").toString(),
                payload = "{}",
                authorizationHeader = null,
                requestHeaders = listOf(APIExportRequestHeader("Host", "attacker.example")),
            )
        }.exceptionOrNull() as APIExportClientException

        assertThat(error.failureReason).isEqualTo(ExportFailureReason.INVALID_API_ENDPOINT)
        assertThat(error.retryable).isFalse()
        assertThat(server.requestCount).isEqualTo(0)
    }

    @Test
    fun followsRedirectAndPreservesPostFor307() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(307)
                .addHeader("Location", server.url("/collect"))
        )
        server.enqueue(MockResponse().setResponseCode(204))

        val result = client.upload(
            endpointUrl = server.url("/redirect").toString(),
            payload = "{\"schema\":\"healthmd.api_export\"}",
            authorizationHeader = "Bearer secret",
            requestHeaders = emptyList(),
        )

        assertThat(result.statusCode).isEqualTo(204)
        assertThat(server.requestCount).isEqualTo(2)
        assertThat(server.takeRequest().path).isEqualTo("/redirect")
        val redirectedRequest = server.takeRequest()
        assertThat(redirectedRequest.path).isEqualTo("/collect")
        assertThat(redirectedRequest.method).isEqualTo("POST")
        assertThat(redirectedRequest.getHeader("Authorization")).isEqualTo("Bearer secret")
        assertThat(redirectedRequest.body.readUtf8()).contains("healthmd.api_export")
    }

    @Test
    fun managedClinicDeliveryKeepsCredentialsAndResponsesScopedAfterPersonalPurchase() = runTest {
        entitlements.personalAccess = true
        entitlements.clinicEndpoint = server.url("/clinic").toString()
        entitlements.clinicAuthorization = "Bearer clinic-upload-secret"
        server.enqueue(MockResponse().setResponseCode(202).setBody("private clinic response"))
        val result = client.upload(server.url("/clinic").toString(), "{}", "Bearer unrelated-personal-secret",
            listOf(APIExportRequestHeader("X-Personal-Secret", "unrelated-secret")))
        assertThat(result.responseBodyPreview).isNull()
        val request = server.takeRequest()
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer clinic-upload-secret")
        assertThat(request.getHeader("X-Personal-Secret")).isNull()

        server.enqueue(MockResponse().setResponseCode(400).setBody("private rejection details"))
        try {
            client.upload(server.url("/clinic").toString(), "{}", null, emptyList())
            throw AssertionError("Clinic rejection was accepted")
        } catch (expected: APIExportClientException) {
            assertThat(expected.message).doesNotContain("private rejection details")
        }

        server.enqueue(MockResponse().setResponseCode(307).addHeader("Location", server.url("/other")))
        try {
            client.upload(server.url("/clinic").toString(), "{}", null, emptyList())
            throw AssertionError("Managed clinic redirect was followed after purchase")
        } catch (expected: APIExportClientException) {
            assertThat(expected.statusCode).isEqualTo(307)
        }
        assertThat(server.requestCount).isEqualTo(3)

        server.enqueue(MockResponse().setResponseCode(204))
        client.upload(server.url("/personal").toString(), "{}", "Bearer personal-secret", emptyList())
        server.takeRequest()
        server.takeRequest()
        assertThat(server.takeRequest().getHeader("Authorization")).isEqualTo("Bearer personal-secret")
    }

    @Test
    fun sponsoredDeliveryRejectsSubstitutionAndRedirectsBeforeLeakingCredentials() = runTest {
        entitlements.personalAccess = false
        entitlements.clinicEndpoint = server.url("/clinic").toString()
        try {
            client.upload(server.url("/other").toString(), "{}", "Bearer patient-secret", emptyList())
            throw AssertionError("Substituted endpoint was admitted")
        } catch (expected: com.healthmd.data.export.APIExportClientException) {
            assertThat(expected.retryable).isFalse()
        }
        assertThat(server.requestCount).isEqualTo(0)
        server.enqueue(MockResponse().setResponseCode(307).addHeader("Location", server.url("/other")))
        try {
            client.upload(server.url("/clinic").toString(), "{}", "Bearer patient-secret", emptyList())
            throw AssertionError("Clinic redirect was followed")
        } catch (expected: com.healthmd.data.export.APIExportClientException) {
            assertThat(expected.statusCode).isEqualTo(307)
        }
        assertThat(server.requestCount).isEqualTo(1)
        assertThat(server.takeRequest().path).isEqualTo("/clinic")
        entitlements.clinicEndpoint = null
        try {
            client.upload(server.url("/clinic").toString(), "{}", "Bearer patient-secret", emptyList())
            throw AssertionError("Revoked access was admitted")
        } catch (expected: com.healthmd.data.export.APIExportClientException) {
            assertThat(expected.retryable).isFalse()
        }
        assertThat(server.requestCount).isEqualTo(1)
    }
}
