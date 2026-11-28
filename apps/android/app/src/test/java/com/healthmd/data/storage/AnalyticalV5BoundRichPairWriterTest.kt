package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.AnalyticalV5PreviewRegistry
import com.healthmd.domain.exportengine.CapturedV5PreviewCandidate
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportArtifactMismatchDimension
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptV5BoundPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundSparseV5Shadow
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.RustExportEngine
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.V5BoundComparison
import com.healthmd.domain.exportengine.V5CapturedSemanticInput
import com.healthmd.domain.exportengine.readV5PreviewSemantics
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.BulletStyle
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.MindfulnessData
import com.healthmd.domain.model.MedicalResourcesData
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.MobilityData
import com.healthmd.domain.model.NutritionData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.ExportSignatureFixtures
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.Called
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import io.mockk.verify
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
class AnalyticalV5BoundRichPairWriterTest {
    @Test fun selectsRichFolderPreviewFromCapturedTypeScriptSemantics() = runBlocking {
        assumeTrue("Requires pinned Node and the explicit v5 shadow build",
            NativeTypeScriptSparseV5FramedPlanner.isEnabled() && System.getenv("HEALTHMD_NODE_BINARY") != null)
        val registryResponse = TypeScriptDailyShadowProcessHost().use { it.registry(AnalyticalV5PreviewRegistry.REQUEST) }
        val registry = AnalyticalV5PreviewRegistry.decode(registryResponse)
        val fixtures = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        val formats = listOf(ExportFormat.JSON, ExportFormat.CSV)
        val settings = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(),
            formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val exhibits = listOf(
            Triple(ExportSignatureFixtures.syntheticDay, "android-v5-bound-rich-json-csv-native-v1.json",
                "dd438eaed3d5ef5d25cd5ef7481b0903e9c5e60174253642f840eb9aeb56a395"),
            Triple(readFollowingCapture(), "android-v5-native-sized-rich-json-csv-v1.json",
                "a2a8d641d66737e47982b6b400a0e4d29b94421417f09d15a7c6bf3966b2ed08"),
        )
        for ((data, name, pin) in exhibits) {
            val raw = Files.readAllBytes(fixtures.resolve(name))
            assertEquals(pin, sha256Hex(raw))
            val snapshot = Json.parseToJsonElement(raw.decodeToString()).jsonObject.getValue("cases").jsonObject
                .getValue("first").jsonObject
            val plan = Json.parseToJsonElement(snapshot.getValue("standalone_plan_utf8").jsonPrimitive.content).jsonObject
            val files = plan.getValue("items").jsonArray.map { it.jsonObject }
            for (control in listOf("native", "selected", "bad-registry", "bad-result", "frozen")) {
                var reads = 0
                var native = 0
                var registryReads = 0
                val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    reads++
                    listOf(data)
                }
                every { health.isBeforeFirstUnlock() } returns false
                val manager = mockk<FileExportManager>()
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns null
                val captured = CapturedV5PreviewCandidate(registryProvider = {
                    registryReads++
                    if (control == "bad-registry") AnalyticalV5PreviewRegistry.decode(registryResponse + " ") else registry
                }, hosts = { scope ->
                    assertEquals(V5BoundComparison.RICH_PAIR, scope)
                    TypeScriptDailyShadowHostFactory {
                        assertEquals(0, native)
                        val host = TypeScriptDailyShadowProcessHost(captured = true).also(hosts::add)
                        object : TypeScriptDailyShadowHostClient by host {
                            override fun execute(controlJSON: String, chunkBase64: String): String =
                                if (control == "bad-result" && controlJSON.contains("produceV5PreviewSemantic"))
                                    """{"ok":true,"result":{}}""" else host.execute(controlJSON, chunkBase64)
                        }
                    }
                })
                val candidate = FolderPreviewPlanCandidate(null, {
                    DailyAggregateExportIds(plan.getValue("request_id").jsonPrimitive.content,
                        plan.getValue("session_id").jsonPrimitive.content)
                }, capturedV5 = captured)
                val repo = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), preferences, folderPreviewPlanCandidate = candidate.takeUnless { control == "native" },
                    dailyAggregatePlanner = { _, _ ->
                        native++
                        LocalDailyAggregatePlanningResult.Legacy
                    })
                val saved = if (control == "frozen") settings.copy(executionSleepCaptureContext = clock,
                    executionSleepCaptureAuthorityIsFrozen = true) else settings
                val day = ExportOrchestrator(health, repo).previewDates(listOf(data.date), saved).days.single()
                assertEquals(formats, day.files.map { it.format })
                assertEquals(files.map { it.getValue("relative_path").jsonPrimitive.content }, day.files.map { it.relativePath })
                for ((file, expected) in day.files.zip(files)) {
                    assertArrayEquals(Base64.getDecoder().decode(expected.getValue("content_base64").jsonPrimitive.content),
                        file.content.encodeToByteArray())
                }
                assertEquals(1, reads)
                assertEquals(if (control == "selected") 0 else 1, native)
                assertEquals(if (control in listOf("native", "frozen")) 0 else 1, registryReads)
                assertEquals(when (control) { "selected" -> 2; "bad-result" -> 1; else -> 0 }, hosts.size)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                assertTrue(day.sideEffects.isEmpty())
                verify { manager wasNot Called }
            }
        }
    }

    @Test fun selectsTheWholeCapturedV5RangeBeforeReadingAnyDestination() = runBlocking {
        assumeTrue(NativeTypeScriptSparseV5FramedPlanner.isEnabled() && System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixtures = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        val first = ExportSignatureFixtures.syntheticDay
        val latest = readFollowingCapture()
        val exhibits = listOf(
            Triple(latest, "android-v5-native-sized-rich-json-csv-v1.json",
                "a2a8d641d66737e47982b6b400a0e4d29b94421417f09d15a7c6bf3966b2ed08"),
            Triple(first, "android-v5-bound-rich-json-csv-native-v1.json",
                "dd438eaed3d5ef5d25cd5ef7481b0903e9c5e60174253642f840eb9aeb56a395"),
        )
        val filesByDate = exhibits.associate { (data, name, pin) ->
            val bytes = Files.readAllBytes(fixtures.resolve(name))
            assertEquals(pin, sha256Hex(bytes))
            val row = Json.parseToJsonElement(bytes.decodeToString()).jsonObject.getValue("cases").jsonObject
                .getValue("first").jsonObject
            val plan = Json.parseToJsonElement(row.getValue("standalone_plan_utf8").jsonPrimitive.content).jsonObject
            data.date to plan.getValue("items").jsonArray.map { it.jsonObject }
        }
        val dates = exhibits.map { it.first.date }
        val registry = TypeScriptDailyShadowProcessHost().use {
            AnalyticalV5PreviewRegistry.decode(it.registry(AnalyticalV5PreviewRegistry.REQUEST))
        }
        val formats = V5BoundComparison.RICH_PAIR.formats
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        for (mode in WriteMode.entries) {
            val saved = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(), writeMode = mode,
                formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
            val controls = listOf("selected", "malformed") + when (mode) {
                WriteMode.OVERWRITE -> listOf("cancelled", "repeated", "pinned")
                WriteMode.APPEND -> listOf("scan-exhausted", "scan-limit", "scan-refused", "scan-failed-capture")
                WriteMode.UPDATE -> emptyList()
            }
            for (control in controls) {
                val scan = control.startsWith("scan-")
                val maxPreviewDays = if (control == "scan-limit" || control == "scan-refused") 2
                    else ExportOrchestrator.MAX_PREVIEW_DAYS
                val newest = latest.date.plusDays(if (maxPreviewDays == 2) 10 else 12)
                val scanDates = (0L..15L).map(newest::minusDays)
                val expectedCaptures = when {
                    !scan -> dates
                    maxPreviewDays == 2 -> scanDates.takeWhile { it >= first.date }
                    else -> scanDates.take(ExportOrchestrator.MAX_PREVIEW_FETCH_ATTEMPTS)
                }
                val failedDate = scanDates[2].takeIf { control == "scan-failed-capture" }
                val calls = mutableListOf<LocalDate>()
                val nativeCalls = mutableListOf<LocalDate>()
                val folderReads = mutableListOf<String>()
                val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    val date = firstArg<List<LocalDate>>().single()
                    calls += date
                    if (date == failedDate) error("synthetic capture failure")
                    when (date) {
                        latest.date -> listOf(latest)
                        first.date -> listOf(first)
                        else -> emptyList()
                    }
                }
                every { health.isBeforeFirstUnlock() } returns false
                val folder = "content://synthetic.folder/tree/root"
                val baseline = "synthetic earlier export"
                val manager = mockk<FileExportManager>()
                every { manager.readFileAtRelativePath(folder, any()) } answers {
                    folderReads += secondArg<String>()
                    baseline
                }
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns folder
                val candidate = FolderPreviewPlanCandidate(null, {
                    DailyAggregateExportIds("11111111-1111-4111-8111-111111111111",
                        "22222222-2222-4222-8222-222222222222")
                }, capturedV5 = CapturedV5PreviewCandidate(registryProvider = { registry }, hosts = { scope ->
                    assertEquals(V5BoundComparison.RICH_PAIR, scope)
                    TypeScriptDailyShadowHostFactory {
                        assertEquals(expectedCaptures, calls)
                        assertTrue(nativeCalls.isEmpty() && folderReads.isEmpty())
                        val host = TypeScriptDailyShadowProcessHost(captured = true).also(hosts::add)
                        object : TypeScriptDailyShadowHostClient by host {
                            override fun execute(controlJSON: String, chunkBase64: String): String {
                                if (hosts.size == 3 && controlJSON.contains("produceV5PreviewSemantic")) {
                                    if (control == "cancelled") throw CancellationException("synthetic cancellation")
                                    if (control == "malformed" || control == "scan-refused") return """{"ok":true,"result":{}}"""
                                }
                                return host.execute(controlJSON, chunkBase64)
                            }
                        }
                    }
                }))
                val repo = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), preferences, folderPreviewPlanCandidate = candidate,
                    dailyAggregatePlanner = { data, _ ->
                        nativeCalls += data.date
                        LocalDailyAggregatePlanningResult.Legacy
                    })
                val operationSettings = if (control == "pinned") saved.copy(executionSleepCaptureContext = clock,
                    executionSleepCaptureAuthorityIsFrozen = true) else saved
                val request = when {
                    scan -> scanDates.reversed()
                    control == "repeated" -> dates + latest.date
                    else -> dates.reversed()
                }
                val outcome = runCatching { ExportOrchestrator(health, repo).previewDates(request, operationSettings, maxPreviewDays) }
                assertEquals(expectedCaptures, calls)
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                val selected = control in setOf("selected", "scan-exhausted", "scan-limit")
                when (control) {
                    "selected", "scan-exhausted", "scan-limit" -> assertEquals(4, hosts.size)
                    "malformed", "cancelled", "scan-refused" -> assertEquals(3, hosts.size)
                    else -> assertTrue(hosts.isEmpty())
                }
                assertEquals(if (selected || control == "cancelled") emptyList() else dates, nativeCalls)
                if (control == "cancelled") {
                    assertTrue(outcome.exceptionOrNull() is CancellationException)
                    assertTrue(folderReads.isEmpty())
                    continue
                }
                val preview = outcome.getOrThrow()
                assertEquals(listOfNotNull(failedDate) + dates, preview.days.map { it.date })
                assertEquals(if (failedDate == null) emptyList() else listOf(ExportFailureReason.UNKNOWN),
                    preview.days.mapNotNull { it.failureReason })
                assertEquals(scan, preview.isTruncated)
                assertEquals(2, preview.previewedDateCount)
                assertEquals(4, preview.totalFileCount)
                for (day in preview.days.filter { it.hasOutput }) {
                    assertTrue(day.failureReason == null && day.sideEffects.isEmpty() && day.issues.isEmpty())
                    assertEquals(formats, day.files.map { it.format })
                    for ((shown, item) in day.files.zip(filesByDate.getValue(day.date))) {
                        val payload = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content)
                        val expected = if (mode == WriteMode.APPEND) "$baseline\n".encodeToByteArray() + payload else payload
                        assertEquals(item.getValue("relative_path").jsonPrimitive.content, shown.relativePath)
                        assertArrayEquals(expected, shown.content.encodeToByteArray())
                    }
                }
                val expectedReads = if (mode == WriteMode.OVERWRITE) emptyList() else preview.days.flatMap { day ->
                    day.files.map { it.relativePath }
                }
                assertEquals(expectedReads, folderReads)
            }
        }
    }

    @Test fun readsCanonicalPreviewSemanticsThroughTheCapturedHost() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixtures = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        fun read(name: String, pin: String) = Files.readAllBytes(fixtures.resolve(name)).let { bytes ->
            assertEquals(pin, sha256Hex(bytes))
            Json.parseToJsonElement(bytes.decodeToString()).jsonObject
        }
        val inputs = read("android-v5-rich-native-semantic-input-v1.json",
            "c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c").getValue("cases").jsonArray
        assertEquals(2, inputs.size)
        for (input in inputs) {
            val row = input.jsonObject
            fun text(key: String) = row.getValue(key).jsonPrimitive.content
            val config = text("configurationUtf8").encodeToByteArray()
            val batch = text("batchUtf8").encodeToByteArray()
            assertEquals(text("configurationSha256"), sha256Hex(config))
            assertEquals(text("batchSha256"), sha256Hex(batch))
            val expected = read(text("nativePairFixture"), text("nativePairSha256")).getValue("cases").jsonObject
                .getValue("first").jsonObject.getValue("frames_utf8").jsonObject.getValue("semanticResult")
                .jsonPrimitive.content.encodeToByteArray()
            for (crossedDigest in listOf(false, true)) {
                val host = TypeScriptDailyShadowProcessHost(captured = true)
                val factory = TypeScriptDailyShadowHostFactory {
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val reply = host.execute(controlJSON, chunkBase64)
                            if (!crossedDigest || !controlJSON.contains("produceV5PreviewSemantic")) return reply
                            return reply.replace(sha256Hex(expected), "0".repeat(64))
                        }
                    }
                }
                val result = runCatching {
                    readV5PreviewSemantics(factory, V5CapturedSemanticInput(config, batch), ZoneId.of("UTC"))
                }
                if (crossedDigest) assertTrue(result.exceptionOrNull() is IllegalStateException)
                else assertArrayEquals(expected, result.getOrThrow())
                assertEquals(if (crossedDigest) 1 else 0, host.cancelCalls)
                assertEquals(1, host.closeCalls)
                assertFalse(host.isProcessAlive)
            }
        }
    }

    private enum class Case { MARKED, UNMARKED, PINNED, CROSSED_INPUT, CROSSED_CAPTURE }

    private enum class Owner(
        val jsonFrames: List<Int>,
        val csvFrames: List<Int>,
        val fourFrames: List<Int>,
        val markdownCounts: List<ULong>,
        val markdownDigests: List<String>,
        val counts: List<ULong>,
        val digests: List<String>,
    ) {
        ORIGINAL(listOf(1209, 72_556, 41_564), listOf(1208, 63_087, 41_564), listOf(1243, 94_888, 41_564),
            listOf(8_239uL, 4_211uL), listOf(
                "183214903c4a36846c2fafcb4e8a8e8fb8b2b8521b90f5315233ac827382b6cb",
                "94bb0afe018d29a7cd43b2aaebafcd8e610e0ed2aa167aff0876c0e6d7502558",
            ), listOf(13_635uL, 11_678uL), listOf(
            "6906032643a6f4c681b9177dc962ea5741fd065a1ebc24d131f221cc9a14ff7a",
            "89705e25a38b3122a0c5a578b7658b20d4027a153a8fd7485a40c7b65122513b",
        )),
        FOLLOWING(listOf(1209, 72_553, 41_563), listOf(1208, 63_084, 41_563), listOf(1243, 94_883, 41_563),
            listOf(8_237uL, 4_210uL), listOf(
                "62473d9864cf99c645c31b5e4c164591ddff9b3f46a182cfad5ea77ce19f5f18",
                "0b5186d69611d567356d2c077679b9a93c0b3826b797bfa1c9d8546f6b6f9b37",
            ), listOf(13_634uL, 11_677uL), listOf(
            "2d5b16f9129d8aef962f1a6bcead184404cf7048736f8c68c630905d091a5388",
            "8d220dbe8b7347c63011a0e272256a812f4ccbdf288b091e39cc8718349f4f87",
        ));
    }

    @Test fun richPairUsesTheSameJniSnapshotsBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_PAIR)

    @Test fun richJsonUsesTheSameJniSnapshotsBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_JSON)

    @Test fun followingRichPairMatchesBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_PAIR, Owner.FOLLOWING)

    @Test fun followingRichJsonMatchesBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_JSON, Owner.FOLLOWING)

    @Test fun richCsvUsesTheSameJniSnapshotsBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_CSV)

    @Test fun followingRichCsvMatchesBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_CSV, Owner.FOLLOWING)

    @Test fun richFourFormatsUseTheSameJniCaptureAndPreserveBothRustDifferences() =
        verifyScope(V5BoundComparison.FOUR_FORMATS)

    @Test fun followingRichFourFormatsMatchBeforeTheNativeWriter() =
        verifyScope(V5BoundComparison.FOUR_FORMATS, Owner.FOLLOWING)

    @Test fun markdownAndBasesMatchBeforeTheNativeWriter() = verifyScope(V5BoundComparison.MARKDOWN_BASES)

    @Test fun followingMarkdownAndBasesMatchBeforeTheNativeWriter() =
        verifyScope(V5BoundComparison.MARKDOWN_BASES, Owner.FOLLOWING)

    @Test fun remainingSavedSelectionsMatchBeforeTheNativeWriter() = verifyScopes(measuredSelections, Owner.ORIGINAL)

    @Test fun followingRemainingSavedSelectionsMatchBeforeTheNativeWriter() = verifyScopes(measuredSelections, Owner.FOLLOWING)

    @Test fun alternateLegacyPrimariesPreserveAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, alternatePrimaries = true)

    @Test fun followingAlternateLegacyPrimariesPreserveAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, alternatePrimaries = true)

    @Test fun metricUnitsPreserveAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, units = UnitPreference.METRIC)

    @Test fun followingMetricUnitsPreserveAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, units = UnitPreference.METRIC)

    @Test fun variedImperialCapturePreservesAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, varied = true)

    @Test fun variedMetricCapturePreservesAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, units = UnitPreference.METRIC, varied = true)

    @Test fun losAngelesCapturePreservesAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, varied = true, calendarTimeZone = "America/Los_Angeles")

    @Test fun berlinCapturePreservesAllSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, units = UnitPreference.METRIC, varied = true,
            calendarTimeZone = "Europe/Berlin")

    @Test fun sparseImperialStepsPreserveSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, sparse = true)

    @Test fun sparseMetricStepsPreserveSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, units = UnitPreference.METRIC, sparse = true)

    @Test fun sparseImperialStepsAndBodyPreserveSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, sparse = true)

    @Test fun sparseMetricStepsAndBodyPreserveSelectedPlans() =
        verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING, units = UnitPreference.METRIC, sparse = true)

    @Test fun presentationRichWithoutMetadataOrGrouping() = verifyPresentation(Owner.ORIGINAL, 0)
    @Test fun presentationRichWithoutGrouping() = verifyPresentation(Owner.ORIGINAL, 1)
    @Test fun presentationRichWithoutMetadata() = verifyPresentation(Owner.ORIGINAL, 2)
    @Test fun presentationSparseWithoutMetadataOrGrouping() = verifyPresentation(Owner.FOLLOWING, 0)
    @Test fun presentationSparseWithoutGrouping() = verifyPresentation(Owner.FOLLOWING, 1)
    @Test fun presentationSparseWithoutMetadata() = verifyPresentation(Owner.FOLLOWING, 2)

    @Test fun partialImperialWithoutWorkouts() = verifyPartialGroups(Owner.ORIGINAL, listOf(0, 2, 4, 6))
    @Test fun partialImperialWithWorkouts() = verifyPartialGroups(Owner.ORIGINAL, listOf(1, 3, 5))
    @Test fun partialMetricWithoutWorkouts() = verifyPartialGroups(Owner.FOLLOWING, listOf(0, 2, 4, 6))
    @Test fun partialMetricWithWorkouts() = verifyPartialGroups(Owner.FOLLOWING, listOf(1, 3, 5))

    @Test fun calendarPolicyKathmandu() = verifyCalendarPolicy(Owner.ORIGINAL, "Asia/Kathmandu")
    @Test fun calendarPolicyUtcAlias() = verifyCalendarPolicy(Owner.ORIGINAL, "Etc/UTC")
    @Test fun calendarPolicyLordHowe() = verifyCalendarPolicy(Owner.FOLLOWING, "Australia/Lord_Howe")
    @Test fun calendarPolicyApia() = verifyCalendarPolicy(Owner.FOLLOWING, "Pacific/Apia")

    @Test fun displayFormatsImperialDates() = verifyDisplayFormats(Owner.ORIGINAL, true)
    @Test fun displayFormatsImperialTimes() = verifyDisplayFormats(Owner.ORIGINAL, false)
    @Test fun displayFormatsMetricDates() = verifyDisplayFormats(Owner.FOLLOWING, true)
    @Test fun displayFormatsMetricTimes() = verifyDisplayFormats(Owner.FOLLOWING, false)

    @Test fun frontmatterImperial() = verifyFrontmatter(Owner.ORIGINAL, UnitPreference.IMPERIAL)
    @Test fun frontmatterMetric() = verifyFrontmatter(Owner.FOLLOWING, UnitPreference.METRIC)

    @Test fun markdownTemplatesImperial() = verifyMarkdownTemplates(Owner.ORIGINAL, UnitPreference.IMPERIAL)
    @Test fun markdownTemplatesMetric() = verifyMarkdownTemplates(Owner.FOLLOWING, UnitPreference.METRIC)

    @Test fun savedSelectionImperial() = verifySavedSelection(Owner.ORIGINAL, UnitPreference.IMPERIAL)
    @Test fun savedSelectionMetric() = verifySavedSelection(Owner.FOLLOWING, UnitPreference.METRIC)

    @Test fun savedPathsFoldersAndJournal() {
        for (path in SavedPath.entries) verifyScopes(V5BoundComparison.entries, Owner.ORIGINAL, savedPath = path)
    }

    @Test fun savedPathsFollowingJournal() = verifyScopes(V5BoundComparison.entries, Owner.FOLLOWING,
        units = UnitPreference.METRIC, savedPath = SavedPath.JOURNAL)

    private enum class SavedPath(
        val organization: FolderOrganization = FolderOrganization.FLAT,
        val folder: String = "",
        val filename: String = ExportSettings.DEFAULT_FILENAME_FORMAT,
    ) {
        YEAR(FolderOrganization.BY_YEAR), MONTH(FolderOrganization.BY_MONTH), YEAR_MONTH(FolderOrganization.BY_YEAR_MONTH),
        ISO_WEEK(folder = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE), LITERAL_WEEK(folder = "2026/Week 11"),
        JOURNAL(filename = "journal-{date}"),
    }

    private enum class SavedSelection(val categories: DataTypeSelection, val metrics: MetricSelectionState) {
        ACTIVITY_CATEGORY(DataTypeSelection().deselectAll().copy(activity = true), MetricSelectionState()),
        ACTIVITY_METRICS(DataTypeSelection(), MetricSelectionState(setOf("steps", "active_calories", "distance"))),
        SLEEP_METRICS(DataTypeSelection(), MetricSelectionState(setOf("sleep_total", "sleep_in_bed", "sleep_deep"))),
        BODY_WORKOUT_AND_MEDICAL(DataTypeSelection(), MetricSelectionState(setOf("weight", "height", "bmi", "workouts",
            "planned_workouts", "medical_resources"))),
        EXCLUDE_ACTIVITY(DataTypeSelection().deselectAll().copy(body = true),
            MetricSelectionState(setOf("steps", "weight", "height", "bmi"))),
    }

    private fun verifySavedSelection(owner: Owner, units: UnitPreference) {
        for (selection in SavedSelection.entries) verifyScopes(V5BoundComparison.entries, owner,
            units = units, selection = selection)
    }

    private enum class MarkdownTemplateCase(val dateFormat: DateFormatPreference = DateFormatPreference.ISO8601) {
        COMPACT, DETAILED, CUSTOM_HEADING(DateFormatPreference.US_SHORT),
        NO_TERMINAL_NEWLINE(DateFormatPreference.EU_LONG), CUSTOM_GROUPS(DateFormatPreference.FRIENDLY);

        fun configuration(): MarkdownTemplateConfig {
            val defaults = MarkdownTemplateConfig()
            return when (this) {
                COMPACT -> defaults.copy(style = MarkdownTemplateStyle.COMPACT, useEmoji = true,
                    sectionHeaderLevel = 3, bulletStyle = BulletStyle.ASTERISK, includeSummary = false)
                DETAILED -> defaults.copy(style = MarkdownTemplateStyle.DETAILED,
                    sectionHeaderLevel = 1, bulletStyle = BulletStyle.PLUS)
                CUSTOM_HEADING -> defaults.copy(style = MarkdownTemplateStyle.CUSTOM,
                    customTemplate = "# Synthetic entry: {{date}}\n{{#activity}}{{activity_metrics}}{{/activity}}\n" +
                        "{{#sleep}}{{sleep_metrics}}{{/sleep}}")
                NO_TERMINAL_NEWLINE -> defaults.copy(style = MarkdownTemplateStyle.CUSTOM,
                    customTemplate = "## Synthetic closing line")
                CUSTOM_GROUPS -> defaults.copy(style = MarkdownTemplateStyle.CUSTOM, useEmoji = true, bulletStyle = BulletStyle.PLUS,
                    customTemplate = "## {{date}}\n{{#planned_workouts}}{{planned_workout_list}}{{/planned_workouts}}\n" +
                        "{{#medical_resources}}{{medical_resources_metrics}}{{/medical_resources}}\n")
            }
        }
    }

    private fun verifyMarkdownTemplates(owner: Owner, units: UnitPreference) {
        for (template in MarkdownTemplateCase.entries) verifyScopes(V5BoundComparison.entries, owner,
            units = units, varied = true, dateFormat = template.dateFormat, template = template,
            presentationFlags = if (template == MarkdownTemplateCase.NO_TERMINAL_NEWLINE) 2 else 3)
    }

    private enum class FrontmatterCase(val dateFormat: DateFormatPreference = DateFormatPreference.ISO8601) {
        RENAMED_HEADERS(DateFormatPreference.US_SHORT), HIDDEN_HEADERS(DateFormatPreference.EU_LONG),
        STATIC_FIELDS, METRIC_FIELDS, BASES_ONLY_HEADER(DateFormatPreference.FRIENDLY);

        fun configuration(): FrontmatterConfiguration {
            val defaults = FrontmatterConfiguration()
            fun fields(vararg changes: CustomFrontmatterField) =
                defaults.fields.filterNot { original -> changes.any { it.originalKey == original.originalKey } } + changes
            return when (this) {
                RENAMED_HEADERS -> defaults.copy(customDateKey = "day", customTypeKey = "record_type", customTypeValue = "daily log")
                HIDDEN_HEADERS -> defaults.copy(includeDate = false, includeType = false)
                STATIC_FIELDS -> defaults.copy(customFields = mapOf("zebra" to "synthetic", "alpha" to "with: colon"),
                    placeholderFields = listOf("z_note", "a_note"))
                METRIC_FIELDS -> defaults.copy(fields = fields(
                    CustomFrontmatterField("workout_count", "session_total"),
                    CustomFrontmatterField("planned_workout_count", "planned_total"),
                    CustomFrontmatterField("medical_resource_count", isEnabled = false),
                    CustomFrontmatterField("steps", isEnabled = false),
                ))
                BASES_ONLY_HEADER -> defaults.copy(customDateKey = "day", includeType = false,
                    customFields = mapOf("journal" to "synthetic"), placeholderFields = listOf("a_note"),
                    fields = fields(CustomFrontmatterField("workout_count", isEnabled = false),
                        CustomFrontmatterField("planned_workout_count", "planned_total")))
            }
        }
    }

    private fun verifyFrontmatter(owner: Owner, units: UnitPreference) {
        for (frontmatter in FrontmatterCase.entries) verifyScopes(V5BoundComparison.entries, owner,
            units = units, varied = true, dateFormat = frontmatter.dateFormat, frontmatter = frontmatter,
            presentationFlags = if (frontmatter == FrontmatterCase.BASES_ONLY_HEADER) 2 else 3)
    }

    private fun verifyDisplayFormats(owner: Owner, nonIsoDates: Boolean) {
        val pairs = if (nonIsoDates) DateFormatPreference.entries.drop(1).mapIndexed { index, format ->
            format to TimeFormatPreference.entries[index % TimeFormatPreference.entries.size]
        } else TimeFormatPreference.entries.drop(1).map { DateFormatPreference.ISO8601 to it }
        for ((dateFormat, timeFormat) in pairs) verifyScopes(V5BoundComparison.entries, owner,
            units = if (owner == Owner.ORIGINAL) UnitPreference.IMPERIAL else UnitPreference.METRIC,
            varied = true, dateFormat = dateFormat, timeFormat = timeFormat)
    }

    private fun verifyCalendarPolicy(owner: Owner, zone: String) =
        verifyScopes(V5BoundComparison.entries, owner,
            units = if (owner == Owner.ORIGINAL) UnitPreference.IMPERIAL else UnitPreference.METRIC,
            varied = owner == Owner.FOLLOWING, calendarTimeZone = zone, sparse = owner == Owner.ORIGINAL,
            captureGroups = if (owner == Owner.ORIGINAL) 7 else 3, calendarPolicy = true)

    private fun verifyPartialGroups(owner: Owner, groupMasks: List<Int>) {
        for (groups in groupMasks) verifyScopes(V5BoundComparison.entries, owner,
            units = if (owner == Owner.ORIGINAL) UnitPreference.IMPERIAL else UnitPreference.METRIC,
            varied = true, captureGroups = groups)
    }

    private fun verifyPresentation(owner: Owner, flags: Int) =
        verifyScopes(V5BoundComparison.entries, owner,
            units = if (owner == Owner.ORIGINAL) UnitPreference.IMPERIAL else UnitPreference.METRIC,
            varied = owner == Owner.ORIGINAL, sparse = owner == Owner.FOLLOWING, presentationFlags = flags)

    private val measuredSelections = V5BoundComparison.entries.filter {
        it.requiresCapture && it != V5BoundComparison.MARKDOWN_BASES
    }

    private val measuredCases by lazy {
        measuredCases("android-v5-rich-remaining-format-native-v1.json")
    }

    private val metricCases by lazy {
        measuredCases("android-v5-rich-metric-format-native-v1.json")
    }

    private val variedCases by lazy {
        measuredCases("android-v5-rich-variable-format-native-v1.json")
    }

    private val zonedCases by lazy {
        measuredCases("android-v5-rich-zoned-format-native-v1.json")
    }

    private val sparseCases by lazy {
        measuredCases("android-v5-sparse-format-native-v1.json")
    }

    private val presentationCases by lazy {
        measuredCases("android-v5-presentation-flags-native-v1.json")
    }

    private val partialGroupFixture by lazy {
        measuredFixture("android-v5-partial-groups-native-v1.json")
    }

    private val calendarPolicyFixture by lazy {
        measuredFixture("android-v5-calendar-policy-native-v1.json")
    }

    private val displayFormatCases by lazy {
        measuredCases("android-v5-display-formats-native-v1.json")
    }

    private val frontmatterCases by lazy { measuredCases("android-v5-frontmatter-native-v1.json") }
    private val markdownTemplateCases by lazy { measuredCases("android-v5-markdown-templates-native-v1.json") }
    private val savedSelectionFixture by lazy { measuredFixture("android-v5-saved-selection-native-v1.json") }
    private val savedPathCases by lazy { measuredCases("android-v5-saved-paths-native-v1.json") }

    private fun measuredCases(name: String) = measuredFixture(name).getValue("cases").jsonArray

    private fun measuredFixture(name: String): kotlinx.serialization.json.JsonObject {
        val fixture = TypeScriptDailyShadowTestSupport.root()
            .resolve("packages/healthmd-typescript/tests/fixtures").resolve(name)
        return Json.parseToJsonElement(Files.readAllBytes(fixture).decodeToString(throwOnInvalidSequence = true))
            .jsonObject
    }

    private fun verifyScope(scope: V5BoundComparison, owner: Owner = Owner.ORIGINAL): Unit =
        verifyScopes(listOf(scope), owner)

    private fun verifyScopes(
        scopes: List<V5BoundComparison>, owner: Owner, alternatePrimaries: Boolean = false,
        units: UnitPreference = UnitPreference.IMPERIAL,
        varied: Boolean = false,
        calendarTimeZone: String = "UTC",
        sparse: Boolean = false,
        presentationFlags: Int = 3,
        captureGroups: Int = 7,
        calendarPolicy: Boolean = false,
        dateFormat: DateFormatPreference = DateFormatPreference.ISO8601,
        timeFormat: TimeFormatPreference = TimeFormatPreference.HOUR_24,
        frontmatter: FrontmatterCase? = null,
        template: MarkdownTemplateCase? = null,
        selection: SavedSelection? = null,
        savedPath: SavedPath? = null,
    ): Unit = runBlocking {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Configured debug v5 shadow and host JNI are required",
            NativeTypeScriptSparseV5FramedPlanner.isEnabled() && library != null && Files.isRegularFile(Path.of(library)))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previous = System.getProperty(property)
        val previousZone = TimeZone.getDefault()
        val previousLocale = Locale.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone(calendarTimeZone))
            val customDisplay = dateFormat != DateFormatPreference.ISO8601 || timeFormat != TimeFormatPreference.HOUR_24
            if (customDisplay || frontmatter != null || template != null || selection != null || savedPath != null) {
                Locale.setDefault(if (owner == Owner.ORIGINAL) Locale.US else Locale.GERMANY)
            }
            System.setProperty(property, requireNotNull(library))
            val original = if (sparse) when (owner) {
                Owner.ORIGINAL -> HealthData(LocalDate.of(2026, 3, 15), activity = ActivityData(steps = 4321))
                Owner.FOLLOWING -> HealthData(LocalDate.of(2026, 3, 16), activity = ActivityData(steps = 9876),
                    body = BodyData(weight = 73.5, height = 1.75, bmi = 24.0))
            } else when (owner) {
                Owner.ORIGINAL -> ExportSignatureFixtures.syntheticDay
                Owner.FOLLOWING -> readFollowingCapture()
            }
            val variedData = if (!varied) original else when (owner) {
                Owner.ORIGINAL -> original.copy(nutrition = NutritionData(), mobility = MobilityData())
                Owner.FOLLOWING -> original.copy(heart = HeartData(), mindfulness = MindfulnessData())
            }
            val data = if (captureGroups == 7) variedData else variedData.copy(
                workouts = if (captureGroups and 1 != 0) variedData.workouts else emptyList(),
                plannedWorkouts = if (captureGroups and 2 != 0) variedData.plannedWorkouts else emptyList(),
                medicalResources = if (captureGroups and 4 != 0) variedData.medicalResources else MedicalResourcesData(),
                compatibilityProvenance = if (captureGroups and 1 != 0) variedData.compatibilityProvenance else null,
            )
            for (scope in scopes) {
                if (alternatePrimaries) {
                    for (primary in ExportFormat.entries - scope.formats.first()) {
                        verifyWriter(scope, owner, data, Case.MARKED, primary)
                    }
                } else {
                    val allCases = presentationFlags == 3 && captureGroups == 7 && !calendarPolicy && !customDisplay &&
                        frontmatter == null && template == null && selection == null && savedPath == null
                    val cases = if (allCases || scope == V5BoundComparison.FOUR_FORMATS) Case.entries
                    else listOf(Case.MARKED)
                    for (case in cases) verifyWriter(scope, owner, data, case, units = units, varied = varied,
                        calendarTimeZone = calendarTimeZone, sparse = sparse, presentationFlags = presentationFlags,
                        captureGroups = captureGroups, calendarPolicy = calendarPolicy,
                        dateFormat = dateFormat, timeFormat = timeFormat, frontmatter = frontmatter, template = template,
                        selection = selection, savedPath = savedPath)
                }
            }
            if (alternatePrimaries) {
                for (case in Case.entries - Case.MARKED) {
                    verifyWriter(V5BoundComparison.MARKDOWN_JSON_CSV, owner, data, case, ExportFormat.CSV)
                }
            }
        } finally {
            TimeZone.setDefault(previousZone)
            Locale.setDefault(previousLocale)
            if (previous == null) System.clearProperty(property) else System.setProperty(property, previous)
        }
    }

    private fun readFollowingCapture(): HealthData {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-v5-rich-march16-native-capture-v1.json")
        val capture = Files.readAllBytes(path)
        assertEquals(27_612, capture.size)
        assertEquals("7d135de1ad01428a4b6415d666f1d3acedc0747ca2871c264cb8683950cacfe2",
            MessageDigest.getInstance("SHA-256").digest(capture).joinToString("") { "%02x".format(it) })
        return Json.decodeFromString(HealthData.serializer(), capture.decodeToString(throwOnInvalidSequence = true)).also {
            assertEquals(LocalDate.of(2026, 3, 16), it.date)
            assertEquals(9876, it.activity.steps)
        }
    }

    private suspend fun verifyWriter(
        expectedScope: V5BoundComparison, owner: Owner, data: HealthData, case: Case,
        primary: ExportFormat = expectedScope.formats.first(),
        units: UnitPreference = UnitPreference.IMPERIAL,
        varied: Boolean = false,
        calendarTimeZone: String = "UTC",
        sparse: Boolean = false,
        presentationFlags: Int = 3,
        captureGroups: Int = 7,
        calendarPolicy: Boolean = false,
        dateFormat: DateFormatPreference = DateFormatPreference.ISO8601,
        timeFormat: TimeFormatPreference = TimeFormatPreference.HOUR_24,
        frontmatter: FrontmatterCase? = null,
        template: MarkdownTemplateCase? = null,
        selection: SavedSelection? = null,
        savedPath: SavedPath? = null,
    ) {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val storeRoot = Files.createTempDirectory("healthmd-rich-pair-settings-").toFile()
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val following = owner == Owner.FOLLOWING
        val journal = savedPath == SavedPath.JOURNAL
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true, secondDay = following,
            isoWeek = savedPath == SavedPath.ISO_WEEK || savedPath == SavedPath.LITERAL_WEEK,
            journalNames = journal && !following,
            journalPairDate = "2026-03-16".takeIf { journal && following },
            folderOrganization = savedPath?.organization ?: FolderOrganization.FLAT,
            journalAlternateFourFormats = journal && following)
        try {
            val destination = controller.get()
            val originalBytes = destination.outputBytesByPath()
            val originalIds = destination.outputIdsByPath()
            val sentinel = destination.sentinelBytes()

            val settings = ExportSettings(exportFormat = primary,
                exportFormats = expectedScope.formats.toSet(),
                dataTypes = selection?.categories ?: DataTypeSelection(),
                metricSelection = selection?.metrics ?: MetricSelectionState(),
                folderOrganization = savedPath?.organization ?: FolderOrganization.FLAT,
                folderStructure = savedPath?.folder.orEmpty(),
                filenameFormat = savedPath?.filename ?: ExportSettings.DEFAULT_FILENAME_FORMAT,
                includeMetadata = presentationFlags and 1 != 0,
                groupByCategory = presentationFlags and 2 != 0,
                formatCustomization = FormatCustomization.analyticalDefault().copy(
                        unitPreference = units, dateFormat = dateFormat, timeFormat = timeFormat,
                        frontmatterConfig = frontmatter?.configuration() ?: FrontmatterConfiguration(),
                        markdownTemplate = template?.configuration() ?: MarkdownTemplateConfig()))
            val store = PreferenceDataStoreFactory.create(scope = storeScope) { storeRoot.resolve("export.preferences_pb") }
            val repositorySettings = SettingsRepositoryImpl(store, context)
            repositorySettings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            repositorySettings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            repositorySettings.updateExportSettings(settings)
            val saved = repositorySettings.getExportSettings()
            assertEquals(primary, saved.exportFormat)
            assertEquals(expectedScope.formats.toSet(), saved.selectedExportFormats)
            assertEquals(units, saved.formatCustomization.unitPreference)
            assertEquals(settings.includeMetadata, saved.includeMetadata)
            assertEquals(settings.groupByCategory, saved.groupByCategory)
            assertEquals(dateFormat, saved.formatCustomization.dateFormat)
            assertEquals(timeFormat, saved.formatCustomization.timeFormat)
            assertEquals(settings.formatCustomization.frontmatterConfig, saved.formatCustomization.frontmatterConfig)
            assertEquals(settings.formatCustomization.markdownTemplate, saved.formatCustomization.markdownTemplate)
            assertEquals(settings.dataTypes, saved.dataTypes)
            assertEquals(settings.metricSelection, saved.metricSelection)
            assertEquals(settings.folderOrganization, saved.folderOrganization)
            assertEquals(settings.folderStructure, saved.folderStructure)
            assertEquals(settings.filenameFormat, saved.filenameFormat)
            val existingStepsObserverOwns = sparse && calendarTimeZone == "UTC" &&
                NativeTypeScriptSparseV5FramedPlanner.acceptsCapture(data, saved)
            val observes = case in setOf(Case.MARKED, Case.CROSSED_INPUT, Case.CROSSED_CAPTURE)
            val customDisplay = dateFormat != DateFormatPreference.ISO8601 || timeFormat != TimeFormatPreference.HOUR_24
            val bounded = varied || sparse || presentationFlags != 3 || customDisplay || selection != null || savedPath != null

            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), repositorySettings)

            val core = HealthMdCoreService()
            val profile = AndroidExportProfile.android_analytical_v5
            val pin = if (case == Case.PINNED) ExportEnginePin.create(ExportEngineMode.shadow, profile, calendarTimeZone,
                core.checkReadiness(), core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
            else null
            val offers = mutableListOf<ExportRenderInput>()
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                offers += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine)
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult.Planned>()
            val nativePlans = mutableListOf<com.healthmd.domain.exportengine.ExportArtifactPlan>()
            var hostStarts = 0
            var existingStepsStarts = 0
            val existingStepsEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val existingStepsObserver = QualifiedForegroundSparseV5Shadow.observer(
                TypeScriptDailyShadowEvidenceSink(existingStepsEvidence::add),
            ) { request, ownerSettings ->
                existingStepsStarts++
                val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                NativeTypeScriptSparseV5FramedPlanner(hostFactory = { TypeScriptDailyShadowProcessHost() })
                    .planForeground(request, ownerSettings, registry)
            }
            val observer = requireNotNull(QualifiedForegroundV5BoundShadow.observer(
                TypeScriptDailyShadowEvidenceSink(evidence::add),
            ) { scope, request, input ->
                assertEquals(expectedScope, scope)
                assertSame(offers.single(), input)
                assertEquals(saved.includeMetadata, request.includeMetadata)
                assertEquals(saved.groupByCategory, request.groupByCategory)
                assertEquals(dateFormat, request.customization.dateFormat)
                assertEquals(timeFormat, request.customization.timeFormat)
                assertEquals(saved.formatCustomization.frontmatterConfig, request.customization.frontmatterConfig)
                assertEquals(saved.formatCustomization.markdownTemplate, request.customization.markdownTemplate)
                assertEquals(saved.metricSelection, request.metricSelection)
                if (savedPath != null) {
                    assertEquals(saved.aggregateSubfolderPath(data.date), request.aggregateSubfolder)
                    assertEquals(saved.formatFilename(data.date), request.baseName)
                    assertEquals(scope.formats.map { saved.aggregateRelativePath(data.date, it) }, scope.formats.map(request::relativePath))
                }
                if (selection == SavedSelection.EXCLUDE_ACTIVITY) {
                    assertTrue(request.metricSelection.isEnabled("steps"))
                    assertEquals(null, request.data.activity.steps)
                }
                val capture = requireNotNull(input.v5CapturedSemanticInput)
                assertEquals(calendarTimeZone, request.captureContext?.zoneId?.id)
                val expectedCalendarInput = if (calendarPolicy) calendarPolicyFixture.getValue("semantic_inputs").jsonObject
                    .getValue("${data.date}/$calendarTimeZone").jsonObject else null
                val expectedSelectionInput = selection?.let {
                    savedSelectionFixture.getValue("semantic_inputs").jsonObject.getValue("${data.date}/${it.ordinal}").jsonObject
                }
                val configurationSize = when {
                    expectedSelectionInput != null -> expectedSelectionInput.getValue("configurationUtf8").jsonPrimitive.content
                        .encodeToByteArray().size
                    expectedCalendarInput != null -> expectedCalendarInput.getValue("configurationUtf8").jsonPrimitive.content
                        .encodeToByteArray().size
                    calendarTimeZone == "America/Los_Angeles" -> 1_970
                    calendarTimeZone == "Europe/Berlin" -> 1_964
                    else -> 1_954
                }
                assertEquals(configurationSize, capture.configurationBytes().size)
                val firstBatchSize = if (units == UnitPreference.IMPERIAL) 77_736 else 77_733
                val batchSize = when {
                    expectedSelectionInput != null -> expectedSelectionInput.getValue("batchUtf8").jsonPrimitive.content
                        .encodeToByteArray().size
                    expectedCalendarInput != null -> expectedCalendarInput.getValue("batchUtf8").jsonPrimitive.content
                        .encodeToByteArray().size
                    captureGroups != 7 -> partialGroupFixture.getValue("semantic_inputs").jsonObject
                        .getValue("${data.date}/$captureGroups").jsonObject.getValue("batchUtf8").jsonPrimitive.content
                        .encodeToByteArray().size
                    sparse && owner == Owner.ORIGINAL -> 615
                    sparse -> if (units == UnitPreference.METRIC) 1_917 else 1_908
                    varied -> if (owner == Owner.ORIGINAL) 51_572 else 72_832
                    owner == Owner.ORIGINAL -> firstBatchSize
                    else -> firstBatchSize - 1
                }
                assertEquals(batchSize, capture.batchBytes().size)
                val expectedFrames = if (bounded || units == UnitPreference.METRIC) null else when (scope) {
                    V5BoundComparison.FOUR_FORMATS -> owner.fourFrames
                    V5BoundComparison.MARKDOWN_BASES -> if (owner == Owner.ORIGINAL)
                        listOf(1230, 51_065, 41_564) else listOf(1230, 51_062, 41_563)
                    V5BoundComparison.RICH_JSON -> owner.jsonFrames
                    V5BoundComparison.RICH_CSV -> owner.csvFrames
                    else -> null
                }
                if (expectedFrames != null) {
                    assertEquals(expectedFrames,
                        listOf(input.configurationBytes().size, input.renderBatches().single().size, input.semanticResultBytes().size))
                }
                assertTrue(destination.outputModes.isEmpty())
                NativeTypeScriptV5BoundPlanner(scope) {
                    hostStarts++
                    val host = TypeScriptDailyShadowProcessHost(boundScope = scope, captured = true)
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val crossedOperation = when (case) {
                                Case.CROSSED_INPUT -> if (bounded) "acceptBoundV5SizedPart" else scope.uploadFor(units)
                                Case.CROSSED_CAPTURE -> if (bounded) "acceptBoundV5SizedPart" else "acceptV5CapturedSemanticPart"
                                else -> null
                            }
                            val index = if (bounded && case == Case.CROSSED_INPUT) {
                                if (batchSize <= 65_536) 4 else 5
                            } else 2
                            if (crossedOperation == null ||
                                controlJSON != """{"version":1,"op":"$crossedOperation","index":$index}"""
                            ) {
                                return host.execute(controlJSON, chunkBase64)
                            }
                            val crossed = Base64.getDecoder().decode(chunkBase64)
                            crossed[8] = (crossed[8].toInt() xor 1).toByte()
                            return host.execute(controlJSON, Base64.getEncoder().encodeToString(crossed))
                        }
                    }
                }.plan(request, input)
            })
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = { native.plan(it).also(nativePlans::add) },
                rustPlanner = { request ->
                    retained.plan(request).also {
                        val comparison = ExportArtifactPlanComparator().compare(nativePlans.single(), it.plan)
                        val changesOrder = if (selection != null) selection == SavedSelection.BODY_WORKOUT_AND_MEDICAL
                        else !sparse && captureGroups and 1 != 0 && captureGroups and 6 != 0
                        val reordered = expectedScope.formats.indices.filter { index ->
                            val format = expectedScope.formats[index]
                            changesOrder && (format == ExportFormat.OBSIDIAN_BASES ||
                                (format == ExportFormat.MARKDOWN && saved.includeMetadata))
                        }
                        if (reordered.isNotEmpty()) {
                            val differences = setOf(ExportArtifactMismatchDimension.ARTIFACT_ID,
                                ExportArtifactMismatchDimension.SHA256, ExportArtifactMismatchDimension.BYTES)
                            val kotlinPlan = nativePlans.single()
                            val expected = mutableSetOf<Pair<Int?, ExportArtifactMismatchDimension>>()
                            if (kotlinPlan.totalByteCount != it.plan.totalByteCount) {
                                expected += null to ExportArtifactMismatchDimension.BYTE_LENGTH
                            }
                            for (index in reordered) {
                                differences.forEach { dimension -> expected += index to dimension }
                                if (kotlinPlan.items[index].byteCount != it.plan.items[index].byteCount) {
                                    expected += index to ExportArtifactMismatchDimension.BYTE_LENGTH
                                }
                            }
                            assertEquals(expected, comparison.mismatches.map { it.artifactIndex to it.dimension }.toSet())
                            assertEquals(expected.size, comparison.mismatches.size)
                        } else assertTrue(comparison.matches)
                        if (!observes || existingStepsObserverOwns) assertEquals(null, it.v5BoundComparisonInput)
                        else assertSame(offers.single(), it.v5BoundComparisonInput)
                    }
                },
                foregroundV5BoundShadowObserver = observer,
                foregroundSparseV5TypeScriptShadowObserver = existingStepsObserver,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), repositorySettings,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, saved ->
                    (planner.plan(captured, saved) as LocalDailyAggregatePlanningResult.Planned).also(selections::add)
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val operation = if (pin == null) saved else saved.copy(
                executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
            suspend fun export() = orchestrator.exportDates(listOf(data.date), operation)
            assertTrue((if (case == Case.UNMARKED) export() else withInteractiveRouteConsent { export() }).isFullSuccess)
            if (selection != null) {
                val effective = saved.effectiveDataTypeSelection()
                coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), eq(effective), any(), any(), any(), any(), any()) }
                coVerify(exactly = if (case != Case.UNMARKED && effective.workouts) 1 else 0) {
                    provider.authorizeExerciseRouteConsent(any(), eq(effective), any(), any(), any())
                }
            }
            val nativePlan = nativePlans.single()
            assertSame(nativePlan, selections.single().plan)
            if (bounded || units == UnitPreference.METRIC || expectedScope in measuredSelections) {
                val metric = units == UnitPreference.METRIC
                val label = if (metric) "planBoundV5MetricSelection" else "planBoundV5Selection"
                val mask = if (bounded) expectedScope.formatMask.toString() else expectedScope.finishFor(units).removePrefix(label)
                val cases = when {
                    savedPath != null -> savedPathCases
                    selection != null -> savedSelectionFixture.getValue("cases").jsonArray
                    template != null -> markdownTemplateCases
                    frontmatter != null -> frontmatterCases
                    customDisplay -> displayFormatCases
                    calendarPolicy -> calendarPolicyFixture.getValue("cases").jsonArray
                    captureGroups != 7 -> partialGroupFixture.getValue("cases").jsonArray
                    presentationFlags != 3 -> presentationCases
                    sparse -> sparseCases
                    calendarTimeZone != "UTC" -> zonedCases
                    varied -> variedCases
                    metric -> metricCases
                    else -> measuredCases
                }
                val evidence = cases.map { it.jsonObject }.single {
                    it.getValue("owner_date").jsonPrimitive.content == data.date.toString() &&
                        it.getValue("format_mask").jsonPrimitive.content == mask &&
                        when {
                            savedPath != null -> it.getValue("presentation_index").jsonPrimitive.content == savedPath.ordinal.toString()
                            selection != null -> it.getValue("presentation_index").jsonPrimitive.content == selection.ordinal.toString()
                            template != null -> it.getValue("presentation_index").jsonPrimitive.content == template.ordinal.toString()
                            frontmatter != null -> it.getValue("presentation_index").jsonPrimitive.content == frontmatter.ordinal.toString()
                            customDisplay -> it.getValue("date_format").jsonPrimitive.content == dateFormat.ordinal.toString() &&
                                it.getValue("time_format").jsonPrimitive.content == timeFormat.ordinal.toString()
                            calendarPolicy -> it.getValue("calendar_time_zone").jsonPrimitive.content == calendarTimeZone
                            captureGroups != 7 -> it.getValue("capture_groups").jsonPrimitive.content == captureGroups.toString()
                            presentationFlags != 3 -> it.getValue("presentation_flags").jsonPrimitive.content ==
                                presentationFlags.toString()
                            sparse -> it.getValue("units").jsonPrimitive.content == if (metric) "metric" else "imperial"
                            else -> true
                        }
                }
                val artifacts = evidence.getValue("native_artifacts").jsonArray.map { it.jsonObject }
                assertEquals(artifacts.map { it.getValue("byte_count").jsonPrimitive.content.toULong() },
                    nativePlan.items.map { it.byteCount })
                assertEquals(artifacts.map { it.getValue("sha256").jsonPrimitive.content },
                    nativePlan.items.map { it.sha256 })
            } else if (expectedScope == V5BoundComparison.FOUR_FORMATS) {
                assertEquals(owner.markdownCounts + owner.counts, nativePlan.items.map { it.byteCount })
                assertEquals(owner.markdownDigests + owner.digests, nativePlan.items.map { it.sha256 })
            } else if (expectedScope == V5BoundComparison.MARKDOWN_BASES) {
                assertEquals(owner.markdownCounts, nativePlan.items.map { it.byteCount })
                assertEquals(owner.markdownDigests, nativePlan.items.map { it.sha256 })
            } else {
                val expectedIndices = expectedScope.formats.map { format -> if (format == ExportFormat.JSON) 0 else 1 }
                assertEquals(expectedIndices.map(owner.counts::get), nativePlan.items.map { it.byteCount })
                assertEquals(expectedIndices.map(owner.digests::get), nativePlan.items.map { it.sha256 })
            }
            assertEquals(List(expectedScope.formats.size) { "wt" }, destination.outputModes)
            assertEquals(nativePlan.items.map { originalIds.getValue(it.relativePath) }, destination.outputDocumentIds)
            assertEquals(originalIds, destination.outputIdsByPath())
            assertArrayEquals(sentinel, destination.sentinelBytes())
            val after = destination.outputBytesByPath()
            nativePlan.items.forEach { assertArrayEquals(it.content, after.getValue(it.relativePath)) }
            val paths = nativePlan.items.map { it.relativePath }.toSet()
            (originalBytes.keys - paths).forEach { assertArrayEquals(originalBytes.getValue(it), after.getValue(it)) }
            assertEquals(if (observes && !existingStepsObserverOwns) 1 else 0, hostStarts)
            assertEquals(if (observes && existingStepsObserverOwns) 1 else 0, existingStepsStarts)
            when {
                !observes -> assertTrue(evidence.isEmpty() && existingStepsEvidence.isEmpty())
                existingStepsObserverOwns -> {
                    assertTrue(evidence.isEmpty())
                    assertTrue((existingStepsEvidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                }
                case == Case.MARKED -> assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                else -> assertTrue(evidence.single() is TypeScriptDailyShadowEvidence.Failed)
            }
        } finally {
            storeScope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(storeRoot.deleteRecursively())
        }
    }
}
