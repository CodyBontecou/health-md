package com.healthmd.testing

import com.healthmd.rawexport.RawExportItem
import com.healthmd.rawexport.RawExportTypeCatalog
import com.healthmd.rawexport.RawInstant
import com.healthmd.rawexport.RawProviderCapabilities
import com.healthmd.rawexport.RawRecord
import com.healthmd.rawexport.RawSnapshotRequest
import com.healthmd.rawexport.RawSnapshotStatus
import com.healthmd.rawexport.RawTypeReport
import com.healthmd.rawexport.RawTypeStatus
import com.healthmd.rawexport.SyntheticRawIntegrityRepository
import com.healthmd.rawexport.withCanonicalIdentityAndHash
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Fixed record values for the isolated raw preview, independent of device and saved providers. */
internal object SyntheticRawPreviewRepository : SyntheticRawIntegrityRepository {
    private val steps = RawExportTypeCatalog.byKey.getValue("steps")

    override suspend fun capabilities() = RawProviderCapabilities(
        sdkVersion = "healthmd:synthetic-raw-preview",
        available = true,
        grantedPermissions = setOfNotNull(steps.permission),
        historicalReadGranted = true,
    )

    override fun typeDefinitions() = listOf(steps)

    override fun stream(request: RawSnapshotRequest) = flow {
        val selected = RawExportTypeCatalog.isSelected(steps, request)
        if (selected) {
            val start = request.startTime
            val end = if (start.epochSecond <= Long.MAX_VALUE - 60 && start.epochSecond + 60 < request.endTime.epochSecond) {
                RawInstant(start.epochSecond + 60, start.nano)
            } else {
                request.endTime
            }
            emit(RawExportItem.Record(RawRecord(
                wireType = steps.wireType,
                nativeIdentity = "hc:synthetic-raw-preview-steps",
                startTime = start,
                endTime = end,
                fields = buildJsonObject { put("count", 11) },
                hash = "",
            ).withCanonicalIdentityAndHash()))
        }
        emit(RawExportItem.TypeReport(RawTypeReport(
            typeKey = steps.typeKey,
            wireType = steps.wireType,
            status = if (selected) RawTypeStatus.EXPORTED else RawTypeStatus.NOT_SELECTED,
            recordCount = if (selected) 1 else 0,
            permission = steps.permission,
            rangeBehavior = steps.rangeBehavior,
        )))
        emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
    }
}
