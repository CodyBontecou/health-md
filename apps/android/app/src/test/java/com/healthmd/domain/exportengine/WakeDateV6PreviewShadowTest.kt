package com.healthmd.domain.exportengine

import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.ExactSourceIdentity
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepSessionEntry
import com.healthmd.domain.model.SleepStageEntry
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.registry.WakeDateSummaryUnits
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import io.mockk.Called
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.io.File
import java.nio.file.Files
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Base64
import java.util.Locale
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.nanoseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.intOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Assume.assumeTrue

class WakeDateV6PreviewShadowTest {
    @Test
    fun wiredWakeDateCandidateRequiresAnAuthorizedOptInBuild() {
        for (buildType in listOf("debug", "release", "e2e")) {
            for (debuggable in listOf(false, true)) {
                for (enabled in listOf(false, true)) {
                    for (authorized in listOf(false, true)) {
                        assertEquals(
                            buildType == "e2e" && debuggable && enabled && authorized,
                            FolderPreviewPlanCandidate.canSelectSyntheticV6(buildType, debuggable, enabled, authorized),
                        )
                    }
                }
            }
        }
    }

    @Test
    fun sparseWakeDateFolderPairSelectsBothFrozenDaysOrFallsBackTogether() =
        checkSparseWakeDateFolderPreview(2)

    @Test
    fun sparseWakeDateFolderDayComposesEveryWriteModeAfterPlanning() =
        checkSparseWakeDateFolderPreview(1)

    private fun checkSparseWakeDateFolderPreview(dayCount: Int) = runBlocking {
        assumeTrue("Requires pinned Node and native Rust", System.getenv("HEALTHMD_NODE_BINARY") != null &&
            System.getenv("HEALTHMD_HOST_CORE_LIBRARY") != null)
        val fixture = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
            .resolve("android-v6-wake-date-preview-two-day-oracle-v1.json").toFile().readBytes()
        assertEquals(12068, fixture.size)
        assertEquals("32126305fa4a7ef5ad4b10b6e2638c6c67e0c2af639a882e7835a164f5423198", sha256Hex(fixture))
        val rows = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("days").jsonArray
            .take(dayCount).map { it.jsonObject }
        val captures = rows.map { row ->
            val capture = Json.parseToJsonElement(row.getValue("post_capture_utf8").jsonPrimitive.content).jsonObject
            HealthData(LocalDate.parse(row.getValue("owner_date").jsonPrimitive.content),
                sleep = SleepData(totalDuration = capture.getValue("total_sleep_seconds").jsonPrimitive.long.seconds,
                    lightSleep = capture.getValue("light_sleep_seconds").jsonPrimitive.long.seconds),
                activity = ActivityData(steps = capture.getValue("steps").jsonPrimitive.int))
        }.associateBy { it.date }
        val dates = captures.keys.toList()
        val expected = rows.map { Json.parseToJsonElement(it.getValue("public_plan_utf8").jsonPrimitive.content).jsonObject }
        val frames = rows.map { it.getValue("frames").jsonArray.map { frame -> frame.jsonObject } }
        val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeMetadata = false, metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")))
        val clock = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"), SleepDayAttribution.MORNING_ENDS)
        val native = AndroidDailyAggregateExportPlanner(nativePlanner = { error("Expected the v6 Rust planner") })
        for (writeMode in WriteMode.entries) {
            val previewSettings = settings.copy(writeMode = writeMode)
            for ((useCandidate, refuseLast) in listOf(false to false, true to false, true to true)) {
                val reads = mutableListOf<LocalDate>()
                val nativeCalls = mutableListOf<LocalDate>()
                val candidateCalls = mutableListOf<LocalDate>()
                var candidateIds = 0
                var exchanges = 0
                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    val date = arg<List<LocalDate>>(0).single()
                    reads += date
                    listOf(captures.getValue(date))
                }
                val preferences = mockk<SettingsRepository>()
                val folderUri = "content://synthetic-v6-range"
                var folderReads = 0
                coEvery { preferences.getExportFolderUri() } coAnswers {
                    if (useCandidate) assertEquals(dates, candidateCalls)
                    folderReads++
                    folderUri
                }
                val files = mockk<FileExportManager>()
                val destinationPaths = mutableListOf<String>()
                val existing = "synthetic existing content"
                every { files.readFileAtRelativePath(folderUri, any()) } answers {
                    if (useCandidate) assertEquals(dates, candidateCalls)
                    destinationPaths += secondArg<String>()
                    existing
                }
                val summary = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(NativeTypeScriptV6PreviewPlanner {
                    val transcript = frames[candidateCalls.lastIndex]
                    val host = TypeScriptDailyShadowProcessHost()
                    var index = 0
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val frame = transcript[index++]
                            assertEquals(frame.getValue("control_utf8").jsonPrimitive.content, controlJSON)
                            assertEquals(frame.getValue("chunk_base64").jsonPrimitive.content, chunkBase64)
                            return host.execute(controlJSON, chunkBase64).also {
                                assertEquals(frame.getValue("response_utf8").jsonPrimitive.content, it)
                                exchanges++
                            }
                        }
                    }
                })
                val candidate = if (!useCandidate) null else FolderPreviewPlanCandidate(
                    renderer = { throw AssertionError("Unexpected historical candidate") },
                    ids = {
                        candidateIds++
                        val plan = expected[candidateCalls.size]
                        DailyAggregateExportIds(plan.getValue("request_id").jsonPrimitive.content,
                            plan.getValue("session_id").jsonPrimitive.content)
                    },
                    wakeDateSummary = { request ->
                        assertEquals(dates, reads)
                        assertTrue(nativeCalls.isEmpty())
                        candidateCalls += request.data.date
                        check(!refuseLast || request.data.date != dates.last())
                        summary.plan(request)
                    })
                val repository = ExportRepositoryImpl(files, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), preferences, dailyAggregatePlanner = { data, captured ->
                        nativeCalls += data.date
                        native.plan(data, captured)
                    }, folderPreviewPlanCandidate = candidate)
                val preview = ExportOrchestrator(health, repository).previewDates(dates.reversed(), previewSettings, dayCount)
                assertEquals(dates, reads)
                assertEquals(if (useCandidate) dates else emptyList<LocalDate>(), candidateCalls)
                assertEquals(if (useCandidate) dayCount else 0, candidateIds)
                assertEquals(if (useCandidate && !refuseLast) emptyList<LocalDate>() else dates, nativeCalls)
                assertEquals(if (useCandidate && !refuseLast) 1 else dayCount, folderReads)
                assertEquals(if (!useCandidate) 0 else 2 * (dayCount - if (refuseLast) 1 else 0), exchanges)
                assertFalse(preview.isTruncated)
                assertEquals(dates, preview.days.map { it.date })
                for ((plan, day) in expected.zip(preview.days)) {
                    val item = plan.getValue("items").jsonArray.single().jsonObject
                    val file = day.files.single()
                    assertEquals(ExportFormat.JSON, file.format)
                    assertEquals(item.getValue("relative_path").jsonPrimitive.content, file.relativePath)
                    val incoming = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content).decodeToString()
                    val composed = if (writeMode == WriteMode.APPEND) "$existing\n$incoming" else incoming
                    assertArrayEquals(composed.encodeToByteArray(), file.content.encodeToByteArray())
                }
                if (writeMode == WriteMode.OVERWRITE) {
                    verify { files wasNot Called }
                } else {
                    assertEquals(preview.days.map { it.files.single().relativePath }, destinationPaths)
                }
            }
        }
    }

    @Test
    fun contiguousFolderRangesSelectEveryDayOrReplayTheOriginalNativeCaptures() = runBlocking {
        assumeTrue("Requires pinned Node and native Rust", System.getenv("HEALTHMD_NODE_BINARY") != null &&
            System.getenv("HEALTHMD_HOST_CORE_LIBRARY") != null)
        val fixture = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
            .resolve("android-v6-wake-date-preview-scalar-oracle-v1.json").toFile().readBytes()
        assertEquals(26020, fixture.size)
        assertEquals("1c75a03d989dbdd358fc51bf1bee5f2a127d5dcbcdd16e865749e0f696720f76", sha256Hex(fixture))
        val corpus = Json.parseToJsonElement(fixture.decodeToString()).jsonObject
        val rows = corpus.getValue("cases").jsonArray.take(6).map { it.jsonObject }
            .associateBy { LocalDate.parse(it.getValue("owner_date").jsonPrimitive.content) }
        val captures = rows.mapValues { (date, row) ->
            val facts = row.getValue("source_facts").jsonObject
            fun elapsed(name: String) = (facts.getValue("${name}_seconds").jsonPrimitive.longOrNull ?: 0L).seconds
            HealthData(date, sleep = SleepData(totalDuration = elapsed("total_sleep"), deepSleep = elapsed("deep_sleep"),
                lightSleep = elapsed("light_sleep"), remSleep = elapsed("rem_sleep"), awakeTime = elapsed("awake"),
                inBedTime = elapsed("in_bed")), activity = ActivityData(steps = facts.getValue("steps").jsonPrimitive.intOrNull))
        }
        val metrics = rows.values.first().getValue("selected_metrics").jsonArray
        assertTrue(rows.values.all { it.getValue("selected_metrics") == metrics })
        val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeMetadata = false, metricSelection = MetricSelectionState(enabledMetrics = metrics.map { it.jsonPrimitive.content }.toSet()))
        val clock = AndroidCaptureContext(ZoneId.of(corpus.getValue("calendar_timezone").jsonPrimitive.content), SleepDayAttribution.MORNING_ENDS)
        val planner = AndroidDailyAggregateExportPlanner(nativePlanner = { error("Expected the v6 Rust planner") })
        val candidate = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(
            NativeTypeScriptV6PreviewPlanner { TypeScriptDailyShadowProcessHost() })
        val dates = captures.keys.sorted().take(5).reversed()
        val reads = mutableListOf<LocalDate>()
        val nativeCalls = mutableListOf<LocalDate>()
        val offers = mutableListOf<LocalDate>()
        suspend fun preview(
            requested: List<LocalDate>, limit: Int = 5, reject: LocalDate? = null, missing: LocalDate? = null,
            failNative: LocalDate? = null, failCapture: LocalDate? = null,
            expectedReads: List<LocalDate> = requested.sortedDescending(),
        ): ExportPreview {
            reads.clear()
            nativeCalls.clear()
            offers.clear()
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } returns clock
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                val date = arg<List<LocalDate>>(0).single()
                reads += date
                check(date != failCapture)
                if (date == missing) emptyList() else listOfNotNull(captures[date])
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns null
            val files = mockk<FileExportManager>()
            val repository = ExportRepositoryImpl(files, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = { data, captured ->
                    nativeCalls += data.date
                    if (data.date == failNative) LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust)
                    else planner.plan(data, captured)
                }, folderPreviewPlanCandidate = FolderPreviewPlanCandidate(null,
                    { DailyAggregateExportIds("range-${offers.size}", "range-session-${offers.size}") },
                    wakeDateSummary = { request ->
                        assertEquals(expectedReads, reads)
                        assertTrue(nativeCalls.isEmpty())
                        offers += request.data.date
                        check(request.data.date != reject)
                        candidate.plan(request)
                    }))
            val progress = mutableListOf<LocalDate>()
            return ExportOrchestrator(health, repository).previewDates(requested, settings, limit) { current, total, date ->
                assertEquals(progress.size + 1, current)
                assertEquals(requested.distinct().size.coerceAtMost(14), total)
                progress += LocalDate.parse(date)
            }.also {
                assertEquals(reads, progress)
                verify { files wasNot Called }
                for (day in it.days.filter { day -> day.hasOutput }) {
                    val file = day.files.single()
                    val expected = rows.getValue(day.date)
                    assertEquals("health/${day.date}.json", file.relativePath)
                    assertEquals(0, file.previewOmittedByteCount)
                    assertArrayEquals(expected.getValue("public_body_utf8").jsonPrimitive.content.encodeToByteArray(), file.content.encodeToByteArray())
                }
            }
        }

        for (count in 3..5) {
            val range = dates.take(count)
            assertEquals(range, preview(range.reversed()).days.map { it.date })
            assertEquals(range, offers)
            assertEquals(range, reads)
            assertTrue(nativeCalls.isEmpty())
        }
        val middle = dates[2]
        assertEquals(dates, preview(dates, reject = middle).days.map { it.date })
        assertEquals(dates.take(3), offers)
        assertEquals(dates, reads)
        assertEquals(dates, nativeCalls)
        assertEquals(dates - middle, preview(dates, missing = middle).days.map { it.date })
        assertEquals(dates, reads)
        assertEquals(dates - middle, nativeCalls)
        assertTrue(offers.isEmpty())
        assertTrue(preview(dates, limit = 4).isTruncated)
        assertEquals(dates.take(4), reads)
        assertEquals(reads, nativeCalls)
        assertTrue(offers.isEmpty())
        for (outOfScope in listOf(dates + dates.first(), dates - middle, captures.keys.toList())) {
            preview(outOfScope, limit = 6)
            assertEquals(outOfScope.distinct().sortedDescending(), reads)
            assertEquals(reads, nativeCalls)
            assertTrue(offers.isEmpty())
        }
        val week = (0L..6L).map { dates.last().plusDays(it) }.reversed()
        val newestOutput = week.drop(1).take(5)
        val gap = newestOutput[1]
        val throughCap = week.take(6)
        val truncated = preview(week.reversed(), expectedReads = throughCap)
        assertTrue(truncated.isTruncated)
        assertEquals(newestOutput, truncated.days.map { it.date })
        assertEquals(throughCap, reads)
        assertEquals(newestOutput, offers)
        assertTrue(nativeCalls.isEmpty())

        val withGap = preview(week, missing = gap)
        assertFalse(withGap.isTruncated)
        assertEquals(week.drop(1) - gap, withGap.days.map { it.date })
        assertEquals(week, reads)
        assertEquals(week.drop(1) - gap, offers)
        assertTrue(nativeCalls.isEmpty())

        val refused = preview(week, reject = gap, failNative = gap, expectedReads = throughCap)
        assertFalse(refused.isTruncated)
        assertEquals(week.drop(1) - gap, refused.days.filter { it.hasOutput }.map { it.date })
        assertNotNull(refused.days.single { it.date == gap }.failureReason)
        assertEquals(newestOutput.take(2), offers)
        assertEquals(week, reads)
        assertEquals(week.drop(1), nativeCalls)

        val captureFailure = preview(week, failCapture = gap)
        assertNotNull(captureFailure.days.single { it.date == gap }.failureReason)
        assertEquals(week, reads)
        assertEquals(week.drop(1) - gap, nativeCalls)
        assertTrue(offers.isEmpty())

        val month = (0L..29L).map { dates.last().plusDays(it) }.reversed()
        // Use the six available days at the end of the long request, outside the native fetch cap.
        val capped = preview(month)
        assertTrue(capped.isTruncated)
        assertTrue(capped.days.isEmpty())
        assertEquals(month.take(14), reads)
        assertTrue(offers.isEmpty())
        assertTrue(nativeCalls.isEmpty())

        val longScan = month.drop(13)
        val sparse = preview(longScan, expectedReads = longScan.take(14))
        assertTrue(sparse.isTruncated)
        assertEquals(longScan.take(14), reads)
        assertEquals(newestOutput.take(3), sparse.days.map { it.date })
        assertEquals(newestOutput.take(3), offers)
        assertTrue(nativeCalls.isEmpty())
    }

    @Test
    fun folderPairSelectsBothDaysOrReplaysTheSameCaptureNatively() = runBlocking {
        assumeTrue("Requires pinned Node and native Rust", System.getenv("HEALTHMD_NODE_BINARY") != null &&
            System.getenv("HEALTHMD_HOST_CORE_LIBRARY") != null)
        val fixture = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
            .resolve("android-v6-wake-date-preview-mixed-rich-sleep-two-day-replay-v1.json").toFile().readBytes()
        assertEquals(660674, fixture.size)
        assertEquals("8343b37197f030c2455ae94d171639699e968dc5dac63e7eceeb1eb4223a0985", sha256Hex(fixture))
        val samples = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("cases").jsonArray
            .map { it.jsonObject }.associateBy { it.getValue("id").jsonPrimitive.content }
        val sample = samples.getValue("detailed-false")
        val rows = sample.getValue("days").jsonArray.map { it.jsonObject }
        val sources = rows.map { row ->
            val data = Json.decodeFromJsonElement<HealthData>(row.getValue("frozen_capture"))
            val facts = row.getValue("capture_facts").jsonObject
            fun duration(id: String) = facts.getValue("${id}_elapsed_nanoseconds").jsonPrimitive.long.nanoseconds
            // The snapshot serializer rounds elapsed durations. Replay their exact pinned values.
            data.copy(sleep = data.sleep.copy(totalDuration = duration("total_sleep"), deepSleep = duration("deep_sleep"),
                remSleep = duration("rem_sleep"), lightSleep = duration("light_sleep"), awakeTime = duration("awake"),
                inBedTime = duration("in_bed")))
        }.associateBy { it.date }
        val requested = sample.getValue("requested_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
        val days = requested.sortedDescending()
        val newest = rows.first()
        val formats = newest.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
        val saved = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(), includeMetadata = false,
            metricSelection = MetricSelectionState(enabledMetrics = newest.getValue("selected_metrics").jsonArray
                .map { it.jsonPrimitive.content }.toSet()))
        val clock = AndroidCaptureContext(ZoneId.of(newest.getValue("calendar_timezone").jsonPrimitive.content), SleepDayAttribution.MORNING_ENDS)
        val registry = TypeScriptDailyShadowProcessHost().use { host ->
            WakeDateV6PreviewRegistry.decode(host.registry("""{"profile_id":"android_sleep_v6","registry_version":2,"registry_sha256":"$HEALTHMD_SLEEP_REGISTRY_SHA256"}"""))
        }
        val aggregate = QualifiedWakeDateV6PreviewShadow.frozenAggregateCandidate(
            NativeTypeScriptV6PreviewPlanner { TypeScriptDailyShadowProcessHost() }) { registry }
        val sleepSummary = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(
            NativeTypeScriptV6PreviewPlanner { TypeScriptDailyShadowProcessHost() })
        val native = AndroidDailyAggregateExportPlanner(nativePlanner = { error("Expected the v6 Rust planner") })
        var reads = mutableListOf<LocalDate>()
        var nativeCalls = mutableListOf<LocalDate>()
        var candidateCalls = mutableListOf<LocalDate>()
        var progress = mutableListOf<String>()

        suspend fun preview(
            control: String, limit: Int = 2, detail: String? = null, metadata: Boolean = false, sleepOnly: Boolean = false,
        ): ExportPreview {
            reads = mutableListOf()
            nativeCalls = mutableListOf()
            candidateCalls = mutableListOf()
            progress = mutableListOf()
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } returns clock
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                val date = arg<List<LocalDate>>(0).single()
                reads += date
                assertEquals(clock.zoneId, arg<ZoneId>(3))
                if (date == days.last() && control == "missing-older") emptyList()
                else {
                    val data = sources.getValue(date)
                    val captureDetail = arg<ExportDetailSelection>(6)
                    // Health Connect keeps the session and elapsed durations for Sessions and omits stage rows.
                    listOf(if (!captureDetail.sleepStages && detail != null && control != "unexpected-stages")
                        data.copy(sleep = data.sleep.copy(stages = emptyList())) else data)
                }
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns null
            val files = mockk<FileExportManager>()
            val checked = DailyAggregateTypeScriptCandidatePlanner { request ->
                assertEquals(days, reads)
                assertTrue(nativeCalls.isEmpty())
                val date = request.data.date
                candidateCalls += date
                check(control != "failed-newer" || date != days.first())
                check(control != "failed-older" || date != days.last())
                if (date == days.last()) {
                    if (control == "candidate-cancelled-older") throw CancellationException("Candidate cancelled the pair")
                    if (control == "caller-cancelled-older") {
                        currentCoroutineContext().cancel()
                        currentCoroutineContext().ensureActive()
                    }
                }
                if (sleepOnly) sleepSummary.plan(request) else aggregate.plan(request)
            }
            val candidate = if (control == "native") null else FolderPreviewPlanCandidate(null,
                { DailyAggregateExportIds("pair-request-${candidateCalls.size}", "pair-session-${candidateCalls.size}") },
                wakeDateSummary = checked.takeIf { sleepOnly }, wakeDateAggregate = checked.takeUnless { sleepOnly })
            val repository = ExportRepositoryImpl(files, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = { data, settings ->
                    nativeCalls += data.date
                    native.plan(data, settings)
                }, folderPreviewPlanCandidate = candidate)
            val selection = if (sleepOnly) MetricSelectionState(
                enabledMetrics = saved.metricSelection.enabledMetrics.filter { it.startsWith("sleep_") }.toSet(),
            ) else saved.metricSelection
            val settings = if (detail == null) saved else saved.copy(includeMetadata = metadata, metricSelection = selection,
                formatCustomization = saved.formatCustomization.copy(includeAndroidNativeFields = !sleepOnly),
                detailOverrides = mapOf(ExportDetailGroup.SLEEP.wireId to detail))
            return ExportOrchestrator(health, repository).previewDates(requested, settings, limit) { current, total, date ->
                progress += "$current/$total/$date"
            }.also { verify { files wasNot Called } }
        }

        val expected = preview("native")
        assertEquals(days, nativeCalls)
        assertEquals(days, expected.days.map { it.date })
        assertEquals(8, expected.totalFileCount)
        assertFalse(expected.isTruncated)
        assertEquals(expected, preview("selected"))
        assertEquals(days, candidateCalls)
        assertTrue(nativeCalls.isEmpty())
        assertEquals(days, reads)
        assertEquals(listOf("1/2/${days.first()}", "2/2/${days.last()}"), progress)
        for ((control, attempted) in listOf("failed-newer" to days.take(1), "failed-older" to days,
            "candidate-cancelled-older" to days)) {
            assertEquals(expected, preview(control))
            assertEquals(attempted, candidateCalls)
            assertEquals(days, nativeCalls)
            assertEquals(days, reads)
        }
        assertEquals(expected.days.take(1), preview("missing-older").days)
        assertEquals(days, reads)
        assertEquals(days.take(1), nativeCalls)
        assertTrue(candidateCalls.isEmpty())
        assertTrue(preview("truncated", limit = 1).isTruncated)
        assertEquals(days.take(1), reads)
        assertEquals(days.take(1), nativeCalls)
        assertTrue(candidateCalls.isEmpty())
        assertEquals(8, preview("unexpected-stages", detail = "sessions").totalFileCount)
        assertEquals(days, nativeCalls)
        assertTrue(candidateCalls.isEmpty())
        for (metadata in listOf(false, true)) {
            val detailed = preview("native", detail = "detailed", metadata = metadata)
            assertEquals(days, nativeCalls)
            assertEquals(detailed, preview("selected", detail = "detailed", metadata = metadata))
            assertEquals(days, reads)
            assertEquals(days, candidateCalls)
            assertTrue(nativeCalls.isEmpty())
            val detailedRows = samples.getValue("detailed-$metadata").getValue("days").jsonArray.map { it.jsonObject }
            for ((row, day) in detailedRows.zip(detailed.days)) {
                assertEquals(row.getValue("owner_date").jsonPrimitive.content, day.date.toString())
                val public = row.getValue("public_plan_utf8").jsonPrimitive.content
                assertEquals(row.getValue("public_plan_sha256").jsonPrimitive.content, sha256Hex(public.encodeToByteArray()))
                val items = Json.parseToJsonElement(public).jsonObject.getValue("items").jsonArray.map { it.jsonObject }
                assertEquals(items.map { it.getValue("relative_path").jsonPrimitive.content }, day.files.map { it.relativePath })
                for ((item, file) in items.zip(day.files)) {
                    assertArrayEquals(java.util.Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content),
                        file.content.encodeToByteArray())
                }
            }
            assertEquals(detailed, preview("failed-older", detail = "detailed", metadata = metadata))
            assertEquals(days, candidateCalls)
            assertEquals(days, nativeCalls)
            assertEquals(days, reads)
        }
        // Pin the ordered paths, sizes and content digests from the native-only replay.
        val nativePins = mapOf(
            ("sessions" to false) to "0684fa1058481b31d747142c06e78505bf1efd74efaec33d17ad24703813d91b",
            ("summary" to true) to "90ac45d9dc1d241d11b80f43433df1254aff7ceb4ea80d4ce3d1934e8aa5d8f0",
            ("sessions" to true) to "4ab11e30cfea580906c54b72433e89d6ddf8ad1e744a071fc94b6761cde24418",
            ("detailed" to true) to "114e20f9d63dc454746db2c5dff86c7518a95e696475d26b6d9bf89def08d14a",
        )
        for ((mode, pin) in nativePins) {
            val (detail, sleepOnly) = mode
            val incumbent = preview("native", detail = detail, sleepOnly = sleepOnly)
            assertEquals(8, incumbent.totalFileCount)
            assertEquals(days, nativeCalls)
            val fileDigests = incumbent.days.flatMap { it.files }.joinToString("\n") { file ->
                "${file.relativePath}:${file.byteCount}:${sha256Hex(file.content.encodeToByteArray())}"
            }
            assertEquals(pin, sha256Hex(fileDigests.encodeToByteArray()))
            assertEquals(incumbent, preview("selected", detail = detail, sleepOnly = sleepOnly))
            assertEquals(days, reads)
            assertEquals(days, candidateCalls)
            assertTrue(nativeCalls.isEmpty())
            assertEquals(incumbent, preview("failed-older", detail = detail, sleepOnly = sleepOnly))
            assertEquals(days, reads)
            assertEquals(days, candidateCalls)
            assertEquals(days, nativeCalls)
        }
        val caller = async { preview("caller-cancelled-older") }
        val cancelled = runCatching { caller.await() }.exceptionOrNull()
        assertTrue(cancelled is CancellationException)
        assertTrue(caller.isCancelled)
        assertEquals(days, reads)
        assertEquals(days, candidateCalls)
        assertTrue(nativeCalls.isEmpty())
    }

    @Test
    fun mixedAggregateUsesVerifiedTypeScriptSemanticsToPrepareTheNativeRenderFrames() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val root = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        fun samples(name: String, sha: String) = root.resolve(name + ".json").toFile().readBytes().let { bytes ->
            assertEquals(sha, sha256Hex(bytes))
            Json.parseToJsonElement(bytes.decodeToString()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        }
        val captures = samples("android-v6-wake-date-preview-broad-aggregate-replay-v1",
            "8d98e3828c8ee5daed1c733f37f55a41e3c684c079106f23d531e25e805701a1")
        val semantics = samples("android-v6-wake-date-preview-semantic-replay-v1",
            "c459c5336dd7211447e88a4c9978ba161e5c32952ba801f104b40d5f36d31208")
        val profile = AndroidExportProfile.android_sleep_v6
        val registry = TypeScriptDailyShadowProcessHost().use { host ->
            val raw = host.registry("""{"profile_id":"android_sleep_v6","registry_version":2,"registry_sha256":"$HEALTHMD_SLEEP_REGISTRY_SHA256"}""")
            assertTrue(runCatching { WakeDateV6PreviewRegistry.decode(raw.replace("android_sleep_v6", "android_sleep_v7")) }.isFailure)
            WakeDateV6PreviewRegistry.decode(raw)
        }
        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            for (name in listOf("activity-only", "mixed-metadata-off")) {
                val row = captures.single { it.getValue("id").jsonPrimitive.content == name }
                fun text(key: String) = row.getValue(key).jsonPrimitive.content
                val wire = semantics.single { it.getValue("id").jsonPrimitive.content == "broad-aggregate/$name" }
                assertEquals(text("session_id"), wire.getValue("session_id").jsonPrimitive.content)
                val data = Json.decodeFromJsonElement<HealthData>(row.getValue("frozen_capture"))
                val clock = AndroidCaptureContext(ZoneId.of(text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
                val formats = row.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val defaults = ExportSettings()
                val settings = defaults.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = row.getValue("include_metadata").jsonPrimitive.boolean,
                    metricSelection = MetricSelectionState(enabledMetrics = row.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()),
                    formatCustomization = defaults.formatCustomization.copy(
                        includeAndroidNativeFields = row.getValue("include_android_native_fields").jsonPrimitive.boolean),
                    executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val request = FrozenDailyAggregateExportRequest.capture(data, settings, profile, ExportEngineMode.rust,
                    DailyAggregateExportIds(text("request_id"), text("session_id")))
                val semanticProfile = HealthMdSemanticInputAdapter.Profile.SLEEP_V6
                val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(request.ids.sessionId, semanticProfile,
                    request.metricSelection, registry, clock.zoneId.id, retainPlatformExtensions = false, captureContext = clock)
                val batch = HealthMdSemanticInputAdapter.boundedBatches(sessionId = request.ids.sessionId, profile = semanticProfile,
                    healthData = listOf(request.data), registry = registry, converter = request.customization.unitConverter,
                    calendarTimeZone = clock.zoneId.id, timeFormat = request.customization.timeFormat, includeLegacyAndroidAliases = false,
                    includeAndroidNativeFields = request.customization.includeAndroidNativeFields, captureContext = clock).single().bytes
                assertEquals(wire.getValue("semantic_configuration_utf8").jsonPrimitive.content, configuration.decodeToString())
                assertEquals(wire.getValue("semantic_batches_utf8").jsonArray.single().jsonPrimitive.content, batch.decodeToString())

                val planner = NativeTypeScriptV6PreviewPlanner { TypeScriptDailyShadowProcessHost() }
                var prepared = 0
                val plan = planner.planCapturedAggregate(request, CapturedSemanticInput(configuration, batch)) { semantic ->
                    prepared++
                    assertEquals(wire.getValue("semantic_result_utf8").jsonPrimitive.content, semantic.decodeToString())
                    val frames = HealthMdRenderInputAdapter.encode(semantic, registry, clock.zoneId.id,
                        HealthMdRenderInputAdapter.Options(requestId = request.ids.requestId, formats = request.formats.map(ExportFormat::renderWireValue),
                            includeMetadata = request.includeMetadata, composeSleepRecordsNatively = true, composeWorkoutRecordsNatively = true,
                            useEmoji = request.customization.markdownTemplate.useEmoji, includeSummary = request.customization.markdownTemplate.includeSummary,
                            baseDirectory = request.aggregateSubfolder.orEmpty(), filenameTemplate = request.baseName),
                        presentationByOwnerDate = mapOf(data.date.toString() to AndroidWakeDateSourceProjection.aggregate(request.data)),
                        presentationCustomization = request.customization, captureContext = clock)
                    assertEquals(text("render_configuration_utf8"), frames.configuration.decodeToString())
                    assertEquals(row.getValue("render_batches_utf8").jsonArray.single().jsonPrimitive.content, frames.batches.single().decodeToString())
                    frames
                }
                assertEquals(1, prepared)
                val native = Json.parseToJsonElement(text("rust_aggregate_plan_utf8")).jsonObject.getValue("items").jsonArray
                assertTrue(row.getValue("aggregate_equals_public_plan").jsonPrimitive.boolean)
                assertEquals(native.size, plan.items.size)
                native.zip(plan.items).forEach { (expected, item) ->
                    val reference = expected.jsonObject
                    assertEquals(reference.getValue("artifact_id").jsonPrimitive.content, item.artifactId)
                    assertArrayEquals(java.util.Base64.getDecoder().decode(reference.getValue("content_base64").jsonPrimitive.content), item.content)
                }

                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
                val saved = settings.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
                val settingsRepository = mockk<SettingsRepository>()
                coEvery { settingsRepository.getExportFolderUri() } returns null
                var nativePlans = 0
                val incumbent = LocalDailyAggregateExportPlanner { _, _ ->
                    nativePlans++
                    LocalDailyAggregatePlanningResult.Planned(ExportEngineMode.rust, plan, formats)
                }
                var registryReads = 0
                var registryAvailable = true
                val aggregate = QualifiedWakeDateV6PreviewShadow.frozenAggregateCandidate(planner) {
                    registryReads++
                    check(registryAvailable)
                    registry
                }
                val candidate = FolderPreviewPlanCandidate(null, { request.ids }, wakeDateAggregate = aggregate)
                val files = mockk<FileExportManager>()
                val repository = ExportRepositoryImpl(files, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settingsRepository,
                    dailyAggregatePlanner = incumbent, folderPreviewPlanCandidate = candidate)
                val orchestrator = ExportOrchestrator(health, repository)
                val actual = orchestrator.previewDates(listOf(data.date), saved)
                assertEquals(plan.items.associate { it.relativePath to it.content.decodeToString() },
                    actual.days.single().files.associate { it.relativePath to it.content })
                assertEquals(0, nativePlans)
                assertEquals(1, registryReads)
                registryAvailable = false
                assertEquals(actual, orchestrator.previewDates(listOf(data.date), saved))
                assertEquals(1, nativePlans)
                assertEquals(2, registryReads)
                assertEquals(actual.days.single(), repository.previewHealthData(data, settings))
                assertEquals(2, nativePlans)
                assertEquals(2, registryReads)
                verify { files wasNot Called }
                if (name == "activity-only") {
                    val corrupt = NativeTypeScriptV6PreviewPlanner {
                        val host = TypeScriptDailyShadowProcessHost()
                        object : TypeScriptDailyShadowHostClient by host {
                            override fun execute(controlJSON: String, chunkBase64: String): String {
                                val raw = host.execute(controlJSON, chunkBase64)
                                val op = Json.parseToJsonElement(controlJSON).jsonObject.getValue("op").jsonPrimitive.content
                                if (op != "readSemanticResult") return raw
                                val envelope = Json.parseToJsonElement(raw).jsonObject
                                val result = envelope.getValue("result").jsonObject
                                val bytes = java.util.Base64.getDecoder().decode(result.getValue("chunkBase64").jsonPrimitive.content)
                                bytes[0] = 0
                                return JsonObject(envelope + ("result" to JsonObject(result + ("chunkBase64" to
                                    JsonPrimitive(java.util.Base64.getEncoder().encodeToString(bytes)))))).toString()
                            }
                        }
                    }
                    val failure = runCatching {
                        corrupt.planCapturedAggregate(request, CapturedSemanticInput(configuration, batch)) {
                            throw AssertionError("Unverified semantic bytes reached the render adapter")
                        }
                    }.exceptionOrNull()
                    assertEquals(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE, (failure as? TypeScriptDailyShadowException)?.reason)
                }
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    @Test
    fun frozenExactSleepPreviewSelectsOnlyTheAdmittedSourceOwner() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixture = generateSequence(File(".").canonicalFile) { it.parentFile }
            .map { it.resolve("packages/healthmd-typescript/tests/fixtures/android-v6-wake-date-preview-rich-sleep-oracle-v1.json") }
            .first { it.isFile }.readBytes()
        assertEquals(297136, fixture.size)
        assertEquals("a28998f8a376e6eb37dbd7a507f3fa74496d0aa7ad998bdd6923b0dc2adf0d3d", sha256Hex(fixture))
        val samples = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(9, samples.size)
        val sourceSample = samples.single { it.getValue("id").jsonPrimitive.content == "detailed-zero-stage" }
        val sourceFile = sourceSample.getValue("preview_files").jsonArray.map { it.jsonObject }
            .single { it.getValue("relative_path").jsonPrimitive.content.endsWith(".json") }
        val source = Json.parseToJsonElement(sourceFile.getValue("content_utf8").jsonPrimitive.content).jsonObject.getValue("sleep").jsonObject
        val sourceSession = source.getValue("sleepSessions").jsonArray.single().jsonObject
        var opened = 0
        val renderer = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(
            NativeTypeScriptV6PreviewPlanner { opened++; TypeScriptDailyShadowProcessHost() },
        )
        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            for ((index, sample) in samples.withIndex()) {
                fun text(key: String) = sample.getValue(key).jsonPrimitive.content
                val clock = AndroidCaptureContext(ZoneId.of(text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
                val facts = sample.getValue("capture_facts").jsonObject
                fun duration(name: String) = facts.getValue("${name}_elapsed_nanoseconds").jsonPrimitive.long.nanoseconds
                fun exact(name: String): ExactSourceTimestamp {
                    val source = facts.getValue(name).jsonObject
                    return ExactSourceTimestamp(source.getValue("epoch_second").jsonPrimitive.long,
                        source.getValue("nano").jsonPrimitive.content.toInt(), source.getValue("offset").jsonPrimitive.content)
                }
                val start = LocalDateTime.parse(facts.getValue("bedtime_local").jsonPrimitive.content)
                val end = LocalDateTime.parse(facts.getValue("wake_local").jsonPrimitive.content)
                val session = SleepSessionEntry(start, end, sourceSession["title"]?.jsonPrimitive?.contentOrNull,
                    sourceSession["notes"]?.jsonPrimitive?.contentOrNull, sourceSession["source"]?.jsonPrimitive?.contentOrNull,
                    sourceSession.getValue("metadata").jsonObject.mapValues { it.value.jsonPrimitive.content },
                    exact("source_start"), exact("source_end"), Json.decodeFromJsonElement<ExactSourceIdentity>(sourceSession.getValue("identity")))
                val stages = source.getValue("sleepStages").jsonArray.take(facts.getValue("captured_stage_count").jsonPrimitive.content.toInt())
                    .map { record ->
                        val row = record.jsonObject
                        fun timestamp(key: String) = row.getValue(key).jsonObject.let { value ->
                            ExactSourceTimestamp(value.getValue("epochSecond").jsonPrimitive.long,
                                value.getValue("nano").jsonPrimitive.content.toInt(), value["offset"]?.jsonPrimitive?.contentOrNull)
                        }
                        val open = timestamp("exactStartTime")
                        val close = timestamp("exactEndTime")
                        SleepStageEntry(open.instant().atZone(clock.zoneId).toLocalDateTime(), close.instant().atZone(clock.zoneId).toLocalDateTime(),
                            row.getValue("stage").jsonPrimitive.content, open, close, Json.decodeFromJsonElement<ExactSourceIdentity>(row.getValue("identity")))
                    }
                val data = HealthData(LocalDate.parse(text("owner_date")), sleep = SleepData(
                    totalDuration = duration("total_sleep"), lightSleep = duration("light_sleep"), inBedTime = duration("in_bed"),
                    sessionStart = start, sessionEnd = end, sessions = listOf(session), stages = stages,
                ))
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val metrics = sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()
                val default = ExportSettings()
                val saved = default.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                    metricSelection = MetricSelectionState(enabledMetrics = metrics),
                    detailOverrides = mapOf(ExportDetailGroup.SLEEP.wireId to text("detail_mode")),
                    formatCustomization = default.formatCustomization.copy(timeFormat = TimeFormatPreference.valueOf(text("time_format"))))
                val ids = DailyAggregateExportIdSource { DailyAggregateExportIds(text("request_id"), text("session_id")) }
                var rendererFailure: Exception? = null
                val candidate = FolderPreviewPlanCandidate(renderer = null, ids = ids, wakeDateSummary = { request ->
                    try {
                        renderer.plan(request)
                    } catch (error: Exception) {
                        rendererFailure = error
                        throw error
                    }
                })
                suspend fun select(capture: HealthData = data, settings: ExportSettings = saved) =
                    settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true).let { frozen ->
                        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, frozen, capture, freshSingleton = true) {
                            candidate.select(capture, frozen)
                        }
                    }

                val openedBefore = opened
                val plan = select()?.plan ?: throw AssertionError("${text("id")} was not selected", rendererFailure)
                val expected = sample.getValue("preview_files").jsonArray.map { item ->
                    val file = item.jsonObject
                    file.getValue("relative_path").jsonPrimitive.content to file.getValue("content_utf8").jsonPrimitive.content
                }
                assertEquals(text("id"), expected, plan.items.map { it.relativePath to it.content.decodeToString() })
                assertEquals(openedBefore + 1, opened)
                if (index == 0) {
                    val parents = saved.copy(metricSelection = MetricSelectionState(enabledMetrics = metrics -
                        setOf("sleep_bedtime", "sleep_wake")))
                    val parentPlan = checkNotNull(select(settings = parents)).plan
                    assertEquals(expected, parentPlan.items.map { it.relativePath to it.content.decodeToString() })
                    assertEquals(openedBefore + 2, opened)
                }
                val openedAfter = opened
                assertNull(select(data.copy(date = data.date.plusDays(1))))
                assertNull(select(data.copy(sleep = data.sleep.copy(sessions = listOf(session.copy(exactEndTime = null))))))
                assertNull(select(settings = saved.copy(detailOverrides = saved.detailOverrides +
                    (ExportDetailGroup.ACTIVITY.wireId to "detailed"))))
                assertNull(select(settings = saved.copy(metricSelection = MetricSelectionState(enabledMetrics = metrics -
                    setOf("sleep_total", "sleep_in_bed")))))
                if (stages.isNotEmpty()) assertNull(select(data.copy(sleep = data.sleep.copy(stages = stages + stages.first()))))
                assertEquals(openedAfter, opened)
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    @Test
    fun freshScalarFolderPreviewCanSelectTypeScriptWithoutPlanningRust() = runBlocking {
        val hostLibrary = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Requires pinned native library and Node",
            hostLibrary != null && File(hostLibrary).isFile && System.getenv("HEALTHMD_NODE_BINARY") != null)
        verifyScalarPreview(requireNotNull(hostLibrary), compareNative = true)
    }

    @Test
    fun freshScalarFolderPreviewWorksWithoutLoadingRust() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val root = Files.createTempDirectory("healthmd-preview-no-jni")
        try {
            verifyScalarPreview(root.resolve("missing-core-library").toString(), compareNative = false)
        } finally {
            Files.delete(root)
        }
    }

    private suspend fun verifyScalarPreview(hostLibrary: String, compareNative: Boolean) {
        val libraryProperty = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previousLibrary = System.getProperty(libraryProperty)
        val previousLocale = Locale.getDefault()
        System.setProperty(libraryProperty, hostLibrary)
        Locale.setDefault(Locale.US)
        try {
            val date = LocalDate.of(2026, 11, 1)
            var clock = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"), SleepDayAttribution.MORNING_ENDS)
            var data = HealthData(date, sleep = SleepData(totalDuration = 29_700.seconds, lightSleep = 15_300.seconds),
                activity = ActivityData(steps = 1234))
            val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
                includeMetadata = false, metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")))
            val settingsRepository = mockk<SettingsRepository>()
            coEvery { settingsRepository.getExportFolderUri() } returns null
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } answers { clock }
            every { health.isBeforeFirstUnlock() } returns false
            var captures = 0
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                captures++
                listOf(data.copy(date = firstArg<List<LocalDate>>().single()))
            }
            val ids = DailyAggregateExportIdSource { DailyAggregateExportIds("successor-owner-preview", "successor-owner-session") }
            val markdown = MarkdownExporter()
            val json = JsonExporter()
            val csv = CsvExporter()
            val bases = ObsidianBasesExporter()
            val incumbent = AndroidDailyAggregateExportPlanner(
                ProductionDailyAggregateNativePlanBuilder(markdown, json, csv, bases), idSource = ids,
            )
            var nativePlans = 0
            val counted = LocalDailyAggregateExportPlanner { facts, captured ->
                nativePlans++
                check(compareNative) { "Preview unexpectedly requested native planning" }
                incumbent.plan(facts, captured)
            }
            val manager = mockk<FileExportManager>()
            var offers = 0
            var hosts = 0
            var unavailable = false
            val portable = QualifiedWakeDateV6PreviewShadow.frozenSummaryCandidate(
                NativeTypeScriptV6PreviewPlanner { hosts++; TypeScriptDailyShadowProcessHost() },
            )
            val candidate = FolderPreviewPlanCandidate(renderer = null, ids = ids, wakeDateSummary = { request ->
                offers++
                assertEquals(AndroidExportProfile.android_sleep_v6, request.profile)
                assertNull(request.suppliedPin)
                if (unavailable) error("synthetic host unavailable")
                portable.plan(request)
            })
            fun repository(selection: FolderPreviewPlanCandidate?) = ExportRepositoryImpl(
                manager, markdown, json, csv, bases, settingsRepository,
                dailyAggregatePlanner = counted, folderPreviewPlanCandidate = selection,
            )
            suspend fun preview(repository: ExportRepositoryImpl, requested: ExportSettings = settings) =
                ExportOrchestrator(health, repository).previewDates(listOf(date), requested)

            val injected = repository(candidate)
            val selected = preview(injected)
            val expected = selected.days.single().files.single()
            assertEquals("health/2026-11-01.json", expected.relativePath)
            val bytes = expected.content.encodeToByteArray()
            assertEquals(791, bytes.size)
            assertEquals("4b70f25b2eac20885c94f555c69509c40bae107d8a8a7a3570364676c85c53c5", sha256Hex(bytes))
            assertEquals(0, nativePlans)
            assertEquals(1, offers)
            assertEquals(1, hosts)
            verify { manager wasNot Called }
            if (compareNative) {
                val baseline = preview(repository(null))
                assertEquals(baseline, selected)
                assertEquals(1, nativePlans)
                unavailable = true
                assertEquals(baseline, preview(injected))
                assertEquals(2, nativePlans)
                assertEquals(2, offers)
                assertEquals(1, hosts)

                unavailable = false
                val pair = ExportOrchestrator(health, injected).previewDates(listOf(date.minusDays(2), date), settings)
                assertEquals(2, pair.previewedDateCount)
                assertEquals(4, nativePlans)
                assertEquals(2, offers)
                assertEquals(5, captures)
                assertFalse(injected.exportHealthData(data, settings))
                assertEquals(2, offers)
                assertEquals(1, hosts)
            }

            // Frozen `rename-disable-header-false` native preview from the v6 frontmatter corpus.
            clock = AndroidCaptureContext(ZoneId.of("America/New_York"), SleepDayAttribution.MORNING_ENDS)
            data = HealthData(date, sleep = SleepData(totalDuration = 29_757.seconds, deepSleep = 59.seconds,
                remSleep = 3_721.seconds, lightSleep = 17_399.seconds, awakeTime = 3_661.seconds, inBedTime = 32_359.seconds),
                activity = ActivityData(steps = 456))
            val frontmatter = FrontmatterConfiguration(
                fields = listOf(CustomFrontmatterField("sleep_total_hours", "rest_total", true),
                    CustomFrontmatterField("sleep_light_hours", "sleep_light_hours", false)),
                customDateKey = "journal_date", customTypeKey = "journal_type", customTypeValue = "sleep-log",
            )
            val configuredSettings = settings.copy(exportFormat = ExportFormat.MARKDOWN,
                exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV),
                metricSelection = MetricSelectionState(enabledMetrics = settings.metricSelection.enabledMetrics +
                    setOf("sleep_awake", "sleep_deep", "sleep_in_bed", "sleep_rem")),
                formatCustomization = settings.formatCustomization.copy(frontmatterConfig = frontmatter))
            val nativeBefore = nativePlans
            val offeredBefore = offers
            val configured = preview(injected, configuredSettings)
            assertEquals(mapOf(
                "health/2026-11-01.md" to (741 to "4db241cb4c6c8123fa114e056d51e7e2ef8123aeece051b723a53b15d9189398"),
                "health/2026-11-01-bases.md" to (516 to "3a36d76c8cb3ad44679ef45dab3cd67f47e72aa65ecbd681718efc62d8c86e05"),
                "health/2026-11-01.json" to (1204 to "ed6e1e311872682bdbdcc54713f8771468367f7ca4203002e267d61081c350e3"),
                "health/2026-11-01.csv" to (929 to "1a1ba89d7ebe41fc7f546e1a6bb0325ab9c1ba62b5b0500af4718151d348262e"),
            ), configured.days.single().files.associate { file ->
                file.relativePath to (file.byteCount to sha256Hex(file.content.encodeToByteArray()))
            })
            assertEquals(nativeBefore, nativePlans)
            assertEquals(offeredBefore + 1, offers)
            assertEquals(2, hosts)
            if (compareNative) {
                val profile = AndroidExportProfile.android_sleep_v6
                val registry = HealthMdCoreService().getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                assertEquals(registry.outputs.map { it.key }.toSet(), WakeDateSummaryUnits.byOutputKey.keys)
                assertEquals(configured, preview(repository(null), configuredSettings))
                for (alias in listOf("height_m", "custom_sleep_total")) {
                    val config = frontmatter.copy(fields = listOf(CustomFrontmatterField("sleep_total_hours", alias, true),
                        CustomFrontmatterField(alias, alias, false)))
                    val request = configuredSettings.copy(formatCustomization = configuredSettings.formatCustomization.copy(frontmatterConfig = config))
                    val nativeBeforeAlias = nativePlans
                    val hostsBeforeAlias = hosts
                    val candidatePreview = preview(injected, request)
                    assertEquals(nativeBeforeAlias, nativePlans)
                    assertEquals(hostsBeforeAlias + 1, hosts)
                    assertEquals(preview(repository(null), request), candidatePreview)
                    val basesFile = candidatePreview.days.single().files.single { it.format == ExportFormat.OBSIDIAN_BASES }
                    assertEquals(alias != "height_m", basesFile.content.lineSequence().any { it.startsWith("$alias:") })
                }
            }
            verify { manager wasNot Called }
        } finally {
            Locale.setDefault(previousLocale)
            if (previousLibrary == null) System.clearProperty(libraryProperty)
            else System.setProperty(libraryProperty, previousLibrary)
        }
    }

    @Test
    fun pairedPreviewStopsAfterCancellationAndCannotDispatchAgain() = runTest {
        val newest = LocalDate.of(2026, 11, 1)
        val dates = listOf(newest, newest.minusDays(1))
        val pair = QualifiedWakeDateV6PreviewShadow.PreviewRange(dates, listOf(ExportFormat.JSON))
        val compared = mutableListOf<LocalDate>()
        pair.hold(dates[0]) {
            compared.add(dates[0])
            currentCoroutineContext().cancel()
        }
        pair.hold(dates[1]) { compared.add(dates[1]) }
        assertTrue(compared.isEmpty())

        val days = dates.map { date ->
            ExportPreviewDay(date, files = listOf(ExportPreviewFile(ExportFormat.JSON, "$date.json", 2, "{}")))
        }
        val completed = ExportPreview(2, 2, isTruncated = false, days = days)
        val attempt = async { pair.compareCompleted(completed) }
        assertTrue(runCatching { attempt.await() }.exceptionOrNull() is CancellationException)
        pair.compareCompleted(completed)
        assertEquals(listOf(newest), compared)
    }

    @Test
    fun freshSparsePreviewsCompareOnlyCompleteNativeOwnersAndReturnNativeBytes() = runTest {
        val date = LocalDate.of(2026, 11, 1)
        val profile = AndroidExportProfile.android_sleep_v6
        val clock = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"), SleepDayAttribution.MORNING_ENDS)
        var activeClock = clock
        val saved = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeMetadata = false, metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")))
        val captured = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        fun pinFor(context: AndroidCaptureContext) = ExportEnginePin.create(
            ExportEngineMode.rust, profile, context.zoneId.id, testReadiness(),
            testRegistry(profile, HEALTHMD_SLEEP_REGISTRY_SHA256).copy(registryVersion = profile.contractVersions.registry))
        val pin = pinFor(clock)
        val source = HealthData(date, sleep = SleepData(totalDuration = 7.hours, lightSleep = 2.hours),
            activity = ActivityData(steps = 345))
        var fetch: (LocalDate) -> List<HealthData> = { listOf(source.copy(date = it)) }
        val effects = mutableListOf<String>()
        val health = mockk<HealthRepository>()
        coEvery { health.resolveCaptureContext(any(), any()) } answers { activeClock }
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            val day = firstArg<List<LocalDate>>().single()
            effects += "fetch:$day"
            fetch(day)
        }
        every { health.isBeforeFirstUnlock() } returns false
        val settingsRepository = mockk<SettingsRepository>()
        coEvery { settingsRepository.getExportFolderUri() } returns null
        val manager = mockk<FileExportManager>()
        val rustRequests = mutableMapOf<LocalDate, FrozenDailyAggregateExportRequest>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
            assertSame(rustRequests[request.data.date], request)
            assertNull(request.suppliedPin)
            assertEquals(activeClock, request.captureContext)
            effects += "compare:${request.data.date}"
            plan(request, "candidate bytes")
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { error("Unexpected historical Kotlin planner") },
            policyResolver = LocalExportEnginePolicyResolver {
                ResolvedExportEnginePolicy(ExportEngineMode.rust, profile, ExportEnginePolicyTarget.ANDROID_SLEEP_V6)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rustRequests[request.data.date] = request
                effects += "rust:${request.data.date}"
                DailyAggregateRustPlan(pinFor(checkNotNull(request.captureContext)), plan(request, "native preview"),
                    v6BoundSemanticResult = if (QualifiedWakeDateV6PreviewShadow.ownsExactFacts(request)) byteArrayOf() else null)
            },
            idSource = DailyAggregateExportIdSource { DailyAggregateExportIds(TEST_REQUEST_ID, TEST_SESSION_ID) },
            wakeDateV6PreviewShadowObserver = observer,
        )
        val repository = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), settingsRepository, dailyAggregatePlanner = planner)
        val orchestrator = ExportOrchestrator(health, repository)

        val preview = orchestrator.previewDates(listOf(date), saved)
        assertEquals("native preview", preview.days.single().files.single().content)
        assertFalse((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        evidence.clear()

        assertEquals("native preview", repository.previewHealthData(source, captured).files.single().content)
        val restored = captured.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
        assertEquals("native preview", orchestrator.previewDates(listOf(date), restored).days.single().files.single().content)
        val older = date.minusDays(1)
        effects.clear()
        fetch = { listOf(source.copy(date = it, activity = ActivityData(steps = if (it == date) 345 else 678))) }
        val pair = orchestrator.previewDates(listOf(older, date), saved)
        assertEquals(listOf(date, older), pair.days.map { it.date })
        assertEquals(listOf("native preview", "native preview"), pair.days.map { it.files.single().content })
        assertEquals(listOf("fetch:$date", "rust:$date", "fetch:$older", "rust:$older",
            "compare:$date", "compare:$older"), effects)
        assertEquals(2, evidence.size)
        evidence.forEach { assertFalse((it as TypeScriptDailyShadowEvidence.Compared).comparison.matches) }
        evidence.clear()

        effects.clear()
        val clipped = orchestrator.previewDates(listOf(date, older), saved, maxPreviewDays = 1)
        assertTrue(clipped.isTruncated)
        assertEquals(listOf("fetch:$date", "rust:$date"), effects)
        assertEquals(2, orchestrator.previewDates(listOf(date, older, older), saved).previewedDateCount)
        assertEquals(2, orchestrator.previewDates(listOf(date, date.minusDays(2)), saved).previewedDateCount)
        assertEquals(2, orchestrator.previewDates(listOf(date, older), restored).previewedDateCount)
        assertEquals(0, evidence.size)

        fetch = { day -> if (day == older) emptyList() else listOf(source.copy(date = day)) }
        assertEquals(1, orchestrator.previewDates(listOf(date, older), saved).previewedDateCount)
        fetch = { day -> listOf(source.copy(date = if (day == older) day.minusDays(1) else day)) }
        assertEquals(2, orchestrator.previewDates(listOf(date, older), saved).previewedDateCount)

        // Extra facts retained by the selected metrics, such as session bounds, fall outside the framed ABI.
        fetch = { day ->
            val sleep = if (day == date) source.sleep else source.sleep.copy(sessionStart = day.atStartOfDay())
            listOf(source.copy(date = day, sleep = sleep))
        }
        assertEquals(2, orchestrator.previewDates(listOf(date, older), saved).previewedDateCount)
        fetch = { day -> listOf(source.copy(date = day, sleep = source.sleep.copy(sessionStart = day.atStartOfDay()))) }
        assertEquals("native preview", orchestrator.previewDates(listOf(date), saved).days.single().files.single().content)
        assertEquals(0, evidence.size)

        val summary = saved.copy(metricSelection = MetricSelectionState(enabledMetrics =
            setOf("sleep_total", "sleep_deep", "sleep_rem", "sleep_light", "sleep_awake", "sleep_in_bed")))
        val summaryData = HealthData(date, sleep = SleepData(
            totalDuration = 7.hours, deepSleep = 1.hours, remSleep = 2.hours, lightSleep = 4.hours,
            awakeTime = 1.hours, inBedTime = 8.hours,
        ))
        fetch = { listOf(summaryData.copy(date = it)) }
        assertEquals("native preview", orchestrator.previewDates(listOf(date), summary).days.single().files.single().content)
        assertEquals(summaryData, rustRequests.getValue(date).data)
        assertEquals(summary.metricSelection, rustRequests.getValue(date).metricSelection)
        assertFalse((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        evidence.clear()

        val withDetail = summary.copy(metricSelection = summary.metricSelection.withNativeDetail("sleep_total", true))
        assertEquals("native preview", orchestrator.previewDates(listOf(date), withDetail).days.single().files.single().content)
        val crossed = captured.copy(metricSelection = summary.metricSelection)
        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, saved, crossed, summaryData) {
            assertEquals("native preview", repository.previewHealthData(summaryData, crossed).files.single().content)
        }
        assertEquals(0, evidence.size)

        val formats = ExportFormat.entries.toList()
        val allFormats = summary.copy(exportFormat = ExportFormat.MARKDOWN, exportFormats = formats.toSet())
        effects.clear()
        val formattedPair = orchestrator.previewDates(listOf(older, date), allFormats)
        assertEquals(listOf(date, older), formattedPair.days.map { it.date })
        for (day in formattedPair.days) {
            assertEquals(formats, day.files.map { it.format })
            assertEquals("health/${day.date}-bases.md", day.files[1].relativePath)
        }
        assertEquals(listOf("fetch:$date", "rust:$date", "fetch:$older", "rust:$older",
            "compare:$date", "compare:$older"), effects)
        assertEquals(2, evidence.size)
        evidence.clear()
        val bases = allFormats.copy(exportFormat = ExportFormat.OBSIDIAN_BASES,
            exportFormats = setOf(ExportFormat.OBSIDIAN_BASES))
        assertEquals("health/$date.md", orchestrator.previewDates(listOf(date), bases).days.single().files.single().relativePath)
        assertEquals(1, evidence.size)
        evidence.clear()
        val withMetadata = allFormats.copy(includeMetadata = true)
        val metadataPair = orchestrator.previewDates(listOf(date, older), withMetadata)
        assertEquals(2, metadataPair.previewedDateCount)
        assertEquals(formats, metadataPair.days.first().files.map { it.format })
        assertTrue(rustRequests.getValue(date).includeMetadata)
        assertTrue(rustRequests.getValue(older).includeMetadata)
        assertEquals(2, evidence.size)
        evidence.clear()
        val metadataCapture = withMetadata.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, withMetadata, metadataCapture, summaryData) {
            repository.previewHealthData(summaryData, metadataCapture.copy(includeMetadata = false))
        }
        assertTrue(evidence.isEmpty())
        activeClock = clock.copy(zoneId = ZoneId.of("Asia/Kathmandu"))
        val otherZone = orchestrator.previewDates(listOf(date, older), withMetadata)
        assertEquals(listOf(date, older), otherZone.days.map { it.date })
        assertEquals(activeClock, rustRequests.getValue(date).captureContext)
        assertEquals(activeClock, rustRequests.getValue(older).captureContext)
        assertEquals(2, evidence.size)
        evidence.clear()
        val otherZoneCapture = metadataCapture.copy(executionSleepCaptureContext = activeClock)
        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, withMetadata, otherZoneCapture, summaryData) {
            repository.previewHealthData(summaryData, metadataCapture)
        }
        assertTrue(evidence.isEmpty())
        for (offset in listOf("Z", "+05:45", "UTC+05:45")) {
            assertFalse(isRegisteredWakeDateZone(ZoneId.of(offset)))
        }
        fetch = { day -> listOf(summaryData.copy(date = day, sleep = summaryData.sleep.copy(
            totalDuration = summaryData.sleep.totalDuration + 1.nanoseconds))) }
        val configured = withMetadata.copy(groupByCategory = false, folderOrganization = FolderOrganization.BY_YEAR_MONTH,
            filenameFormat = "Night {date}", formatCustomization = withMetadata.formatCustomization.copy(
                frontmatterConfig = withMetadata.formatCustomization.frontmatterConfig.copy(includeType = false),
                markdownTemplate = withMetadata.formatCustomization.markdownTemplate.copy(
                    style = MarkdownTemplateStyle.CUSTOM, customTemplate = "Night {{date}}\r\n{{sleep_metrics}}")))
        effects.clear()
        val exactPair = orchestrator.previewDates(listOf(older, date), configured)
        assertEquals(2, exactPair.previewedDateCount)
        assertEquals("health/2026/11/Night ${date}-bases.md", exactPair.days.first().files[1].relativePath)
        assertFalse(rustRequests.getValue(date).groupByCategory)
        assertFalse(rustRequests.getValue(date).customization.frontmatterConfig.includeType)
        assertEquals("Night {{date}}\r\n{{sleep_metrics}}", rustRequests.getValue(date).customization.markdownTemplate.customTemplate)
        assertEquals(listOf("fetch:$date", "rust:$date", "fetch:$older", "rust:$older",
            "compare:$date", "compare:$older"), effects)
        assertEquals(2, evidence.size)
        evidence.clear()
        val configuredCapture = configured.copy(executionSleepCaptureContext = activeClock, executionSleepCaptureAuthorityIsFrozen = true)
        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, configured, configuredCapture, summaryData) {
            repository.previewHealthData(summaryData, configuredCapture.copy(filenameFormat = "Crossed {date}"))
        }
        QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, configured, configuredCapture, summaryData) {
            repository.previewHealthData(summaryData, configuredCapture.copy(formatCustomization = withMetadata.formatCustomization))
        }
        assertTrue(evidence.isEmpty())
        verify(exactly = 0) { manager.writeFileAtRelativePath(any(), any(), any(), any()) }
        verify(exactly = 0) { manager.writeFile(any(), any(), any(), any(), any(), any()) }
    }

    private fun plan(request: FrozenDailyAggregateExportRequest, content: String) =
        ExportArtifactPlan(ExportArtifactPlan.SCHEMA, request.profile.contractVersions.artifactPlan,
            request.ids.requestId, request.ids.sessionId, request.profile,
            request.formats.map { format -> testArtifact(path = request.relativePath(format), mediaType = format.artifactMediaType(),
                requestId = request.ids.requestId, sessionId = request.ids.sessionId, profile = request.profile,
                content = content.encodeToByteArray()) })
}
