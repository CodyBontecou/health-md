package com.healthmd.data.labs

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.feature.ExperimentalPersonalHealthRecordApi
import androidx.health.connect.client.permission.HealthPermission.Companion.PERMISSION_READ_MEDICAL_DATA_LABORATORY_RESULTS
import androidx.health.connect.client.records.MedicalResource
import androidx.health.connect.client.request.ReadMedicalResourcesInitialRequest
import androidx.health.connect.client.request.ReadMedicalResourcesPageRequest
import androidx.health.connect.client.request.ReadMedicalResourcesRequest
import com.healthmd.domain.labs.LabRecord
import com.healthmd.domain.labs.LabRecordsRead
import com.healthmd.domain.labs.LabRecordsSource
import com.healthmd.testing.TestMode
import com.healthmd.testing.TestModeHealthFixtures
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import timber.log.Timber

/** Health Connect's laboratory category, every page. The other medical categories are never asked for. */
@OptIn(ExperimentalPersonalHealthRecordApi::class)
class HealthConnectLabRecordsSource internal constructor(
    private val isAvailable: () -> Boolean,
    private val client: () -> HealthConnectClient,
) : LabRecordsSource {
    @Inject constructor(@ApplicationContext context: Context) : this(
        isAvailable = { HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE },
        client = { HealthConnectClient.getOrCreate(context) },
    )

    override suspend fun read(): LabRecordsRead {
        // UI test mode never touches Health Connect.
        if (TestMode.isActive) return if (TestMode.healthAuthorized && !TestMode.healthPartiallyAuthorized)
            LabRecordsRead.Records(TestModeHealthFixtures.labRecords()) else LabRecordsRead.Unavailable
        return try {
            if (!isAvailable()) return LabRecordsRead.Unavailable
            val client = client()
            if (client.features.getFeatureStatus(HealthConnectFeatures.FEATURE_PERSONAL_HEALTH_RECORD) !=
                HealthConnectFeatures.FEATURE_STATUS_AVAILABLE) return LabRecordsRead.Unavailable
            if (PERMISSION_READ_MEDICAL_DATA_LABORATORY_RESULTS !in client.permissionController.getGrantedPermissions())
                return LabRecordsRead.Unavailable
            val records = mutableListOf<LabRecord>()
            var request: ReadMedicalResourcesRequest =
                ReadMedicalResourcesInitialRequest(MedicalResource.MEDICAL_RESOURCE_TYPE_LABORATORY_RESULTS, emptySet(), PAGE_SIZE)
            while (true) {
                val response = client.readMedicalResources(request)
                response.medicalResources.filter { it.type == MedicalResource.MEDICAL_RESOURCE_TYPE_LABORATORY_RESULTS }
                    .mapTo(records) { LabRecord(it.dataSourceId, parse(it.fhirResource.data)) }
                val next = response.nextPageToken
                if (next.isNullOrBlank()) break
                request = ReadMedicalResourcesPageRequest(next, PAGE_SIZE)
            }
            LabRecordsRead.Records(records)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // The class only: a message could quote a record.
            Timber.w("Lab results read failed: %s", error.javaClass.simpleName)
            LabRecordsRead.Failed
        }
    }

    /** One unreadable record never hides the others. */
    private fun parse(data: String) = runCatching { Json.parseToJsonElement(data) }.getOrNull()

    private companion object { const val PAGE_SIZE = 1_000 }
}
