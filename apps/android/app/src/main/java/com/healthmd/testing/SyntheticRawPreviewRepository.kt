package com.healthmd.testing

import com.healthmd.data.export.RawPreviewHost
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
import com.healthmd.rawexport.isInHalfOpenRange
import com.healthmd.rawexport.isInSyntheticPreviewRange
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

    fun withRangeAdmission(host: RawPreviewHost): SyntheticRawIntegrityRepository =
        object : SyntheticRawIntegrityRepository by this {
            override fun stream(request: RawSnapshotRequest) = streamCandidates(request) {
                it.isInSyntheticPreviewRange(host, request, steps.rangeBehavior)
            }
        }

    override fun stream(request: RawSnapshotRequest) = streamCandidates(request) {
        it.isInHalfOpenRange(request, steps.rangeBehavior)
    }

    private fun streamCandidates(request: RawSnapshotRequest, admit: suspend (RawRecord) -> Boolean) = flow {
        val selected = RawExportTypeCatalog.isSelected(steps, request)
        var count = 0L
        if (selected) {
            val start = request.startTime
            val end = if (start.epochSecond <= Long.MAX_VALUE - 60 && start.epochSecond + 60 < request.endTime.epochSecond) {
                RawInstant(start.epochSecond + 60, start.nano)
            } else {
                request.endTime
            }
            val record = RawRecord(
                wireType = steps.wireType,
                nativeIdentity = "hc:synthetic-raw-preview-steps",
                startTime = start,
                endTime = end,
                fields = buildJsonObject { put("count", 11) },
                hash = "",
            )
            val boundaries = buildList {
                if (start.epochSecond > Long.MIN_VALUE) add(record.copy(
                    nativeIdentity = "hc:synthetic-raw-preview-before",
                    startTime = RawInstant(start.epochSecond - 1, start.nano),
                    endTime = start,
                ))
                add(record)
                val upper = request.endTime
                if (upper.epochSecond < Long.MAX_VALUE) add(record.copy(
                    nativeIdentity = "hc:synthetic-raw-preview-after",
                    startTime = upper,
                    endTime = RawInstant(upper.epochSecond + 1, upper.nano),
                ))
            }
            for (candidate in boundaries) {
                if (!admit(candidate)) continue
                emit(RawExportItem.Record(candidate.withCanonicalIdentityAndHash()))
                count++
            }
        }
        emit(RawExportItem.TypeReport(RawTypeReport(
            typeKey = steps.typeKey,
            wireType = steps.wireType,
            status = if (selected) RawTypeStatus.EXPORTED else RawTypeStatus.NOT_SELECTED,
            recordCount = count,
            permission = steps.permission,
            rangeBehavior = steps.rangeBehavior,
        )))
        emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
    }
}
