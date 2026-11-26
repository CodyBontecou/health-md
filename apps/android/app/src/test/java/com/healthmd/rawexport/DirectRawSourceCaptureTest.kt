package com.healthmd.rawexport

import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import java.io.File
import java.time.Instant
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Detaches a deterministic synthetic provider from all Android SDK and permission state. */
class DirectRawSourceCaptureTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test
    fun capturesTheSamePartialSourceInBothDirectFormats() = runTest {
        val fixture = TypeScriptDailyShadowTestSupport.root()
            .resolve("packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1")
            .toFile()
        val start = Instant.parse("2026-07-01T00:00:00Z")
        val end = Instant.parse("2026-07-02T00:00:00Z")
        val created = Instant.parse("2026-07-23T00:00:00Z")
        val definitions = RawExportTypeCatalog.definitions
        val selectedMetrics = setOf("steps", "weight")
        val selected = definitions.filter { definition -> definition.metricIds.any(selectedMetrics::contains) }
        assertEquals(setOf("steps", "weight"), selected.map { it.typeKey }.toSet())
        assertEquals(54, definitions.size)
        val provider = object : RawHealthRepository {
            override suspend fun capabilities() = RawProviderCapabilities(
                available = true,
                grantedPermissions = selected.map { requireNotNull(it.permission) }.toSet(),
                historicalReadGranted = true,
            )

            override fun typeDefinitions() = definitions

            override fun stream(request: RawSnapshotRequest) = flow {
                assertEquals("UTC", request.calendarZoneId)
                assertEquals(RawSnapshotScope.SELECTED_RECORD_TYPES, request.scope)
                assertEquals(selectedMetrics, request.selectedMetricIds)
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

        val logicalDigests = mutableSetOf<String>()
        val physicalDigests = mutableSetOf<String>()
        for (format in RawExportFormat.entries) {
            val variant = format.name.lowercase()
            val request = RawSnapshotRequest(
                format = format,
                scope = RawSnapshotScope.SELECTED_RECORD_TYPES,
                startTime = RawInstant(start.epochSecond, 0),
                endTime = RawInstant(end.epochSecond, 0),
                selectedMetricIds = selectedMetrics,
                includeExerciseRoutes = false,
                calendarZoneId = "UTC",
            )
            val authority = temporary.newFolder(variant)
            val result = RawSnapshotExportOrchestrator(
                provider, DirectRawExportStorage(File(authority, "raw")), File(authority, "spool"),
                clock = { created },
            ).export(request)
            assertEquals(RawSnapshotStatus.PARTIAL, result.manifest.status)
            assertEquals(1L, result.manifest.recordCount)
            assertEquals(2L, result.manifest.issueCount)
            val artifact = File(result.finalLocation)
            assertEquals(result.bytesWritten, artifact.length())
            val validation = artifact.inputStream().use { stream ->
                RawSnapshotValidator().validate(
                    stream, format,
                    RawValidationOptions(
                        expectedArtifactChecksumSha256 = result.artifactChecksumSha256,
                        artifactFileName = artifact.name,
                    ),
                )
            }
            assertTrue(validation.issues.map { it.code }.toString(), validation.valid && validation.artifactChecksumVerified)
            assertArrayEquals(File(fixture, "partial.$variant").readBytes(), artifact.readBytes())
            logicalDigests += result.manifest.logicalChecksumSha256
            physicalDigests += result.artifactChecksumSha256
        }
        assertEquals(1, logicalDigests.size)
        assertEquals(2, physicalDigests.size)
    }
}
