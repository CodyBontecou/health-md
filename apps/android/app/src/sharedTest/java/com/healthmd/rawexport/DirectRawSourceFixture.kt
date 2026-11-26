package com.healthmd.rawexport

import java.time.Instant
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Fixed synthetic Health Connect declaration and records for native Direct writer tests. */
internal object DirectRawSourceFixture {
    private val start = Instant.parse("2026-07-01T00:00:00Z")
    private val end = Instant.parse("2026-07-02T00:00:00Z")
    val created: Instant = Instant.parse("2026-07-23T00:00:00Z")
    private val selectedMetrics = setOf("steps", "weight")

    fun requestFor(format: RawExportFormat) = RawSnapshotRequest(
        format = format,
        scope = RawSnapshotScope.SELECTED_RECORD_TYPES,
        startTime = RawInstant(start.epochSecond, 0),
        endTime = RawInstant(end.epochSecond, 0),
        selectedMetricIds = selectedMetrics,
        includeExerciseRoutes = false,
        calendarZoneId = "UTC",
    )

    fun repository(onCapture: () -> Unit = {}): RawHealthRepository {
        val definitions = RawExportTypeCatalog.definitions
        val selected = definitions.filter { definition -> definition.metricIds.any(selectedMetrics::contains) }
        check(selected.map { it.typeKey }.toSet() == selectedMetrics && definitions.size == 54)
        return object : RawHealthRepository {
            override suspend fun capabilities() = RawProviderCapabilities(
                available = true,
                grantedPermissions = selected.map { requireNotNull(it.permission) }.toSet(),
                historicalReadGranted = true,
            )

            override fun typeDefinitions() = definitions

            override fun stream(request: RawSnapshotRequest) = flow {
                check(request == requestFor(request.format))
                onCapture()
                emit(RawExportItem.Status(RawSnapshotStatus.RUNNING))
                val record = RawRecord(
                    wireType = "steps",
                    nativeIdentity = "hc:synthetic-direct-steps",
                    startTime = RawInstant(start.epochSecond + 60, 7),
                    endTime = RawInstant(start.epochSecond + 120, 8),
                    metadata = RawMetadata(
                        id = "synthetic-direct-steps",
                        clientRecordVersion = 0L,
                        lastModifiedTime = RawInstant(start.epochSecond + 120, 8),
                        dataOriginPackageName = "example.synthetic",
                        recordingMethod = RawEnumValue(2, "automatically_recorded"),
                    ),
                    fields = buildJsonObject { put("count", 11) },
                    hash = "",
                ).withCanonicalIdentityAndHash()
                emit(RawExportItem.Record(record))
                emit(RawExportItem.Issue(RawIssue("read_error", "Synthetic unavailable record", recordType = "weight")))
                for (definition in definitions) {
                    val status = when (definition.typeKey) {
                        "steps" -> RawTypeStatus.EXPORTED
                        "weight" -> RawTypeStatus.READ_ERROR
                        else -> RawTypeStatus.NOT_SELECTED
                    }
                    emit(RawExportItem.TypeReport(RawTypeReport(
                        typeKey = definition.typeKey,
                        wireType = definition.wireType,
                        status = status,
                        recordCount = if (status == RawTypeStatus.EXPORTED) 1 else 0,
                        issueCount = if (status == RawTypeStatus.READ_ERROR) 1 else 0,
                        permission = definition.permission,
                        feature = definition.feature,
                        rangeBehavior = definition.rangeBehavior,
                    )))
                }
                emit(RawExportItem.Status(RawSnapshotStatus.PARTIAL))
            }
        }
    }
}
