package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.test.core.app.ApplicationProvider
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.DailyAggregateRustPlanner
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportArtifactMismatchDimension
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptV6PreviewPlanner
import com.healthmd.domain.exportengine.ProfileScopedLocalExportEnginePolicyResolver
import com.healthmd.domain.exportengine.QualifiedWakeDateV6PreviewShadow
import com.healthmd.domain.exportengine.RustExportEngine
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowException
import com.healthmd.domain.exportengine.TypeScriptDailyShadowFailureReason
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepDayAttributionOverride
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.Locale
import kotlin.time.Duration.Companion.nanoseconds
import kotlinx.coroutines.Job
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class WakeDateV6MixedFolderWriterTest {
    private enum class Scenario {
        NATIVE_ONLY, MATCHED, CANDIDATE_MISMATCH, CANDIDATE_FAILED, PROVIDER_FAILED,
        CANCELLED_BEFORE_WRITE, NO_CONSENT, CROSSED_FOLDER,
    }

    @Test fun nativeOnlyPublishesEachFrozenArtifactOnce() = verifyWriter(Scenario.NATIVE_ONLY)

    @Test fun packagedComparisonRunsAfterAllFourNativePublishes() = verifyWriter(Scenario.MATCHED)

    @Test fun validCandidateMismatchPreservesTheSettledNativeWrite() = verifyWriter(Scenario.CANDIDATE_MISMATCH)

    @Test fun cancellationAfterNativePlanningNeverOpensTheProvider() = verifyWriter(Scenario.CANCELLED_BEFORE_WRITE)

    @Test fun candidateFailurePreservesTheSettledNativeWrite() = verifyWriter(Scenario.CANDIDATE_FAILED)

    @Test fun providerFailurePreservesTheNativePrefixWithoutComparisonOrRetry() = verifyWriter(Scenario.PROVIDER_FAILED)

    @Test fun missingConsentLeavesTheWriteNativeOnly() = verifyWriter(Scenario.NO_CONSENT)

    @Test fun crossedFolderLeavesTheWriteNativeOnly() = verifyWriter(Scenario.CROSSED_FOLDER)

    private fun verifyWriter(scenario: Scenario): Unit = runBlocking {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Debug writer and configured host Rust JNI library are required",
            BuildConfig.EXPORT_ENGINE_DEBUGGABLE && library != null && Files.isRegularFile(Path.of(library)))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previousLibrary = System.getProperty(property)
        val previousLocale = Locale.getDefault()
        val fixture = fixture()
        val displayDate = LocalDate.parse(fixture.text("owner_date"))
        val zone = ZoneId.of(fixture.text("calendar_timezone"))
        val captureContext = AndroidCaptureContext(zone, SleepDayAttribution.MORNING_ENDS)
        val capture = Json.decodeFromJsonElement(HealthData.serializer(), fixture.getValue("frozen_capture"))
        val formats = fixture.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
        val settings = ExportSettings(
            exportFormat = formats.first(),
            exportFormats = formats.toSet(),
            exportTarget = ExportTarget.DEVICE_FOLDER,
            writeMode = WriteMode.OVERWRITE,
            includeMetadata = true,
            metricSelection = MetricSelectionState(
                enabledMetrics = fixture.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet(),
            ),
            detailOverrides = mapOf(ExportDetailGroup.SLEEP.wireId to ExportDetailChoice.DETAILED.wireId),
        ).let { it.copy(formatCustomization = it.formatCustomization.copy(
            unitPreference = UnitPreference.METRIC, includeAndroidNativeFields = true,
        )) }
        val expectedRaw = expectedPlan(fixture, "rust_aggregate_plan")
        val expectedPublic = expectedPlan(fixture, "public_plan")
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true, fourFormatDate = displayDate)
        try {
            System.setProperty(property, requireNotNull(library))
            Locale.setDefault(Locale.US)
            val provider = controller.get()
            val originalIds = provider.outputIdsByPath()
            val originalBytes = provider.outputBytesByPath()
            assertEquals(expectedPublic.map { it.path }.toSet(), originalIds.keys)
            val expectedOrder = expectedPublic.map { originalIds.getValue(it.path) }
            if (scenario == Scenario.PROVIDER_FAILED) provider.refuseWritesAt(expectedPublic[2].path)

            val context = ApplicationProvider.getApplicationContext<Context>()
            val client = mockk<HealthConnectClient>()
            coEvery { client.readRecords(any<ReadRecordsRequest<SleepSessionRecord>>()) } returns
                ReadRecordsResponse(listOf(sleepRecord()), null)
            val manager = HealthConnectManager(context, client)
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } returns captureContext
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                assertEquals(listOf(displayDate), firstArg<List<LocalDate>>())
                assertEquals(zone, arg<ZoneId>(3))
                assertEquals(SleepDayAttributionOverride.Value(SleepDayAttribution.MORNING_ENDS),
                    arg<SleepDayAttributionOverride>(5))
                val detail = arg<ExportDetailSelection>(6)
                val sleep = manager.fetchHealthDataRange(
                    listOf(displayDate), DataTypeSelection().deselectAll().copy(sleep = true), detail.any, zone,
                    sleepDayAttribution = SleepDayAttribution.MORNING_ENDS, detail = detail,
                ).single().sleep
                val facts = fixture.getValue("capture_facts").jsonObject
                assertEquals(facts.text("total_sleep_elapsed_nanoseconds").toLong().nanoseconds, sleep.totalDuration)
                assertEquals(capture.sleep.sessions, sleep.sessions)
                assertEquals(capture.sleep.stages, sleep.stages)
                listOf(capture.copy(sleep = sleep))
            }

            val core = HealthMdCoreService()
            assertTrue(core.checkReadiness().isReady)
            val input = mutableListOf<ExportRenderInput>()
            val rawPlans = mutableListOf<ExportArtifactPlan>()
            val rust = spyk(RustExportEngine(core))
            every { rust.render(any(), any(), any()) } answers {
                input += firstArg<ExportRenderInput>()
                callOriginal().also(rawPlans::add)
            }
            val native = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = rust)
            val publicPlans = mutableListOf<ExportArtifactPlan>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var offers = 0
            var candidateWriteOrder: List<String>? = null
            var candidatePublishedBytes: Map<String, ByteArray>? = null
            var candidateBoundInput: ExportRenderInput? = null
            val observer = requireNotNull(QualifiedWakeDateV6PreviewShadow.observer(
                DailyAggregateTypeScriptCandidatePlanner { request ->
                    offers++
                    candidateWriteOrder = provider.outputAttempts.toList()
                    candidatePublishedBytes = provider.outputBytesByPath()
                    val bound = QualifiedWakeDateV6PreviewShadow.boundAggregateInput()
                    candidateBoundInput = bound
                    if (scenario == Scenario.CANDIDATE_FAILED) {
                        throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                    }
                    val candidate = NativeTypeScriptV6PreviewPlanner { TypeScriptDailyShadowProcessHost() }
                        .planAggregate(checkNotNull(bound), request)
                    if (scenario == Scenario.CANDIDATE_MISMATCH) candidateWithDifferentCsv(candidate) else candidate
                }, TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { error("v6 must use the native Rust path") },
                policyResolver = ProfileScopedLocalExportEnginePolicyResolver(),
                rustPlanner = DailyAggregateRustPlanner { request ->
                    assertEquals(AndroidExportProfile.android_sleep_v6, request.profile)
                    assertEquals(ExportEngineMode.rust, request.mode)
                    native.plan(request).also { publicPlans += it.plan }
                },
                idSource = DailyAggregateExportIdSource {
                    DailyAggregateExportIds(fixture.text("request_id"), fixture.text("session_id"))
                },
                wakeDateV6PreviewShadowObserver = observer,
            )
            val settingsRepository = mockk<SettingsRepository>()
            coEvery { settingsRepository.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            var exportJob: Job? = null
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), settingsRepository,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, operationSettings ->
                    planner.plan(data, operationSettings).also {
                        if (scenario == Scenario.CANCELLED_BEFORE_WRITE) checkNotNull(exportJob).cancel()
                    }
                })
            val orchestrator = ExportOrchestrator(health, repository)
            suspend fun export() = orchestrator.exportDates(listOf(displayDate), settings)
            suspend fun execute() = if (scenario == Scenario.NATIVE_ONLY) {
                withInteractiveRouteConsent { export() }
            } else {
                val tree = ForegroundOwnedDocumentsProvider.TREE_URI
                QualifiedWakeDateV6PreviewShadow.withSyntheticFolderWriteComparison(
                    if (scenario == Scenario.CROSSED_FOLDER) "$tree-crossed" else tree,
                ) {
                    if (scenario == Scenario.NO_CONSENT) export() else withInteractiveRouteConsent { export() }
                }
            }

            val result = if (scenario == Scenario.CANCELLED_BEFORE_WRITE) {
                val cancelled = launch {
                    exportJob = coroutineContext.job
                    execute()
                }
                cancelled.join()
                assertTrue(cancelled.isCancelled)
                null
            } else execute()

            coVerify(exactly = 1) { health.resolveCaptureContext(any(), any()) }
            coVerify(exactly = 1) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 1) { client.readRecords(any<ReadRecordsRequest<SleepSessionRecord>>()) }
            assertEquals(fixture.text("render_configuration_utf8"), input.single().configurationBytes().decodeToString())
            assertEquals(fixture.getValue("render_batches_utf8").jsonArray.single().jsonPrimitive.content,
                input.single().renderBatches().single().decodeToString())
            assertPlan(expectedRaw, rawPlans.single())
            assertPlan(expectedPublic, publicPlans.single())
            assertEquals(originalIds, provider.outputIdsByPath())
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())

            if (scenario == Scenario.CANCELLED_BEFORE_WRITE) {
                assertTrue(provider.events.none { it.startsWith("open:") })
                assertTrue(provider.outputAttempts.isEmpty())
                assertTrue(provider.outputDocumentIds.isEmpty())
                assertTrue(provider.outputModes.isEmpty())
                val actual = provider.outputBytesByPath()
                originalBytes.forEach { (path, bytes) -> assertArrayEquals(path, bytes, actual.getValue(path)) }
            } else if (scenario == Scenario.PROVIDER_FAILED) {
                checkNotNull(result)
                assertFalse(result.isFullSuccess)
                assertEquals(0, result.successCount)
                assertEquals(ExportFailureReason.FILE_WRITE_ERROR, result.failedDateDetails.single().reason)
                assertEquals(expectedOrder.take(3), provider.outputAttempts)
                assertEquals(expectedOrder.take(2), provider.outputDocumentIds)
                assertEquals(listOf("wt", "wt"), provider.outputModes)
                val actual = provider.outputBytesByPath()
                assertPublished(expectedPublic.take(2), actual)
                expectedPublic.drop(2).forEach { artifact ->
                    assertArrayEquals(artifact.path, originalBytes.getValue(artifact.path), actual.getValue(artifact.path))
                }
            } else {
                assertTrue(checkNotNull(result).isFullSuccess)
                assertEquals(expectedOrder, provider.outputAttempts)
                assertEquals(expectedOrder, provider.outputDocumentIds)
                assertEquals(List(expectedOrder.size) { "wt" }, provider.outputModes)
                assertPublished(expectedPublic, provider.outputBytesByPath())
            }

            if (scenario in setOf(Scenario.MATCHED, Scenario.CANDIDATE_MISMATCH, Scenario.CANDIDATE_FAILED)) {
                assertEquals(expectedOrder, candidateWriteOrder)
                assertPublished(expectedPublic, checkNotNull(candidatePublishedBytes))
                assertSame(input.single(), candidateBoundInput)
                assertNotNull(candidateBoundInput?.v6CapturedSemanticInput)
            }
            when (scenario) {
                Scenario.MATCHED -> {
                    assertEquals(1, offers)
                    assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                }
                Scenario.CANDIDATE_MISMATCH -> {
                    assertEquals(1, offers)
                    val comparison = (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison
                    assertFalse(comparison.matches)
                    val csvIndex = expectedPublic.indexOfFirst { it.path.endsWith(".csv") }
                    assertEquals(setOf(
                        csvIndex to ExportArtifactMismatchDimension.ARTIFACT_ID,
                        csvIndex to ExportArtifactMismatchDimension.SHA256,
                        csvIndex to ExportArtifactMismatchDimension.BYTES,
                    ), comparison.mismatches.map { it.artifactIndex to it.dimension }.toSet())
                }
                Scenario.CANDIDATE_FAILED -> {
                    assertEquals(1, offers)
                    assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                        (evidence.single() as TypeScriptDailyShadowEvidence.Failed).reason)
                }
                else -> {
                    assertEquals(0, offers)
                    assertTrue(evidence.isEmpty())
                }
            }
        } finally {
            controller.shutdown()
            Locale.setDefault(previousLocale)
            if (previousLibrary == null) System.clearProperty(property) else System.setProperty(property, previousLibrary)
        }
    }

    private fun candidateWithDifferentCsv(plan: ExportArtifactPlan): ExportArtifactPlan {
        val csv = plan.items.single { it.relativePath.endsWith(".csv") }
        val source = csv.content.decodeToString()
        val expected = ",Body,Weight,72.125,kg,"
        check(source.contains(expected))
        val bytes = source.replaceFirst(expected, ",Body,Weight,73.125,kg,").encodeToByteArray()
        val sha = sha256Hex(bytes)
        val changed = csv.copy(
            artifactId = artifactIdHex(plan.requestId, plan.sessionId, plan.profile, csv.relativePath,
                csv.mediaType, csv.writeMode, sha),
            content = bytes,
        )
        return plan.copy(items = plan.items.map { if (it === csv) changed else it })
    }

    private fun fixture(): JsonObject {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-v6-wake-date-preview-mixed-rich-sleep-replay-v1.json",
        )
        val bytes = Files.readAllBytes(path)
        assertEquals(651018, bytes.size)
        assertEquals("0f169ae20db9386cb209695386967eb1f5dbe826b1c1b917ccc9ab614cef5da6", sha256Hex(bytes))
        return Json.parseToJsonElement(bytes.decodeToString()).jsonObject.getValue("cases").jsonArray
            .map { it.jsonObject }.single { it.text("id") == "detailed-true" }
    }

    private fun sleepRecord(): SleepSessionRecord {
        val start = Instant.parse("2026-11-01T02:00:00.123456789Z")
        val split = Instant.parse("2026-11-01T05:43:30.234567891Z")
        val end = Instant.parse("2026-11-01T12:00:00.987654321Z")
        return SleepSessionRecord(
            startTime = start, startZoneOffset = ZoneOffset.of("-04:00"),
            endTime = end, endZoneOffset = ZoneOffset.of("-05:00"),
            title = "Synthetic|mixed sleep", notes = "source `clock`",
            metadata = Metadata.manualEntry(),
            stages = listOf(
                SleepSessionRecord.Stage(start, split, SleepSessionRecord.STAGE_TYPE_DEEP),
                SleepSessionRecord.Stage(split, end, SleepSessionRecord.STAGE_TYPE_LIGHT),
            ),
        )
    }

    private data class ExpectedArtifact(val path: String, val bytes: ByteArray)

    private fun expectedPlan(fixture: JsonObject, key: String): List<ExpectedArtifact> {
        val raw = fixture.text("${key}_utf8")
        assertEquals(fixture.text("${key}_sha256"), sha256Hex(raw.encodeToByteArray()))
        return Json.parseToJsonElement(raw).jsonObject.getValue("items").jsonArray.map { entry ->
            val item = entry.jsonObject
            ExpectedArtifact(item.text("relative_path"), Base64.getDecoder().decode(item.text("content_base64")))
        }
    }

    private fun assertPlan(expected: List<ExpectedArtifact>, plan: ExportArtifactPlan) {
        assertEquals(AndroidExportProfile.android_sleep_v6, plan.profile)
        assertEquals(expected.map { it.path }, plan.items.map { it.relativePath })
        expected.zip(plan.items).forEach { (artifact, item) ->
            assertArrayEquals(artifact.path, artifact.bytes, item.content)
        }
    }

    private fun assertPublished(expected: List<ExpectedArtifact>, actual: Map<String, ByteArray>) {
        expected.forEach { assertArrayEquals(it.path, it.bytes, actual.getValue(it.path)) }
    }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
