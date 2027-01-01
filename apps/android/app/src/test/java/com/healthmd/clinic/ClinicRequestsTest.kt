package com.healthmd.clinic

import com.healthmd.data.billing.ClinicAwareEntitlementRepository
import com.healthmd.data.billing.ClinicLicensingClient
import com.healthmd.data.billing.ClinicRequestUnavailableException
import com.healthmd.data.clinic.ClinicFocusedMode
import com.healthmd.data.clinic.ClinicHealthPermissions
import com.healthmd.data.health.HealthConnectFeatureAvailability
import com.healthmd.data.health.HealthConnectPermissionPlan
import com.healthmd.domain.billing.ClinicDataChoice
import com.healthmd.domain.billing.ClinicDataRequest
import com.healthmd.domain.billing.ClinicRequestKey
import com.healthmd.domain.billing.ClinicSelectionReport
import com.healthmd.rawexport.HealthConnectRecordCatalog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Contract revision 3: clinics ask each patient, patients choose. Fictional clinic, synthetic keys. */
class ClinicRequestsTest {
    private val clinicApi = "https://api.clinic.example/healthmd/"

    @Test fun aNewRequestWaitsForThePatientWhileApprovedTypesKeepSending() = runTest {
        val f = ClinicTestFixtures()
        val api = f.API()
        val manager = f.manager(backgroundScope, api)
        var asked = 0
        manager.onNewRequest = { asked++ }
        f.join(manager)
        manager.setSharingAuthorized(true)
        val entitlements = ClinicAwareEntitlementRepository(ClinicTestFixtures.Personal(false), manager)
        assertEquals(setOf("sleep_total", "steps"), entitlements.clinicChosenTypes(f.endpoint))
        api.held = ClinicDataRequest(2, listOf("steps", "heart_rate_avg"), "08:00")
        manager.refresh()
        manager.refresh()
        assertEquals("announced once", 1, asked)
        assertEquals(setOf("steps"), entitlements.clinicChosenTypes(f.endpoint))
        assertTrue(entitlements.verifyClinicBoundSend(f.endpoint))
        assertEquals(listOf("heart_rate_avg"), manager.status.value.pendingRequest?.newTypes)
        assertEquals(ClinicSelectionReport(1, listOf("steps"), emptyList(), "07:00", "android"), api.licensingReports.last())
        // Nothing chosen: no send, although sharing is on.
        manager.choose(emptySet(), "07:00")
        assertTrue(manager.status.value.sharingAuthorized)
        assertFalse(manager.status.value.mayBeSent)
        assertFalse(entitlements.verifyClinicBoundSend(f.endpoint))
        assertEquals(emptySet<String>(), entitlements.clinicChosenTypes(f.endpoint))
    }

    /** The clinic can tell whose data arrived: every send carries this patient's own key. */
    @Test fun uploadsCarryThePatientsOwnKey() = runTest {
        val f = ClinicTestFixtures()
        val manager = f.manager(backgroundScope, f.API())
        val preview = manager.preview(ClinicTestFixtures.CODE)
        manager.enroll(preview.code, preview.policy, preview.request, f.choice)
        assertNull("nothing before consent", manager.uploadAuthorization(f.endpoint))
        manager.setSharingAuthorized(true)
        val key = "Bearer ${ClinicRequestKey.deriveUpload(ClinicTestFixtures.CODE)}"
        assertEquals(key, manager.uploadAuthorization(f.endpoint))
        assertNull("only the clinic gets it", manager.uploadAuthorization("https://other.example/upload"))
        manager.refresh()
        assertEquals("a refresh keeps it", key, manager.uploadAuthorization(f.endpoint))
        manager.setUploadAuthorization("Bearer synthetic-clinic-token")
        assertEquals("Bearer synthetic-clinic-token", manager.uploadAuthorization(f.endpoint))
        manager.setUploadAuthorization("")
        assertEquals(key, manager.uploadAuthorization(f.endpoint))
        manager.disconnect()
        assertNull(manager.uploadAuthorization(f.endpoint))
    }

    @Test fun theClinicsOwnServerHoldsTheRequestAndGetsTheSelection() = runTest {
        val f = ClinicTestFixtures()
        val api = f.API().apply { held = null; policyToken = f.policy(api = clinicApi) }
        val manager = f.manager(backgroundScope, api)
        try { manager.preview(ClinicTestFixtures.CODE); fail("Joining waits for the request") }
        catch (error: ClinicRequestUnavailableException) { assertEquals("Example Clinic", error.clinicName) }
        api.server = f.request
        val preview = manager.preview(ClinicTestFixtures.CODE)
        manager.enroll(preview.code, preview.policy, preview.request, f.choice)
        manager.setSharingAuthorized(true)
        api.reportFails = true
        manager.reportSelection()
        assertTrue(api.clinicReports.isEmpty())
        api.reportFails = false
        manager.refresh()
        val (report, url, key) = api.clinicReports.single()
        assertEquals(1, report.requestRevision)
        assertEquals(clinicApi, url)
        assertEquals(ClinicRequestKey.derive(ClinicTestFixtures.CODE), key)
        assertTrue("Health.md never receives the selection", api.licensingReports.isEmpty())
        // The server goes down: approved types keep sending.
        api.server = null
        assertTrue(manager.authorizeClinicBoundSend(f.endpoint))
        assertEquals(f.choice, manager.status.value.choice)
    }

    /** The clinic's server gets only the key; its 401/403 never ends a membership. */
    @Test fun theClinicServerCallsAreOnTheContractAndCannotDenyAMembership() = runTest {
        val f = ClinicTestFixtures()
        val seen = mutableListOf<String>()
        var code = 200
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            seen += "${request.method} ${request.url} ${request.header("Authorization")}"
            okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1).code(code).message("x")
                .body((if (code == 200) """{"request":{"revision":3,"types":["steps"],"sendAt":"07:00","later":1}}"""
                    else """{"error":"sponsorship_inactive"}""").toResponseBody()).build()
        }.build()
        withContext(Dispatchers.IO) {
            val client = ClinicLicensingClient(f.configuration, transport)
            assertEquals(ClinicDataRequest(3, listOf("steps"), "07:00"), client.clinicRequest(clinicApi, "key"))
            client.report(ClinicSelectionReport(3, listOf("steps"), emptyList(), "07:00", "android"), clinicApi, "key")
            code = 403
            try { client.clinicRequest(clinicApi, "key"); fail("denied") }
            catch (error: com.healthmd.data.billing.ClinicLicensingException) { assertFalse(error.inactive) }
        }
        transport.dispatcher.executorService.shutdown()
        assertEquals(listOf("GET ${clinicApi}request Bearer key", "PUT ${clinicApi}selection Bearer key"), seen.take(2))
    }

    /** An unreadable request never costs the grant or the preview it came with. */
    @Test fun aMalformedRequestReadsAsNone() = runTest {
        val f = ClinicTestFixtures()
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("x")
                .body("""{"clinicName":"Example Clinic","expiresAtMilliseconds":1,"request":{"revision":"x"}}""".toResponseBody()).build()
        }.build()
        val reply = withContext(Dispatchers.IO) { ClinicLicensingClient(f.configuration, transport).preview(ClinicTestFixtures.CODE) }
        transport.dispatcher.executorService.shutdown()
        assertEquals("Example Clinic", reply.clinicName)
        assertNull(reply.request)
    }

    @Test fun permissionsAreOnlyTheChosenTypesThisPhoneCanGrant() {
        val vaccines = "android.permission.health.READ_MEDICAL_DATA_VACCINES"
        val labs = "android.permission.health.READ_MEDICAL_DATA_LABORATORY_RESULTS"
        val plan = HealthConnectPermissionPlan(HealthConnectRecordCatalog.readPermissions + vaccines + labs, emptySet(), setOf("background"),
            HealthConnectFeatureAvailability.AVAILABLE, HealthConnectFeatureAvailability.AVAILABLE)
        fun read(name: String) = "android.permission.health.READ_$name"
        assertEquals(setOf(read("STEPS"), read("HEART_RATE_VARIABILITY"), "background"),
            ClinicHealthPermissions.forTypes(listOf("steps", "android.hrv_rmssd"), plan))
        assertEquals(setOf(labs, "background"), ClinicHealthPermissions.forTypes(listOf("clinical_lab_result_records"), plan))
        assertEquals(setOf("background"), ClinicHealthPermissions.forTypes(listOf("android.medical_resources"), plan))
        assertEquals(setOf("background"), ClinicHealthPermissions.forTypes(listOf("steps"), plan.copy(foregroundPermissions = emptySet())))
    }

    @Test fun someoneWhoBoughtHealthMdIsNeverFocused() {
        assertTrue(ClinicFocusedMode.appliesTo(purchased = false, accessIncluded = false))
        assertFalse(ClinicFocusedMode.appliesTo(purchased = true, accessIncluded = false))
        assertTrue(ClinicFocusedMode.appliesTo(purchased = true, accessIncluded = true))
        assertEquals(ClinicDataChoice.DEFAULT_TIME, ClinicDataChoice().sendAt)
    }
}
