package com.healthmd.labs

import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.feature.ExperimentalPersonalHealthRecordApi
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.MedicalResource
import androidx.health.connect.client.request.ReadMedicalResourcesInitialRequest
import androidx.health.connect.client.request.ReadMedicalResourcesPageRequest
import androidx.health.connect.client.request.ReadMedicalResourcesRequest
import androidx.health.connect.client.response.ReadMedicalResourcesResponse
import com.healthmd.data.labs.HealthConnectLabRecordsSource
import com.healthmd.domain.labs.LabRecordsRead
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkStatic
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
@OptIn(ExperimentalPersonalHealthRecordApi::class)
class HealthConnectLabRecordsSourceTest {
    private val labs = MedicalResource.MEDICAL_RESOURCE_TYPE_LABORATORY_RESULTS
    private val requests = mutableListOf<ReadMedicalResourcesRequest>()
    private val client = mockk<HealthConnectClient> {
        every { features.getFeatureStatus(HealthConnectFeatures.FEATURE_PERSONAL_HEALTH_RECORD) } returns
            HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
        coEvery { permissionController.getGrantedPermissions() } returns
            setOf(HealthPermission.PERMISSION_READ_MEDICAL_DATA_LABORATORY_RESULTS)
    }
    private val source = HealthConnectLabRecordsSource({ true }) { client }

    /** The request types refuse to exist without the feature, which a JVM test host lacks. */
    @Before fun setUp() {
        mockkStatic(FEATURE_UTILS)
        every { Class.forName(FEATURE_UTILS).getMethod("isPersonalHealthRecordFeatureAvailableInPlatform").invoke(null) } returns true
    }

    @After fun tearDown() = unmockkStatic(FEATURE_UTILS)

    @Test fun readsEveryPageOfLaboratoryResultsAndNothingElse() = runTest {
        val first = page("next", resource("one", labs, """{"id":"1"}"""), resource("two", MedicalResource.MEDICAL_RESOURCE_TYPE_VACCINES, "{}"))
        val second = page(null, resource("three", labs, "not json"))
        coEvery { client.readMedicalResources(capture(requests)) } returnsMany listOf(first, second)

        val records = (source.read() as LabRecordsRead.Records).records

        assertEquals(listOf("one", "three"), records.map { it.source })
        assertNull("an unreadable record does not hide the others", records.last().resource)
        assertEquals(2, requests.size)
        assertEquals(labs, (requests[0] as ReadMedicalResourcesInitialRequest).medicalResourceType)
        assertEquals("next", (requests[1] as ReadMedicalResourcesPageRequest).pageToken)
    }

    @Test fun notSupportedOrNotAllowedIsNotAFailureAndReadsNothing() = runTest {
        assertEquals(LabRecordsRead.Unavailable, HealthConnectLabRecordsSource({ false }) { error("not reached") }.read())
        coEvery { client.permissionController.getGrantedPermissions() } returns
            setOf(HealthPermission.PERMISSION_READ_MEDICAL_DATA_VACCINES)
        assertEquals(LabRecordsRead.Unavailable, source.read())
        every { client.features.getFeatureStatus(any()) } returns HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
        assertEquals(LabRecordsRead.Unavailable, source.read())
        coVerify(exactly = 0) { client.readMedicalResources(any<ReadMedicalResourcesRequest>()) }
    }

    @Test fun aLaterPageThatFailsFailsTheRead() = runTest {
        val first = page("next", resource("one", labs, "{}"))
        coEvery { client.readMedicalResources(any<ReadMedicalResourcesRequest>()) } returns first andThenThrows IllegalStateException("synthetic")
        assertEquals(LabRecordsRead.Failed, source.read())
        coVerify(exactly = 2) { client.readMedicalResources(any<ReadMedicalResourcesRequest>()) }
    }

    private fun page(next: String?, vararg resources: MedicalResource) = mockk<ReadMedicalResourcesResponse> {
        every { medicalResources } returns resources.toList()
        every { nextPageToken } returns next
    }

    private fun resource(sourceId: String, resourceType: Int, json: String) = mockk<MedicalResource> {
        every { type } returns resourceType
        every { dataSourceId } returns sourceId
        every { fhirResource.data } returns json
    }

    private companion object { const val FEATURE_UTILS = "androidx.health.connect.client.feature.FeatureUtilsKt" }
}
