package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.RawArtifactPreview
import com.healthmd.data.export.RawArtifactPreviewWindow
import com.healthmd.data.export.RawPreviewRequestDecision
import com.healthmd.data.export.RawSnapshotExportRunner
import com.healthmd.data.export.decodeRawPreviewSummary
import com.healthmd.data.export.decodeRawPreviewRequest
import com.healthmd.data.history.ExportHistoryEntity
import com.healthmd.data.settings.decodePersistedExportSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportPreviewIssue
import com.healthmd.domain.model.ExportPreviewIssueKind
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.ExportTargetReadiness
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.presentation.export.ExportUiState
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportItem
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.rawexport.RawJson
import com.healthmd.rawexport.RawPreviewDocument
import com.healthmd.rawexport.RawInstant
import com.healthmd.rawexport.RawSnapshotRequest
import com.healthmd.rawexport.RawSnapshotScope
import com.healthmd.rawexport.RawSnapshotStatus
import com.healthmd.rawexport.RawTypeReport
import com.healthmd.rawexport.RawTypeStatus
import com.healthmd.rawexport.decodeRawPreviewManifestStatus
import com.healthmd.rawexport.decodeRawPreviewProviderTerminal
import com.healthmd.rawexport.decodeRawRangeAdmission
import com.healthmd.rawexport.decodeRawPreviewTypeScope
import com.healthmd.rawexport.decodeRawPreviewIntegrity
import com.healthmd.rawexport.decodeRawPreviewReports
import com.healthmd.rawexport.decodeRawPreviewManifestAccounting
import com.healthmd.rawexport.RawAccountingRanks
import com.healthmd.rawexport.RawAccountingRecord
import com.healthmd.rawexport.rawAccountingFrame
import com.healthmd.rawexport.RawExportTypeCatalog
import com.healthmd.rawexport.SafRawExportStorage
import com.healthmd.testing.SyntheticRawPreviewRepository
import java.io.File
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import org.junit.Test

class RawSnapshotProductIntegrationTest {
    @Test
    fun previewProviderCompletionPreservesObservedStatusAndStreamFailure() {
        val complete = Json.parseToJsonElement("""["terminal","COMPLETE"]""").jsonArray
        val failed = Json.parseToJsonElement("""["terminal","FAILED"]""").jsonArray
        val missing = Json.parseToJsonElement("""["missing-terminal",null]""").jsonArray
        assertThat(decodeRawPreviewProviderTerminal(complete, "closed", RawSnapshotStatus.COMPLETE))
            .isEqualTo(RawSnapshotStatus.COMPLETE)
        assertThat(decodeRawPreviewProviderTerminal(failed, "failed", RawSnapshotStatus.COMPLETE))
            .isEqualTo(RawSnapshotStatus.FAILED)
        assertThat(decodeRawPreviewProviderTerminal(complete, "failed", RawSnapshotStatus.COMPLETE)).isNull()
        assertThat(decodeRawPreviewProviderTerminal(failed, "closed", RawSnapshotStatus.COMPLETE)).isNull()
        assertThat(decodeRawPreviewProviderTerminal(complete, "closed", null)).isNull()
        assertThat(decodeRawPreviewProviderTerminal(failed, "cancelled", RawSnapshotStatus.FAILED)).isNull()
        assertThat(decodeRawPreviewProviderTerminal(missing, "closed", RawSnapshotStatus.COMPLETE)).isNull()
    }

    @Test
    fun oldSettingsDecodeIntoCompatibilityModeWithRawDefaults() {
        val old = """{"exportFormat":"CSV","includeMetadata":false}"""
        val decoded = decodePersistedExportSettings(old)

        assertThat(decoded.exportMode).isEqualTo(ExportMode.COMPATIBILITY)
        assertThat(decoded.rawSnapshot).isEqualTo(RawSnapshotSettings())
        assertThat(decoded.exportFormat.name).isEqualTo("CSV")
        assertThat(decoded.selectedExportFormats.map { it.name }).containsExactly("CSV")
        assertThat(decoded.includeMetadata).isFalse()
    }

    @Test
    fun legacyHistoryRowsDefaultToCompatibilityMode() {
        val entity = ExportHistoryEntity(
            timestamp = 1L,
            source = "MANUAL",
            dateRangeStart = "2026-01-01",
            dateRangeEnd = "2026-01-01",
            successCount = 1,
            totalCount = 1,
        )

        assertThat(entity.toDomain().exportMode).isEqualTo(ExportMode.COMPATIBILITY)
    }

    @Test
    fun persistedRawPageSizeIsBoundedWithoutDiscardingSettings() {
        val decoded = decodePersistedExportSettings(
            """{"exportMode":"RAW_SNAPSHOT","rawSnapshot":{"format":"NDJSON","scope":"SELECTED_RECORD_TYPES","includeExerciseRoutes":false,"pageSize":99999}}""",
        )

        assertThat(decoded.exportMode).isEqualTo(ExportMode.RAW_SNAPSHOT)
        assertThat(decoded.rawSnapshot.format).isEqualTo(RawExportFormat.NDJSON)
        assertThat(decoded.rawSnapshot.includeExerciseRoutes).isFalse()
        assertThat(decoded.rawSnapshot.pageSize).isEqualTo(5_000)
    }

    @Test
    fun rawSettingsAreSingleFormatAndNormalizePageBounds() {
        val settings = ExportSettings(
            exportMode = ExportMode.RAW_SNAPSHOT,
            rawSnapshot = RawSnapshotSettings(
                format = RawExportFormat.NDJSON,
                scope = RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA,
                includeExerciseRoutes = false,
                pageSize = 50_000,
            ),
        ).normalized()

        assertThat(settings.rawSnapshot.format).isEqualTo(RawExportFormat.NDJSON)
        assertThat(settings.rawSnapshot.scope).isEqualTo(RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA)
        assertThat(settings.rawSnapshot.includeExerciseRoutes).isFalse()
        assertThat(settings.rawSnapshot.pageSize).isEqualTo(5_000)
    }

    @Test
    fun springDstCalendarDayUsesHalfOpenTwentyThreeHourRange() {
        val request = RawSnapshotExportRunner.buildRequest(
            LocalDate.of(2026, 3, 8),
            LocalDate.of(2026, 3, 8),
            ZoneId.of("America/New_York"),
            ExportSettings(),
        )

        val seconds = request.endTime.epochSecond - request.startTime.epochSecond
        assertThat(Duration.ofSeconds(seconds)).isEqualTo(Duration.ofHours(23))
        assertThat(request.calendarZoneId).isEqualTo("America/New_York")
    }

    @Test
    fun fallDstCalendarDayUsesHalfOpenTwentyFiveHourRange() {
        val request = RawSnapshotExportRunner.buildRequest(
            LocalDate.of(2026, 11, 1),
            LocalDate.of(2026, 11, 1),
            ZoneId.of("America/New_York"),
            ExportSettings(),
        )

        val seconds = request.endTime.epochSecond - request.startTime.epochSecond
        assertThat(Duration.ofSeconds(seconds)).isEqualTo(Duration.ofHours(25))
    }

    @Test
    fun nonHourZoneAndSelectedMetricsAreCapturedDeterministically() {
        val zone = ZoneId.of("Asia/Kathmandu")
        val settings = ExportSettings().copy(
            metricSelection = ExportSettings().metricSelection.copy(
                enabledMetrics = linkedSetOf("weight", "steps", "avg_hr"),
            ),
        )
        val request = RawSnapshotExportRunner.buildRequest(
            LocalDate.of(2026, 1, 3),
            LocalDate.of(2026, 1, 4),
            zone,
            settings,
        )

        assertThat(request.startTime.epochSecond).isEqualTo(
            LocalDate.of(2026, 1, 3).atStartOfDay(zone).toInstant().epochSecond,
        )
        assertThat(request.endTime.epochSecond).isEqualTo(
            LocalDate.of(2026, 1, 5).atStartOfDay(zone).toInstant().epochSecond,
        )
        assertThat(request.selectedMetricIds.toList()).containsExactly("avg_hr", "steps", "weight").inOrder()
        val encoded = RawJson.codec.encodeToString(RawSnapshotRequest.serializer(), request)
        assertThat(encoded).contains("\"calendarZoneId\":\"Asia/Kathmandu\"")
    }

    @Test
    fun readinessRejectsUnsupportedRawProviderAndPlainHttp() {
        assertThat(
            ExportTargetReadiness.canExport(
                hasHealthPermissions = true,
                historicalPermissionNeeded = false,
                hasSelectedFormat = true,
                target = ExportTarget.DEVICE_FOLDER,
                hasExportFolder = true,
                apiEndpointConfigured = true,
                exportMode = ExportMode.RAW_SNAPSHOT,
                rawProviderSupported = false,
            ),
        ).isFalse()

        val state = ExportUiState(
            settings = ExportSettings(
                exportMode = ExportMode.RAW_SNAPSHOT,
                exportTarget = ExportTarget.API_ENDPOINT,
                apiEndpointUrl = "http://example.com/raw",
            ),
        )
        assertThat(state.rawApiEndpointConfigured).isFalse()
        assertThat(state.destinationReady).isFalse()
        assertThat(state.previewEnabled).isTrue()
        assertThat(state.hasSelectedFormat).isTrue()
    }

    @Test
    fun allConnectedArtifactAccountingSumsDurableChildren() {
        val date = LocalDate.of(2026, 1, 1)
        val aggregate = RawSnapshotExportRunner.aggregateProviderResults(
            listOf(
                ExportResult(1, 1, target = ExportTarget.DEVICE_FOLDER, exportMode = ExportMode.RAW_SNAPSHOT, artifactCount = 1),
                ExportResult(
                    0,
                    1,
                    failedDateDetails = listOf(FailedDateDetail(date, ExportFailureReason.RAW_PARTIAL, "partial")),
                    target = ExportTarget.DEVICE_FOLDER,
                    exportMode = ExportMode.RAW_SNAPSHOT,
                    artifactCount = 1,
                ),
            ),
            ExportTarget.DEVICE_FOLDER,
        )

        assertThat(aggregate.successCount).isEqualTo(1)
        assertThat(aggregate.totalCount).isEqualTo(2)
        assertThat(aggregate.artifactCount).isEqualTo(2)
    }

    @Test
    fun sidecarFailureKeepsDurableArtifactOpenableAndReportsVerificationWarning() {
        val result = RawSnapshotExportRunner.durableArtifactVerificationFailure(LocalDate.of(2026, 1, 1))

        assertThat(result.isFailure).isTrue()
        assertThat(result.artifactCount).isEqualTo(1)
        assertThat(result.primaryFailureReason).isEqualTo(ExportFailureReason.FILE_WRITE_ERROR)
        assertThat(result.failedDateDetails.single().errorDetails).isNull()
    }

    @Test
    fun rawPreviewReaderKeepsSmallArtifactContentComplete() {
        val file = File.createTempFile("raw-preview-small-", ".json")
        try {
            file.writeText("{\"record\":\"sleep🙂\"}")

            val preview = RawSnapshotExportRunner.readRawArtifactPreview(file)

            assertThat(preview.content).isEqualTo("{\"record\":\"sleep🙂\"}")
            assertThat(preview.omittedByteCount).isEqualTo(0)
        } finally {
            file.delete()
        }
    }

    @Test
    fun rawPreviewReaderBoundsLargeArtifactWithoutBreakingUtf8() {
        val file = File.createTempFile("raw-preview-large-", ".json")
        try {
            file.writeText("HEAD🙂" + "x".repeat(200) + "🙂TAIL")

            val preview = RawSnapshotExportRunner.readRawArtifactPreview(
                file = file,
                maximumBytes = 40,
                headBytes = 24,
                tailBytes = 16,
            )

            assertThat(preview.content).startsWith("HEAD🙂")
            assertThat(preview.tailContent).endsWith("🙂TAIL")
            assertThat(preview.content + preview.tailContent).doesNotContain("�")
            assertThat(preview.omittedByteCount).isGreaterThan(0)
        } finally {
            file.delete()
        }
    }

    @Test
    fun rawPreviewSelectsRenderedWindowAndRefusalReusesTheCapturedBytes() {
        val file = File.createTempFile("raw-preview-selection-", ".json")
        try {
            file.writeText("head---tail")
            val selected = RawSnapshotExportRunner.readRawArtifactPreview(file, 8, 4, 4, select = { window ->
                assertThat(Base64.getDecoder().decode(window.chunk()).decodeToString()).isEqualTo("headtail")
                checkNotNull(window.decodeReply("""{"ok":true,"result":[4,0,3]}"""))
            })
            assertThat(selected).isEqualTo(RawArtifactPreview("head", "tail", 3))

            val fallback = RawSnapshotExportRunner.readRawArtifactPreview(file, 8, 4, 4, select = { window ->
                check(file.delete())
                window.decodeReply("""{"ok":true,"result":[3,1,5]}""")
            })
            assertThat(fallback).isEqualTo(RawArtifactPreview("head", "tail", 3))
        } finally {
            file.delete()
        }
    }

    @Test
    fun rawPreviewRejectsMalformedOrNoncanonicalReplies() {
        val window = RawArtifactPreviewWindow(1, 4, 2, 2, byteArrayOf(65), null)
        assertThat(window.decodeReply("""{"ok":true,"result":[1,0,0]}"""))
            .isEqualTo(RawArtifactPreview("A", omittedByteCount = 0))
        for (response in listOf(
            "{",
            """{"ok":false,"result":[1,0,0]}""",
            """{"ok":"true","result":[1,0,0]}""",
            """{"ok":true,"result":["QQ","",0]}""",
            """{"ok":true,"result":[0,0,0]}""",
            """{"ok":true,"result":[2,0,0]}""",
            """{"ok":true,"result":[1,1,0]}""",
            """{"ok":true,"result":[1,0,"0"]}""",
        )) {
            assertThat(window.decodeReply(response)).isNull()
        }
    }

    @Test
    fun rawPreviewPlanValidatesExactUtf8CutsAndRetainsNativeMalformedFallback() {
        val head = byteArrayOf(65, 0xf0.toByte(), 0x9f.toByte())
        val tail = byteArrayOf(0x98.toByte(), 0x80.toByte(), 66)
        val window = RawArtifactPreviewWindow(9, 6, 3, 3, head, tail)
        val expected = RawArtifactPreview("A", "B", 7)
        assertThat(window.decodeReply("""{"ok":true,"result":[1,2,7]}""")).isEqualTo(expected)
        assertThat(window.renderNative()).isEqualTo(expected)
        assertThat(window.decodeReply("""{"ok":true,"result":[2,1,5]}""")).isNull()
        assertThat(window.decodeReply("""{"ok":true,"result":[1,2,6]}""")).isNull()
        val invalidBoundary = RawArtifactPreviewWindow(5, 4, 3, 1,
            byteArrayOf(65, 0xe0.toByte(), 0x80.toByte()), byteArrayOf(66))
        assertThat(invalidBoundary.decodeReply("""{"ok":true,"result":[1,0,3]}""")).isNull()
        val invalid = RawArtifactPreviewWindow(3, 4, 2, 2, byteArrayOf(65, -1, 66), null)
        assertThat(invalid.decodeReply("""{"ok":true,"result":[2,0,0]}""")).isNull()
        assertThat(invalid.renderNative()).isEqualTo(RawArtifactPreview("AB", omittedByteCount = 0))
    }

    @Test
    fun rawPreviewSummaryBindsCountsRangeAndOrderedProviderIssues() {
        val start = LocalDate.ofEpochDay(19)
        val partial = ExportPreviewIssue(ExportPreviewIssueKind.RAW_PARTIAL, "synthetic")
        val denied = ExportPreviewIssue(ExportPreviewIssueKind.RAW_ACCESS_DENIED, "other")
        val day = ExportPreviewDay(start, files = listOf(ExportPreviewFile(ExportFormat.JSON, "raw/fixture", 2, "{}")),
            issues = listOf(denied, partial), requestedDates = (19L..25L).map(LocalDate::ofEpochDay))
        fun decode(result: String) = decodeRawPreviewSummary(Json.parseToJsonElement(result).jsonArray, day, 7)
        val accepted = """[7,7,null,["RAW_ACCESS_DENIED","RAW_PARTIAL"],1,[7,19,25]]"""
        assertThat(decode(accepted)?.days?.single()).isEqualTo(day)
        assertThat(decode(accepted)?.previewedDateCount).isEqualTo(7)
        for (foreign in listOf(
            """[7,7,null,["RAW_ACCESS_DENIED","RAW_PARTIAL"],1,[7,20,26]]""",
            """[7,0,null,["RAW_ACCESS_DENIED","RAW_PARTIAL"],1,[7,19,25]]""",
            """["7",7,null,["RAW_ACCESS_DENIED","RAW_PARTIAL"],1,[7,19,25]]""",
            """[7,7,null,["RAW_ACCESS_DENIED","RAW_PARTIAL"],0,[7,19,25]]""",
            """[7,7,"ACCESS_DENIED",["RAW_ACCESS_DENIED","RAW_PARTIAL"],1,[7,19,25]]""",
            """[7,7,null,["RAW_PARTIAL","RAW_ACCESS_DENIED"],1,[7,19,25]]""",
        )) {
            assertThat(decode(foreign)).isNull()
        }
    }

    @Test
    fun rawPreviewManifestSelectionAcceptsOnlyCompatibleTerminalStatuses() {
        fun decode(result: String, provider: RawSnapshotStatus) =
            decodeRawPreviewManifestStatus(Json.parseToJsonElement(result).jsonArray, provider)
        assertThat(decode("""["COMPLETE"]""", RawSnapshotStatus.COMPLETE)).isEqualTo(RawSnapshotStatus.COMPLETE)
        assertThat(decode("""["PARTIAL"]""", RawSnapshotStatus.COMPLETE)).isEqualTo(RawSnapshotStatus.PARTIAL)
        assertThat(decode("""["PARTIAL"]""", RawSnapshotStatus.PARTIAL)).isEqualTo(RawSnapshotStatus.PARTIAL)
        assertThat(decode("""["FAILED"]""", RawSnapshotStatus.FAILED)).isEqualTo(RawSnapshotStatus.FAILED)
        assertThat(decode("""["COMPLETE"]""", RawSnapshotStatus.FAILED)).isNull()
        assertThat(decode("""["FAILED"]""", RawSnapshotStatus.COMPLETE)).isNull()
        assertThat(decode("""["COMPLETE"]""", RawSnapshotStatus.PARTIAL)).isNull()
        assertThat(decode("""["COMPLETE"]""", RawSnapshotStatus.RUNNING)).isNull()
        assertThat(decode("""["RUNNING"]""", RawSnapshotStatus.COMPLETE)).isNull()
        assertThat(decode("""["COMPLETE",null]""", RawSnapshotStatus.COMPLETE)).isNull()
    }

    @Test
    fun rawPreviewReportSelectionBindsRankAndIssueToMissingReport() {
        val definitions = listOf(RawExportTypeCatalog.byKey.getValue("steps"))
        fun decode(result: String) = decodeRawPreviewReports(
            Json.parseToJsonElement(result).jsonArray, RawSnapshotStatus.COMPLETE, definitions,
            emptyList(), duplicateCount = 0, unknownCount = 0, explicitPartial = false,
        )
        val repair = decode("""["COMPLETE",[[0,"READ_ERROR"]],"PARTIAL",[["type_report_missing",0]],[null]]""")
        assertThat(repair?.finalStatus).isEqualTo(RawSnapshotStatus.PARTIAL)
        assertThat(repair?.statuses).containsExactly(RawTypeStatus.READ_ERROR)
        assertThat(repair?.issues?.single()?.recordType).isEqualTo("steps")
        for (foreign in listOf(
            """["COMPLETE",[[1,"READ_ERROR"]],"PARTIAL",[["type_report_missing",0]],[null]]""",
            """["COMPLETE",[[0,"READ_ERROR"]],"PARTIAL",[["type_report_missing",1]],[null]]""",
            """["COMPLETE",[[0,"READ_ERROR"]],"PARTIAL",[],[null]]""",
            """["COMPLETE",[[0,"EXPORTED"]],"COMPLETE",[["type_report_missing",0]],[null]]""",
            """["FAILED",[[0,"READ_ERROR"]],"FAILED",[["type_report_missing",0]],[null]]""",
            """["COMPLETE",[[0,"READ_ERROR"]],"PARTIAL",[["untrusted_issue",0]],[null]]""",
        )) {
            assertThat(decode(foreign)).isNull()
        }
    }

    @Test
    fun rawPreviewReportSelectionBindsWinnerToCapturedReportAndType() {
        val definition = RawExportTypeCatalog.byKey.getValue("steps")
        val original = RawTypeReport("steps", "steps", RawTypeStatus.EXPORTED, rangeBehavior = definition.rangeBehavior)
        val winner = original.copy(status = RawTypeStatus.READ_ERROR, message = "Synthetic winner")
        val foreignReport = winner.copy(typeKey = "weight")
        fun decode(index: String) = decodeRawPreviewReports(
            Json.parseToJsonElement("""["PARTIAL",[[0,"READ_ERROR"]],"PARTIAL",[["duplicate_type_report",null],["unknown_type_report",null]],[$index]]""").jsonArray,
            RawSnapshotStatus.PARTIAL, listOf(definition), listOf(original, winner, foreignReport),
            duplicateCount = 1, unknownCount = 1, explicitPartial = false,
        )
        assertThat(decode("1")?.winners).containsExactly(winner)
        for (invalid in listOf("0", "2", "3", "null", "\"1\"")) {
            assertThat(decode(invalid)).isNull()
        }
    }

    @Test
    fun rawPreviewAccountingBindsCountersToEmittedStreamAndDeclaredTypes() {
        val ranks = RawAccountingRanks(
            keys = listOf("medical_resource", "steps", "weight"),
            wireTypes = listOf("steps"), reportTypes = listOf("steps", "weight"),
        )
        fun decode(reply: String) =
            decodeRawPreviewManifestAccounting(Json.parseToJsonElement(reply).jsonArray, ranks, 2, 1)
        val accepted = decode("""[2,1,[[1,2]],[[1,2,0],[2,0,1]]]""")
        assertThat(accepted?.typeCounts?.single()?.wireType).isEqualTo("steps")
        assertThat(accepted?.reportCounts?.get("weight")).isEqualTo(0L to 1L)
        for (foreign in listOf(
            """[3,1,[[1,2]],[[1,2,0],[2,0,1]]]""",
            """[2,1,[[1,1]],[[1,2,0],[2,0,1]]]""",
            """[2,1,[[2,2]],[[1,2,0],[2,0,1]]]""",
            """[2,1,[[1,2]],[[1,2,0],[1,0,1]]]""",
            """[2,1,[[1,2]],[[1,2,0],[2,1,1]]]""",
            """[2,1,[[1,2]],[[1,2,1],[2,0,1]]]""",
            """[2,1,[[1,2]],[[1,2,0],[2,0,"1"]]]""",
        )) {
            assertThat(decode(foreign)).isNull()
        }
    }

    @Test
    fun rawPreviewAccountingChunkEncodesUnsignedRanksAndOptionalValues() {
        val records = List(128) { RawAccountingRecord("steps", null, null) }
        val frame = checkNotNull(rawAccountingFrame(setOf("steps"), records, listOf(null)))
        val bytes = Base64.getDecoder().decode(frame.rankChunk())
        assertThat(bytes.size).isEqualTo(5 + (1 + 128 * 3 + 1) * 2)
        assertThat(bytes.take(13).map { it.toInt() and 255 })
            .containsExactly(1, 128, 1, 0, 0, 1, 0, 1, 0, 255, 255, 255, 255).inOrder()
        assertThat(bytes.takeLast(2)).containsExactly((-1).toByte(), (-1).toByte())
        assertThat(rawAccountingFrame(setOf("steps"), records + records.first(), emptyList())).isNull()
    }

    @Test
    fun syntheticRawRequestBindsDatesAndRejectsCrossedDecisionsBeforeCapture() {
        val first = LocalDate.ofEpochDay(10)
        val last = LocalDate.ofEpochDay(12)
        fun decode(value: String, start: LocalDate = first, end: LocalDate = last, missing: Boolean = false, count: Int = 3) =
            decodeRawPreviewRequest(Json.parseToJsonElement(value).jsonArray, start, end, missing, count)
        val admitted = requireNotNull(decode("""["ready",3,[10,13]]"""))
        assertThat(admitted.endExclusive).isEqualTo(LocalDate.ofEpochDay(13))
        assertThat(admitted.dateCount).isEqualTo(3)
        assertThat(decode("""["selection-required",3,null]""", missing = true)?.decision)
            .isEqualTo(RawPreviewRequestDecision.SELECTION_REQUIRED)
        assertThat(decode("""["invalid-date-range",0,null]""", last, first, missing = true, count = 0)?.decision)
            .isEqualTo(RawPreviewRequestDecision.INVALID_DATE_RANGE)
        for (reply in listOf(
            """["ready",3,[11,13]]""", """["ready",3,[10,12]]""", """["ready",3,[10,"13"]]""",
            """["ready",2,[10,13]]""", """["ready","3",[10,13]]""", """["selection-required",3,null]""",
        )) assertThat(decode(reply)).isNull()
        assertThat(decode("""["ready",3,[10,13]]""", missing = true)).isNull()
    }

    @Test
    fun rawPreviewIntegrityBindsAllChecksumsInArtifactOrder() {
        val logical = "a".repeat(64)
        val manifest = "b".repeat(64)
        val first = "c".repeat(64)
        val second = "d".repeat(64)
        fun decode(reply: String) = decodeRawPreviewIntegrity(
            Json.parseToJsonElement(reply).jsonArray, logical, manifest, listOf(first, second),
        )
        assertThat(decode("""["$logical","$manifest",["$first","$second"]]""")).isEqualTo(manifest)
        for (reply in listOf(
            """["$manifest","$logical",["$first","$second"]]""",
            """["$logical","$first",["$first","$second"]]""",
            """["$logical","$manifest",["$second","$first"]]""",
            """["$logical","$manifest",["$first"]]""",
        )) assertThat(decode(reply)).isNull()
    }

    @Test
    fun rawPreviewDocumentBindsEveryFragmentAndStreamsOnOverflow() {
        val writes = mutableListOf<String>()
        val document = RawPreviewDocument { writes += it }
        document.append("{\"header\":")
        document.append("\"🧪\"}")
        fun decode(value: String) = document.decode(Json.parseToJsonElement(value).jsonArray)
        assertThat(decode("""["{\"header\":\"🧪\"}"]""")).isEqualTo("{\"header\":\"🧪\"}")
        assertThat(decode("""["{\"header\":\"🔍\"}"]""")).isNull()
        assertThat(decode("""["{\"header\":\"🧪\"}","trailing"]""")).isNull()
        assertThat(writes).isEmpty()
        val oversized = "x".repeat(32_768)
        document.append(oversized)
        document.append("\n")
        assertThat(writes).containsExactly("{\"header\":", "\"🧪\"}", oversized, "\n").inOrder()
        assertThat(decode("""["{\"header\":\"🧪\"}"]""")).isNull()
    }

    @Test
    fun rawTypeScopeRejectsForeignDuplicateAndMissingRanks() {
        fun decode(value: String, expected: Set<Int> = setOf(2, 0)) =
            decodeRawPreviewTypeScope(Json.parseToJsonElement(value).jsonArray, expected)
        assertThat(decode("[[2,0]]")).containsExactly(2, 0).inOrder()
        assertThat(decode("[[]]", emptySet())).isEmpty()
        for (reply in listOf("[[2,1]]", "[[2,2]]", "[[2]]", "[[2,0,1]]", """[["2",0]]""", "[2,0]")) {
            assertThat(decode(reply)).isNull()
        }
    }

    @Test
    fun rawPreviewRangeAdmissionAcceptsOnlyOneBoolean() {
        fun decode(value: String) = decodeRawRangeAdmission(Json.parseToJsonElement(value).jsonArray)
        assertThat(decode("[true]")).isTrue()
        assertThat(decode("[false]")).isFalse()
        for (reply in listOf("[]", "[true,false]", """["false"]""", "[null]", "[0]")) {
            assertThat(decode(reply)).isNull()
        }
    }

    @Test
    fun syntheticRawPreviewFixtureUsesOnlyTheRequestedIntervalAndTypes() = runBlocking {
        val date = LocalDate.of(2026, 7, 1)
        val request = RawSnapshotExportRunner.buildRequest(date, date, ZoneId.of("UTC"), ExportSettings())
            .copy(scope = RawSnapshotScope.SELECTED_RECORD_TYPES, selectedMetricIds = setOf("steps"))
        val fixture = SyntheticRawPreviewRepository
        val items = fixture.stream(request).toList()
        assertThat(fixture.stream(request).toList()).isEqualTo(items)
        val record = items.filterIsInstance<RawExportItem.Record>().single().record
        assertThat(record.startTime).isEqualTo(request.startTime)
        assertThat(record.endTime?.epochSecond).isEqualTo(request.startTime.epochSecond + 60)
        assertThat(record.fields.toString()).isEqualTo("""{"count":11}""")
        assertThat(items.filterIsInstance<RawExportItem.TypeReport>().single().report.recordCount).isEqualTo(1L)
        val unselected = fixture.stream(request.copy(selectedMetricIds = setOf("weight"))).toList()
        assertThat(unselected.filterIsInstance<RawExportItem.Record>()).isEmpty()
        assertThat(unselected.filterIsInstance<RawExportItem.TypeReport>().single().report.status)
            .isEqualTo(RawTypeStatus.NOT_SELECTED)
        assertThat(unselected.last()).isEqualTo(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
        for (second in listOf(Long.MIN_VALUE, Long.MAX_VALUE)) {
            val exact = request.copy(startTime = RawInstant(second, 5), endTime = RawInstant(second, 7))
            val admitted = fixture.stream(exact).toList().filterIsInstance<RawExportItem.Record>().single().record
            assertThat(admitted.startTime).isEqualTo(exact.startTime)
            assertThat(admitted.endTime).isEqualTo(exact.endTime)
        }
    }

    @Test
    fun privateApiArtifactCleanupDeletesSensitiveBytes() {
        val file = File.createTempFile("healthmd-raw-cleanup", ".json")
        file.writeText("sensitive-health-data")

        assertThat(RawSnapshotExportRunner.cleanupPrivateArtifact(file)).isTrue()
        assertThat(file.exists()).isFalse()
    }

    @Test
    fun immutableFileNameIncludesRangeSchemaSnapshotAndFormat() {
        val name = SafRawExportStorage.stableFileName(
            "healthmd-raw-2026-01-01_to_2026-01-31-schema-v1",
            "0123456789abcdef",
            RawExportFormat.NDJSON,
        )

        assertThat(name).isEqualTo(
            "healthmd-raw-2026-01-01_to_2026-01-31-schema-v1-0123456789abcdef.ndjson",
        )
    }
}
