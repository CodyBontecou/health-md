package com.healthmd.clinic

import com.healthmd.data.billing.ClinicAwareEntitlementRepository
import com.healthmd.data.drive.GoogleDriveSelectionStore
import com.healthmd.data.export.APIExportClient
import com.healthmd.data.export.APIExportClientException
import com.healthmd.data.export.APIExportRequestHeader
import com.healthmd.data.scheduler.ExportScheduler
import com.healthmd.data.scheduler.ScheduleEnabledController
import com.healthmd.data.scheduler.ScheduleEnabledResult
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.billing.ClinicRequestKey
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Reproductions of the 2026-12-27 review's HIGH findings on Android (fix spec S1, S8, S9; S3 is in
 * ClinicSyncDoorbellManagerTest). Fictional clinic, synthetic keys, loopback network only.
 */
class ClinicReviewHighFindingsTest {
    private val host = "intake.clinic.example"

    /** S1: a paying patient's send to the clinic endpoint without consent never transmits. */
    @Test fun paidAccessNeverBypassesClinicConsentOrAnExpiredGrant() = runTest {
        val certificate = HeldCertificate.Builder().commonName(host).addSubjectAlternativeName(host).build()
        val server = MockWebServer()
        server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
        server.start()
        val clientTLS = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        val transport = OkHttpClient.Builder().sslSocketFactory(clientTLS.sslSocketFactory(), clientTLS.trustManager)
            .dns(object : Dns { override fun lookup(hostname: String) = listOf(InetAddress.getLoopbackAddress()) }).build()
        try {
            val fixtures = ClinicTestFixtures(endpoint = "https://$host:${server.port}/upload")
            val licensing = fixtures.API()
            val manager = fixtures.manager(backgroundScope, licensing)
            fixtures.join(manager)
            assertTrue(manager.status.value.active)
            assertFalse(manager.status.value.sharingAuthorized)
            val personal = ClinicTestFixtures.Personal(unlocked = true)
            val entitlements = ClinicAwareEntitlementRepository(personal, manager)
            // Admission check used by schedules and automations.
            assertFalse(entitlements.verifyExportAccess(ExportTarget.API_ENDPOINT, fixtures.endpoint))
            val uploader = APIExportClient(transport, entitlements)
            suspend fun upload() = uploader.upload(fixtures.endpoint, "{\"synthetic\":true}", "Bearer personal",
                listOf(APIExportRequestHeader("X-Personal", "private")))
            try { upload(); fail("No consent: nothing may be sent") }
            catch (error: APIExportClientException) { assertEquals(ExportFailureReason.PAYWALL_REQUIRED, error.failureReason) }

            // With consent the send goes with clinic rules only (no personal credential or headers).
            manager.setSharingAuthorized(true)
            server.enqueue(MockResponse().setResponseCode(202))
            upload()
            val request = server.takeRequest(2, TimeUnit.SECONDS)!!
            assertEquals("Bearer ${ClinicRequestKey.deriveUpload(ClinicTestFixtures.CODE)}", request.getHeader("Authorization"))
            assertEquals(null, request.getHeader("X-Personal"))

            // The grant expires (offline, no refresh): a paying patient still sends nothing.
            fixtures.now += 2 * 86_400_000L
            licensing.offline = true
            try { upload(); fail("Expired grant: nothing may be sent") }
            catch (error: APIExportClientException) { assertEquals(ExportFailureReason.PAYWALL_REQUIRED, error.failureReason) }
            assertFalse(entitlements.verifyExportAccess(ExportTarget.API_ENDPOINT, fixtures.endpoint))
            assertEquals(1, server.requestCount)

            // Back online: the renewed grant is the same connection, so consent still stands.
            licensing.offline = false
            server.enqueue(MockResponse().setResponseCode(202))
            upload()
            assertEquals(2, server.requestCount)
        } finally {
            server.shutdown()
            transport.dispatcher.executorService.shutdown()
        }
    }

    /** S8: the automation schedule switch cannot enable the managed clinic profile without consent. */
    @Test fun automationCannotEnableTheManagedProfileWithoutConsent() = runTest {
        val fixtures = ClinicTestFixtures()
        val manager = fixtures.manager(backgroundScope)
        fixtures.join(manager)
        manager.setManagedProfileId("clinic-profile")
        val entitlements = ClinicAwareEntitlementRepository(ClinicTestFixtures.Personal(unlocked = true), manager)
        val settings = mockk<SettingsRepository>(relaxed = true) { every { preventAccidentalChanges } returns flowOf(false) }
        val profile = mockk<ExportProfile>(relaxed = true) {
            every { id } returns "clinic-profile"; every { name } returns "Example Clinic"
            every { target } returns ExportTarget.API_ENDPOINT; every { apiEndpointUrl } returns fixtures.endpoint
        }
        val profiles = mockk<ExportProfileRepository>(relaxed = true) {
            coEvery { hasOpaqueProfiles() } returns false
            coEvery { getProfiles() } returns listOf(profile)
            coEvery { isSharedSetupV2Blocked(any()) } returns false
        }
        val entries = mockk<ScheduledProfileEntryStore>(relaxed = true) {
            coEvery { entry("clinic-profile") } returns ScheduledProfileEntry(profileId = "clinic-profile", isEnabled = false, anchorEpochDay = 0)
            coEvery { update(any(), any()) } returns true
        }
        val controller = ScheduleEnabledController(settings, profiles, entries, mockk<ScheduledProfileScheduler>(relaxed = true),
            mockk<ExportScheduler>(relaxed = true), entitlements, mockk<DistributionPolicy>(relaxed = true),
            mockk<GoogleDriveSelectionStore>(relaxed = true))
        val result = controller.setEnabled(true, "clinic-profile")
        assertTrue(result is ScheduleEnabledResult.Rejected)
        coVerify(exactly = 0) { entries.update(any(), any()) }
        // Turning it off is always allowed.
        coEvery { entries.entry("clinic-profile") } returns ScheduledProfileEntry(profileId = "clinic-profile", isEnabled = true, anchorEpochDay = 0)
        assertEquals(ScheduleEnabledResult.Applied(enabled = false, changed = true), controller.setEnabled(false, "clinic-profile"))
    }

    /** S9: a member of one clinic cannot join a second; nothing is redeemed or retargeted. */
    @Test fun joiningASecondClinicIsBlockedBeforeAnyRedeem() = runTest {
        val fixtures = ClinicTestFixtures()
        val api = fixtures.API()
        val manager = fixtures.manager(backgroundScope, api)
        fixtures.join(manager)
        manager.setSharingAuthorized(true)
        manager.setManagedProfileId("clinic-profile")
        api.clinic = "c2"
        api.policyToken = fixtures.policy(clinic = "c2")
        try { manager.enroll(ClinicTestFixtures.SECOND_CODE); fail("A second clinic must be refused") }
        catch (error: Exception) { if (error is kotlinx.coroutines.CancellationException) throw error }
        assertEquals(listOf(ClinicTestFixtures.CODE), api.redeemed)
        val status = manager.status.value
        assertTrue(status.active && status.sharingAuthorized)
        assertEquals("c1", status.policy?.clinicID)
        assertEquals("clinic-profile", status.managedProfileId)
        assertFalse(status.enrollmentPending)
    }
}
