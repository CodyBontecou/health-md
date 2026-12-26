package com.healthmd.domain.billing

import com.healthmd.data.billing.ClinicLicensingClient
import com.healthmd.data.billing.ClinicLicensingConfiguration
import com.healthmd.data.billing.ClinicLicensingException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ClinicLicensingClientTest {
    @Test fun onlyRecognizedLicensingDenialsClearRecoveryProof() = runBlocking {
        for ((status, body, inactive) in listOf(
            Triple(403, "", false), Triple(403, "<html>denied</html>", false),
            Triple(403, """{"error":"native_client_required"}""", false),
            Triple(403, """{"error":"invitation_unavailable"}""", true),
            Triple(403, """{"error":"invitation_used"}""", true),
            Triple(403, """{"error":"sponsorship_inactive"}""", true),
            Triple(401, """{"error":"unauthorized"}""", true),
            Triple(500, """{"error":"sponsorship_inactive"}""", false),
        )) {
            val transport = OkHttpClient.Builder().addInterceptor { chain ->
                okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(status).message("synthetic").body(body.toResponseBody()).build()
            }.build()
            try {
                val api = ClinicLicensingClient(ClinicLicensingConfiguration(
                    "https://licensing.clinic.example/", "https://licensing.clinic.example/",
                    "healthmd-clinic-access", mapOf("test" to byteArrayOf(1))), transport)
                try {
                    api.redeem("i".repeat(43), "fictional-installation", "s".repeat(43))
                    throw AssertionError("Expected failure")
                } catch (error: ClinicLicensingException) {
                    org.junit.Assert.assertEquals(inactive, error.inactive)
                }
            } finally {
                transport.dispatcher.executorService.shutdown()
                transport.connectionPool.evictAll()
            }
        }
    }

    @Test fun blockedTransportCannotKeepEnrollmentBusyAfterDeadline() = runBlocking {
        val release = CountDownLatch(1)
        val client = OkHttpClient.Builder().addInterceptor {
            release.await(3, TimeUnit.SECONDS)
            throw java.io.IOException("synthetic blocked transport")
        }.build()
        val licensing = ClinicLicensingClient(ClinicLicensingConfiguration(
            "https://licensing.clinic.example/", "https://licensing.clinic.example/",
            "healthmd-clinic-access", mapOf("test" to byteArrayOf(1))), client, 100)
        val start = System.nanoTime()
        try {
            licensing.redeem("x".repeat(43), "fictional-installation", "s".repeat(43))
            throw AssertionError("Expected a bounded network failure")
        } catch (error: ClinicLicensingException) {
            assertFalse(error.inactive)
            assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 1500)
        } finally {
            release.countDown()
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
        }
    }

    private fun client(status: Int, body: String, seen: MutableList<String> = mutableListOf()): Pair<ClinicLicensingClient, OkHttpClient> {
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val buffer = okio.Buffer(); chain.request().body?.writeTo(buffer)
            seen += chain.request().url.encodedPath + " " + buffer.readUtf8()
            okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1)
                .code(status).message("synthetic").body(body.toResponseBody()).build()
        }.build()
        return ClinicLicensingClient(ClinicLicensingConfiguration(
            "https://licensing.clinic.example/", "https://licensing.clinic.example/",
            "healthmd-clinic-access", mapOf("test" to byteArrayOf(1))), transport) to transport
    }

    @Test fun previewSendsOnlyTheCodeAndNamesEachDenial() = runBlocking {
        val code = "i".repeat(43)
        val seen = mutableListOf<String>()
        val (ok, okTransport) = client(200,
            """{"clinicName":"Example Clinic","endpointHost":"intake.clinic.example","expiresAtMilliseconds":5,"policy":"p1.x.y.z","later":true}""", seen)
        val reply = ok.preview(code)
        org.junit.Assert.assertEquals("Example Clinic", reply.clinicName)
        org.junit.Assert.assertEquals("p1.x.y.z", reply.policy)
        org.junit.Assert.assertEquals("intake.clinic.example", reply.endpointHost)
        // Display only, and only a plain host name.
        org.junit.Assert.assertEquals("intake.clinic.example",
            com.healthmd.data.billing.ClinicSponsorshipManager.displayHost("Intake.Clinic.Example"))
        listOf(null, "", "https://intake.clinic.example", "intake.clinic.example/x", "user@intake.clinic.example",
            "intake.clinic.example:443", "localhost", "intake clinic.example", "intake.clinic.example\u202e")
            .forEach { org.junit.Assert.assertNull(it, com.healthmd.data.billing.ClinicSponsorshipManager.displayHost(it)) }
        org.junit.Assert.assertEquals(listOf("""/v2/invitations/preview {"invitationCode":"$code"}"""), seen)
        okTransport.dispatcher.executorService.shutdown()
        for (denial in listOf("invitation_used", "invitation_unavailable", "sponsorship_inactive")) {
            val (api, transport) = client(403, """{"error":"$denial"}""")
            try {
                api.preview(code)
                throw AssertionError("Expected $denial")
            } catch (error: ClinicLicensingException) {
                org.junit.Assert.assertEquals(denial, error.denial)
                assertTrue(error.inactive)
            } finally { transport.dispatcher.executorService.shutdown() }
        }
    }

    @Test fun redeemAndRefreshRepliesCarryAnOptionalPolicyAndTolerateNewFields() = runBlocking {
        val (api, transport) = client(200,
            """{"grant":"v1.a.b.c","clinicName":"Example Clinic","sponsorshipID":"m","policy":"p1.a.b.c","future":{"x":1}}""")
        org.junit.Assert.assertEquals("p1.a.b.c", api.refresh("r".repeat(43), "fictional-installation").policy)
        transport.dispatcher.executorService.shutdown()
        val (old, oldTransport) = client(200, """{"grant":"v1.a.b.c","clinicName":"Example Clinic","sponsorshipID":"m"}""")
        org.junit.Assert.assertNull(old.refresh("r".repeat(43), "fictional-installation").policy)
        oldTransport.dispatcher.executorService.shutdown()
    }
}
