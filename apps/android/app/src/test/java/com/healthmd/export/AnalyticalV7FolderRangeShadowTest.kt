package com.healthmd.export

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.AnalyticalV7FolderObserver
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.Called
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test

class AnalyticalV7FolderRangeShadowTest {
    @Test fun syntheticSelectionRequiresTheAuthorizedE2eBuildFlag() {
        assertTrue(FolderPreviewPlanCandidate.canSelectSyntheticV7("e2e", true, true, true))
        assertFalse(FolderPreviewPlanCandidate.canSelectSyntheticV7("e2e", true, true, false))
        assertFalse(FolderPreviewPlanCandidate.canSelectSyntheticV7("e2e", true, false, true))
        assertFalse(FolderPreviewPlanCandidate.canSelectSyntheticV7("e2e", false, true, true))
        assertFalse(FolderPreviewPlanCandidate.canSelectSyntheticV7("debug", true, true, true))
        assertFalse(FolderPreviewPlanCandidate.canSelectSyntheticV7("release", false, true, true))
    }

    @Test fun selectsFreshRangeDaysIndependentlyAgainstTheFrozenNativeFiles() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixture = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
            .resolve("android-v7-native-three-day-folder-v1.json").toFile().readBytes()
        assertEquals(7009, fixture.size)
        assertEquals("14b4fb5afba6483635617a10d2345f39ff3b5118ed80d1e287a3b4470a960149", sha256Hex(fixture))
        val corpus = Json.parseToJsonElement(fixture.decodeToString()).jsonObject
        val days = Json.parseToJsonElement(corpus.getValue("matrix").jsonObject.getValue("utf8").jsonPrimitive.content)
            .jsonArray.map { it.jsonObject }.associateBy { LocalDate.parse(it.getValue("date").jsonPrimitive.content) }
        val settings = Json.decodeFromString(ExportSettings.serializer(), days.values.first().getValue("settings").jsonPrimitive.content)
        val captures = days.mapValues { (_, row) ->
            val capture = corpus.getValue("captures").jsonObject.getValue(row.getValue("captureFile").jsonPrimitive.content).jsonObject
            Json.decodeFromString(HealthData.serializer(), capture.getValue("utf8").jsonPrimitive.content)
        }
        val newest = days.keys.first()
        val oldest = days.keys.last()
        val requested = listOf(newest, newest.minusDays(1), oldest)
        val outputs = listOf(newest, oldest)
        val scan = List(17) { newest.plusDays(11).minusDays(it.toLong()) }
        val earlyScan = List(17) { newest.plusDays(7).minusDays(it.toLong()) }
        val gappedScan = scan - scan[2]
        for (control in listOf("native", "selected", "second-refused", "factory-cancelled", "render-cancelled",
                "caller-cancelled", "duplicate", "clipped", "unmarked-production",
                "short-gap", "scan", "scan-refused", "scan-capped", "scan-duplicate", "scan-gap", "scan-gap-refused",
                "scan-native")) {
            val reads = mutableListOf<LocalDate>()
            val native = mutableListOf<LocalDate>()
            var hosts = 0
            val cancelledHosts = AtomicInteger()
            val closedHosts = AtomicInteger()
            lateinit var previewRequest: Deferred<ExportPreview>
            val settingsRepository = mockk<SettingsRepository>()
            coEvery { settingsRepository.getExportFolderUri() } returns null
            val manager = mockk<FileExportManager>()
            val health = mockk<HealthRepository>()
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            assertTrue(QualifiedAnalyticalV7FolderShadow.admitsSyntheticCapture(settings, clock, requested.size))
            assertFalse(QualifiedAnalyticalV7FolderShadow.admitsSyntheticCapture(settings,
                clock.copy(sleepDayAttribution = SleepDayAttribution.MORNING_ENDS), requested.size))
            coEvery { health.resolveCaptureContext(any(), any()) } returns clock
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val date = firstArg<List<LocalDate>>().single()
                reads += date
                listOf(captures[date] ?: HealthData(date))
            }
            every { health.isBeforeFirstUnlock() } returns false
            val candidate = FolderPreviewPlanCandidate(null, { DailyAggregateExportIds("unused", "unused") },
                analyticalV7 = TypeScriptDailyShadowHostFactory {
                    hosts++
                    check(control !in setOf("second-refused", "scan-refused", "scan-gap-refused") || hosts == 1)
                    if (control == "factory-cancelled" && hosts == 2) throw CancellationException("Candidate could not open")
                    val host = TypeScriptDailyShadowProcessHost(v7Folder = true)
                    if (!(control == "render-cancelled" && hosts == 2) && control != "caller-cancelled") {
                        host
                    } else object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            if (Json.parseToJsonElement(controlJSON).jsonObject.getValue("op").jsonPrimitive.content ==
                                "renderV7FourFormatPreview") {
                                if (control == "caller-cancelled") previewRequest.cancel()
                                throw CancellationException("Candidate ended during rendering")
                            }
                            return host.execute(controlJSON, chunkBase64)
                        }

                        override fun cancel() {
                            cancelledHosts.incrementAndGet()
                            host.cancel()
                        }

                        override fun close() {
                            closedHosts.incrementAndGet()
                            host.close()
                        }
                    }
                }, requireSyntheticV7Capture = control == "unmarked-production")
            val repo = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                settingsRepository, folderPreviewPlanCandidate = candidate.takeUnless {
                    control in setOf("native", "unmarked-production", "scan-native")
                },
                syntheticV7PreviewCandidate = { candidate.takeIf { control == "unmarked-production" } },
                dailyAggregatePlanner = { data, _ ->
                    native += data.date
                    LocalDailyAggregatePlanningResult.Legacy
                })
            val input = when (control) {
                "duplicate" -> requested + oldest
                "scan-duplicate" -> scan + oldest
                "short-gap" -> outputs
                "scan-gap", "scan-gap-refused" -> gappedScan
                "scan-capped" -> earlyScan
                "scan", "scan-refused", "scan-native" -> scan
                else -> requested
            }
            val limit = when (control) {
                "clipped" -> 1
                "scan-capped" -> 2
                else -> ExportOrchestrator.MAX_PREVIEW_DAYS
            }
            previewRequest = async(start = CoroutineStart.LAZY) {
                ExportOrchestrator(health, repo).previewDates(input.reversed(), settings, limit)
            }
            if (control == "caller-cancelled") {
                try {
                    previewRequest.await()
                    fail("Caller cancellation must stop the preview")
                } catch (_: CancellationException) {
                    assertTrue(previewRequest.isCancelled)
                }
                assertEquals(listOf(newest), reads)
                assertTrue(native.isEmpty())
                assertEquals(1, hosts)
                assertEquals(1, cancelledHosts.get())
                assertEquals(1, closedHosts.get())
                verify { manager wasNot Called }
                continue
            }
            val preview = previewRequest.await()
            val expectedOutputs = if (control == "clipped") outputs.take(1) else outputs
            assertEquals(expectedOutputs, preview.days.map { it.date })
            val expectedReads = when (control) {
                "clipped" -> requested.take(1)
                "scan-capped" -> earlyScan.take(10)
                else -> input.distinct().take(ExportOrchestrator.MAX_PREVIEW_FETCH_ATTEMPTS)
            }
            assertEquals(expectedReads, reads)
            assertEquals(input.distinct().size > reads.size, preview.isTruncated)
            assertEquals(if (control in setOf("selected", "second-refused", "factory-cancelled", "render-cancelled", "short-gap", "scan", "scan-refused",
                    "scan-capped", "scan-gap", "scan-gap-refused")) 2 else 0, hosts)
            assertEquals(when (control) {
                "selected", "short-gap", "scan", "scan-capped", "scan-gap" -> emptyList()
                "second-refused", "factory-cancelled", "render-cancelled", "scan-refused", "scan-gap-refused" -> listOf(oldest)
                else -> expectedOutputs
            }, native)
            assertEquals(if (control == "render-cancelled") 1 else 0, cancelledHosts.get())
            assertEquals(cancelledHosts.get(), closedHosts.get())
            for (day in preview.days) {
                val expected = days.getValue(day.date).getValue("artifacts").jsonArray.map { it.jsonObject }
                assertEquals(expected.map { it.getValue("relativePath").jsonPrimitive.content }, day.files.map { it.relativePath })
                for ((item, file) in expected.zip(day.files)) {
                    assertEquals(item.getValue("format").jsonPrimitive.content, file.format.name)
                    assertEquals(item.getValue("byteCount").jsonPrimitive.int, file.byteCount)
                    assertEquals(item.getValue("sha256").jsonPrimitive.content, sha256Hex(file.content.encodeToByteArray()))
                }
                assertTrue(day.sideEffects.isEmpty())
            }
            verify { manager wasNot Called }
        }
    }

    @Test fun nativeRangeRetainsPreviewAndPublicationOrder() = runTest {
        val range = Range()
        val native = range.nativePreview()
        val compared = range.orchestrator(range.observer())

        assertEquals(native, compared.previewDates(range.days.reversed() + range.oldest, range.settings))
        assertEquals(listOf(listOf(range.newest), listOf(range.empty), listOf(range.oldest)), range.requests)
        assertEquals(listOf(range.newest, range.oldest), range.comparedDates)
        assertTrue(range.writes.isEmpty())
        range.requests.clear()
        range.comparedDates.clear()
        range.evidence.clear()

        val result = withInteractiveRouteConsent { compared.exportDates(range.days, range.settings) }
        assertEquals(2, result.successCount)
        assertEquals(range.days, range.requests.flatten())
        assertEquals(range.empty, result.failedDateDetails.single().date)
        assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
        assertEquals(listOf(range.oldest, range.newest), range.comparedDates)
        assertEquals(native.days.reversed().flatMap { day -> day.files.map { it.relativePath to it.content } }, range.writes)
        assertEquals(listOf(Comparison.MATCH, Comparison.MATCH), range.evidence)
        assertEquals(4, range.closed.get())
    }

    @Test fun cancelledPostWriteComparisonRetainsPublishedDaysAndStopsLaterWrites() = runTest {
        for (cancelIndex in 0..1) {
            val range = Range()
            val native = range.nativePreview().days.reversed()
            val published = native.take(cancelIndex + 1)
            lateinit var export: Deferred<ExportResult>
            val compared = range.orchestrator(range.observer { date ->
                if (date == published.last().date) export.cancel()
            })
            export = async(start = CoroutineStart.LAZY) {
                withInteractiveRouteConsent { compared.exportDates(range.days, range.settings) }
            }
            try {
                export.await()
                fail("The cancelled export must not complete normally")
            } catch (_: CancellationException) {
                assertTrue(export.isCancelled)
            }
            val requested = range.requests.flatten()
            assertEquals(range.days.take(requested.size), requested)
            assertTrue(published.last().date in requested)
            assertEquals(published.map { it.date }, range.comparedDates)
            assertEquals(published.flatMap { day -> day.files.map { it.relativePath to it.content } }, range.writes)
            assertEquals(List(cancelIndex) { Comparison.MATCH }, range.evidence)
            assertEquals(cancelIndex + 1, range.closed.get())
        }
    }

    private class Range {
        private val seed = ExportSignatureFixtures.syntheticDayV7
        val newest = seed.date
        val empty = newest.minusDays(1)
        val oldest = newest.minusDays(2)
        val days = listOf(oldest, empty, newest)
        val requests = mutableListOf<List<LocalDate>>()
        val writes = mutableListOf<Pair<String, String>>()
        val comparedDates = mutableListOf<LocalDate>()
        val evidence = mutableListOf<Comparison>()
        val closed = AtomicInteger()
        val settings = ExportSettings(
            exportFormats = ExportFormat.entries.toSet(),
            formatCustomization = FormatCustomization.analyticalDefault(),
            dataTypes = DataTypeSelection().deselectAll().copy(body = true, activity = true),
            metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "weight", "distance")),
            filenameFormat = "day-{date}",
            folderStructure = "{year}/{month}",
        ).withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.ACTIVITY, ExportDetailChoice.DETAILED)

        private val source = mapOf(
            newest to seed,
            empty to HealthData(empty),
            oldest to HealthData(oldest, activity = ActivityData(steps = 1539, walkingRunningDistance = 1200.0)),
        )
        private val captureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        private val capture = mockk<HealthRepository>()
        private val preferences = mockk<SettingsRepository>()
        private val manager = mockk<FileExportManager>()
        private val replies = mutableMapOf<LocalDate, String>()

        init {
            coEvery { capture.resolveCaptureContext(any(), any()) } returns captureContext
            coEvery { capture.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val dates = firstArg<List<LocalDate>>()
                requests += dates
                dates.map(source::getValue)
            }
            every { capture.isBeforeFirstUnlock() } returns false
            val folder = "content://synthetic.v7.range/tree/root"
            coEvery { preferences.getExportFolderUri() } returns folder
            every { manager.writeFile(folder, any(), any(), any(), any(), any()) } answers {
                assertEquals(FileExportManager.WriteMode.OVERWRITE, arg<FileExportManager.WriteMode>(5))
                writes += "${arg<String>(1)}/${arg<String>(2)}.${arg<String>(3)}" to arg<String>(4)
                true
            }
        }

        fun orchestrator(observer: AnalyticalV7FolderObserver? = null) =
            ExportOrchestrator(capture, ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                ObsidianBasesExporter(), preferences, analyticalV7FolderObserver = observer))

        suspend fun nativePreview() = orchestrator().previewDates(days, settings).also { preview ->
            assertEquals(listOf(newest, oldest), preview.days.map { it.date })
            assertTrue(writes.isEmpty())
            requests.clear()
            for (day in preview.days) {
                assertEquals(ExportFormat.entries, day.files.map { it.format })
                val keys = listOf("markdown", "bases", "json", "csv")
                val fields = buildJsonObject {
                    for ((key, file) in keys.zip(day.files)) {
                        put(key, Base64.getEncoder().encodeToString(file.content.encodeToByteArray()))
                    }
                }
                replies[day.date] = """{"ok":true,"result":$fields}"""
            }
        }

        fun observer(onCompare: (LocalDate) -> Unit = {}): AnalyticalV7FolderObserver = checkNotNull(
            QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
                object : TypeScriptDailyShadowHostClient {
                    override fun execute(controlJSON: String, chunkBase64: String): String = when (controlJSON) {
                        """{"version":1,"op":"acceptV7BodyPreviewSettings"}""" -> {
                            assertEquals(settings, Json.decodeFromString(ExportSettings.serializer(),
                                Base64.getDecoder().decode(chunkBase64).decodeToString()))
                            """{"ok":true,"result":null}"""
                        }
                        """{"version":1,"op":"renderV7FourFormatPreview"}""" -> {
                            val data = Json.decodeFromString(HealthData.serializer(),
                                Base64.getDecoder().decode(chunkBase64).decodeToString())
                            val expected = source.getValue(data.date).filtered(settings.effectiveDataTypeSelection())
                                .filtered(settings.metricSelection, captureContext)
                            assertEquals(expected, data)
                            comparedDates += data.date
                            onCompare(data.date)
                            replies.getValue(data.date)
                        }
                        """{"version":1,"op":"disposeSession"}""" -> """{"ok":true,"result":null}"""
                        else -> error("Unexpected v7 operation")
                    }

                    override fun cancel() = Unit
                    override fun close() {
                        closed.incrementAndGet()
                    }
                }
            }, evidence::add)
        )
    }
}
