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
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptV5BoundPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundSparseV5Shadow
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.V5BoundComparison
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.ExportSignatureFixtures
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import io.mockk.Called
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.Base64
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class AnalyticalV5ForegroundPreviewTest {
    private enum class Fault { NONE, RECOVERED, DUPLICATE, FOREIGN, CROSSED }

    @Test fun selectsFrozenSparseStepsPreviewAndPreservesKotlinFallback() = runBlocking {
        assumeTrue("Requires the explicit v5 shadow build and pinned Node",
            NativeTypeScriptSparseV5FramedPlanner.isEnabled() && System.getenv("HEALTHMD_NODE_BINARY") != null)
        for (pair in listOf(false, true)) {
            val suffix = if (pair) "json-csv" else "json"
            val pin = if (pair) "2753f4ecfe1198cff9dc3ea4feb5bf8bdbe6a5d5c79a4ffe275ed457163de850"
            else "af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc"
            val fixture = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-v5-sparse-steps-$suffix-plan-oracle-v1.json"))
            assertEquals(pin, sha(fixture))
            val oracle = Json.parseToJsonElement(fixture.decodeToString()).jsonObject
            val typed = oracle.getValue("typed_request_utf8").jsonPrimitive.content
            val request = Json.parseToJsonElement(typed).jsonObject
            val artifacts = if (pair) oracle.getValue("ordered_artifacts").jsonArray else {
                Json.parseToJsonElement(oracle.getValue("expected_plan_utf8").jsonPrimitive.content).jsonObject
                    .getValue("items").jsonArray
            }
            val date = LocalDate.parse(request.getValue("owner_date").jsonPrimitive.content)
            val data = HealthData(date, activity = ActivityData(steps = request.getValue("steps_decimal").jsonPrimitive.content.toInt()))
            val formats = if (pair) listOf(ExportFormat.JSON, ExportFormat.CSV) else listOf(ExportFormat.JSON)
            val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = formats.toSet(),
                formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            for (control in listOf("native", "selected", "invalid", "frozen", "duplicate")) {
                var reads = 0
                var native = 0
                var hosts = 0
                val requests = mutableListOf<String>()
                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    reads++
                    listOf(data)
                }
                every { health.isBeforeFirstUnlock() } returns false
                val manager = mockk<FileExportManager>()
                val prefs = mockk<SettingsRepository>()
                coEvery { prefs.getExportFolderUri() } returns null
                val planner = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory {
                    hosts++
                    assertEquals(0, native)
                    if (control == "invalid") {
                        object : TypeScriptDailyShadowHostClient {
                            override fun execute(controlJSON: String, chunkBase64: String) = """{"ok":true,"result":{}}"""
                            override fun cancel() = Unit
                            override fun close() = Unit
                        }
                    } else {
                        val host = TypeScriptDailyShadowProcessHost()
                        object : TypeScriptDailyShadowHostClient by host {
                            override fun execute(controlJSON: String, chunkBase64: String): String {
                                requests += Base64.getDecoder().decode(chunkBase64).decodeToString()
                                return host.execute(controlJSON, chunkBase64)
                            }
                        }
                    }
                })
                val candidate = FolderPreviewPlanCandidate(null, {
                    DailyAggregateExportIds(request.getValue("request_id").jsonPrimitive.content,
                        request.getValue("session_id").jsonPrimitive.content)
                }, sparseV5 = planner)
                val repo = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                    prefs, folderPreviewPlanCandidate = candidate.takeUnless { control == "native" },
                    dailyAggregatePlanner = { _, _ ->
                        native++
                        LocalDailyAggregatePlanningResult.Legacy
                    })
                val requested = if (control == "duplicate") listOf(date, date) else listOf(date)
                val saved = if (control == "frozen") settings.copy(executionSleepCaptureContext = clock,
                    executionSleepCaptureAuthorityIsFrozen = true) else settings
                val day = ExportOrchestrator(health, repo).previewDates(requested, saved).days.single()
                assertEquals(formats, day.files.map { it.format })
                assertTrue(day.sideEffects.isEmpty())
                for ((file, expected) in day.files.zip(artifacts.map { it.jsonObject })) {
                    assertEquals(expected.getValue("relative_path").jsonPrimitive.content, file.relativePath)
                    assertEquals(expected.getValue("byte_count").jsonPrimitive.int, file.byteCount)
                    assertEquals(expected.getValue("sha256").jsonPrimitive.content, sha(file.content.encodeToByteArray()))
                }
                assertEquals(1, reads)
                assertEquals(if (control == "selected") 0 else 1, native)
                assertEquals(if (control in setOf("selected", "invalid")) 1 else 0, hosts)
                assertEquals(if (control == "selected") listOf(typed, "") else emptyList<String>(), requests)
                verify { manager wasNot Called }
            }
        }
    }

    @Test fun selectsMixedSparseAndRichDaysInOneAtomicPreview() = runBlocking {
        assumeTrue(NativeTypeScriptSparseV5FramedPlanner.isEnabled() && System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixtures = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        fun fixture(name: String, pin: String): String = Files.readAllBytes(fixtures.resolve(name)).let {
            assertEquals(pin, sha(it))
            it.decodeToString(throwOnInvalidSequence = true)
        }
        val sparse = Json.parseToJsonElement(fixture("android-v5-sparse-steps-json-csv-plan-oracle-v1.json",
            "2753f4ecfe1198cff9dc3ea4feb5bf8bdbe6a5d5c79a4ffe275ed457163de850")).jsonObject
        val input = Json.parseToJsonElement(sparse.getValue("typed_request_utf8").jsonPrimitive.content).jsonObject
        val firstDate = LocalDate.parse(input.getValue("owner_date").jsonPrimitive.content)
        val first = HealthData(firstDate, activity = ActivityData(steps = input.getValue("steps_decimal").jsonPrimitive.content.toInt()))
        val following = Json.decodeFromString(HealthData.serializer(), fixture("android-v5-rich-march16-native-capture-v1.json",
            "7d135de1ad01428a4b6415d666f1d3acedc0747ca2871c264cb8683950cacfe2"))
        assertEquals(firstDate.plusDays(1), following.date)
        val rich = Json.parseToJsonElement(fixture("android-v5-native-sized-rich-json-csv-v1.json",
            "a2a8d641d66737e47982b6b400a0e4d29b94421417f09d15a7c6bf3966b2ed08")).jsonObject
            .getValue("cases").jsonObject.getValue("first").jsonObject
        val richPlan = Json.parseToJsonElement(rich.getValue("standalone_plan_utf8").jsonPrimitive.content).jsonObject
        val expected = mapOf(firstDate to sparse.getValue("ordered_artifacts").jsonArray,
            following.date to richPlan.getValue("items").jsonArray)
        val dates = listOf(following.date, firstDate)
        val formats = V5BoundComparison.RICH_PAIR.formats
        val saved = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(),
            formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
        val registry = TypeScriptDailyShadowProcessHost().use {
            AnalyticalV5PreviewRegistry.decode(it.registry(AnalyticalV5PreviewRegistry.REQUEST))
        }
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        for (scan in listOf(false, true)) {
            val requested = if (scan) (0L..15L).map(following.date.plusDays(12)::minusDays) else dates
            for (control in listOf("native", "selected", "no-sparse", "bad-sparse")) {
                val reads = mutableListOf<LocalDate>()
                val nativePlans = mutableListOf<LocalDate>()
                val hosts = mutableListOf<Pair<String, TypeScriptDailyShadowProcessHost>>()
                val health = mockk<HealthRepository>()
                coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                    val date = firstArg<List<LocalDate>>().single()
                    reads += date
                    listOfNotNull(mapOf(firstDate to first, following.date to following)[date])
                }
                every { health.isBeforeFirstUnlock() } returns false
                val manager = mockk<FileExportManager>()
                val prefs = mockk<SettingsRepository>()
                coEvery { prefs.getExportFolderUri() } returns null
                fun host(captured: Boolean): TypeScriptDailyShadowHostClient {
                    assertEquals(requested.take(14), reads)
                    assertTrue(nativePlans.isEmpty())
                    val process = TypeScriptDailyShadowProcessHost(captured = captured)
                    hosts += (if (captured) "rich" else "sparse") to process
                    return object : TypeScriptDailyShadowHostClient by process {
                        override fun execute(controlJSON: String, chunkBase64: String): String =
                            if (!captured && control == "bad-sparse") """{"ok":true,"result":{}}"""
                            else process.execute(controlJSON, chunkBase64)
                    }
                }
                val candidate = FolderPreviewPlanCandidate(null, {
                    DailyAggregateExportIds("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222")
                }, sparseV5 = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { host(false) })
                    .takeUnless { control == "no-sparse" },
                    capturedV5 = CapturedV5PreviewCandidate(registryProvider = { registry }, hosts = { scope ->
                        assertEquals(V5BoundComparison.RICH_PAIR, scope)
                        TypeScriptDailyShadowHostFactory { host(true) }
                    }),
                )
                val repo = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), prefs, folderPreviewPlanCandidate = candidate.takeUnless { control == "native" },
                    dailyAggregatePlanner = { data, _ ->
                        nativePlans += data.date
                        LocalDailyAggregatePlanningResult.Legacy
                    })
                val preview = ExportOrchestrator(health, repo).previewDates(requested.reversed(), saved)
                assertEquals(requested.take(14), reads)
                assertEquals(dates, preview.days.map { it.date })
                assertEquals(scan, preview.isTruncated)
                assertEquals(4, preview.totalFileCount)
                assertEquals(if (control == "selected") emptyList() else dates, nativePlans)
                assertEquals(when (control) {
                    "selected", "bad-sparse" -> listOf("rich", "rich", "sparse")
                    "no-sparse" -> listOf("rich", "rich")
                    else -> emptyList()
                }, hosts.map { it.first })
                assertTrue(hosts.all { (_, process) -> process.closeCalls == 1 && !process.isProcessAlive })
                for (day in preview.days) {
                    assertTrue(day.failureReason == null && day.issues.isEmpty() && day.sideEffects.isEmpty())
                    assertEquals(formats, day.files.map { it.format })
                    for ((file, artifact) in day.files.zip(expected.getValue(day.date))) {
                        val item = artifact.jsonObject
                        assertEquals(item.getValue("relative_path").jsonPrimitive.content, file.relativePath)
                        assertEquals(item.getValue("byte_count").jsonPrimitive.int, file.byteCount)
                        assertEquals(item.getValue("sha256").jsonPrimitive.content, sha(file.content.encodeToByteArray()))
                    }
                }
                verify { manager wasNot Called }
            }
        }
    }

    @Test fun comparesSparseAndRichPreviewsWithoutWriting() = withFixtures { rich, plans, sparsePlans ->
        val first = rich.first()
        val mixed = listOf(HealthData(first.date, activity = ActivityData(steps = checkNotNull(first.activity.steps))), rich.last())
        for (capture in listOf(rich, mixed)) {
            val native = if (capture === rich) plans else plans + sparsePlans
            for (scope in V5BoundComparison.entries) {
                for (days in listOf(1, 3)) {
                    for (folder in listOf(false, true)) {
                        verifyPreview(capture, native, scope, days, folder, stepsOnlyFirst = capture === mixed)
                    }
                }
            }
        }
    }

    @Test fun keepsTheNativePreviewForUnqualifiedCapturesAndCrossedBindings() = withFixtures { data, plans, _ ->
        for (fault in Fault.entries - Fault.NONE) {
            verifyPreview(data, plans, V5BoundComparison.FOUR_FORMATS, if (fault == Fault.FOREIGN) 1 else 3, true, fault)
        }
    }

    @Test fun keepsExplicitZeroAndPositiveStepBoundariesOnTheirQualifiedRoutes() = withFixtures { data, _, _ ->
        val fixture = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-v5-steps-bounds-native-v1.json"))
        assertEquals("059ddd5080f9105b763cb329c6dd13edb209881070b5e4dcdafceee7f2f57126", sha(fixture))
        val rows = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(45, rows.size)
        val date = data.first().date
        for (steps in listOf(0, 1, Int.MAX_VALUE)) {
            val captured = listOf(HealthData(date, activity = ActivityData(steps = steps)))
            for (scope in V5BoundComparison.entries) {
                val row = rows.single {
                    it.getValue("steps").jsonPrimitive.content.toInt() == steps &&
                        it.getValue("format_mask").jsonPrimitive.content.toInt() == scope.formatMask
                }
                assertEquals(date.toString(), row.getValue("owner_date").jsonPrimitive.content)
                val oracle = mapOf("$date/${scope.formatMask}" to row.getValue("native_artifacts"))
                verifyPreview(captured, oracle, scope, days = 1, folder = false, stepsOnlyFirst = steps > 0)
            }
        }
    }

    private fun withFixtures(
        test: suspend (List<HealthData>, JsonObject, JsonObject) -> Unit,
    ): Unit = runBlocking {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue(NativeTypeScriptSparseV5FramedPlanner.isEnabled() && library != null && Files.isRegularFile(Path.of(library)))
        val key = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previous = System.getProperty(key)
        val zone = TimeZone.getDefault()
        val locale = Locale.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            Locale.setDefault(Locale.US)
            System.setProperty(key, requireNotNull(library))
            val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-v5-rich-march16-native-capture-v1.json"))
            assertEquals("7d135de1ad01428a4b6415d666f1d3acedc0747ca2871c264cb8683950cacfe2", sha(bytes))
            val data = listOf(ExportSignatureFixtures.syntheticDay,
                Json.decodeFromString(HealthData.serializer(), bytes.decodeToString(throwOnInvalidSequence = true)))
            fun plans(name: String, digest: String): JsonObject {
                val fixture = checkNotNull(javaClass.getResourceAsStream("/export-contract/$name.json")).use { it.readBytes() }
                assertEquals(digest, sha(fixture))
                return Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("plans").jsonObject
            }
            test(data, plans("android-v5-foreground-range-native-v1",
                "72a2e946075d2d4255aea316cb9ee1db38cd1011025781b949e4d4695833328b"),
                plans("android-v5-chunked-foreground-range-native-v1",
                    "7f5c6cb5a3d7eb9b9bf71d3c614273736642826ba547a4f445ebdf4f46262e49"))
        } finally {
            TimeZone.setDefault(zone)
            Locale.setDefault(locale)
            if (previous == null) System.clearProperty(key) else System.setProperty(key, previous)
        }
    }

    private suspend fun verifyPreview(
        capture: List<HealthData>, expectedPlans: Map<String, JsonElement>, scope: V5BoundComparison,
        days: Int, folder: Boolean, fault: Fault = Fault.NONE, stepsOnlyFirst: Boolean = false,
    ) {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val store = Files.createTempDirectory("healthmd-v5-preview-settings-").toFile()
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true, secondDay = true)
        try {
            val destination = controller.get()
            val initial = destination.outputBytesByPath()
            val ids = destination.outputIdsByPath()
            val originalSentinel = destination.sentinelBytes()
            val settings = SettingsRepositoryImpl(PreferenceDataStoreFactory.create(scope = storeScope) {
                store.resolve("export.preferences_pb")
            }, context)
            if (folder) settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            settings.updateExportSettings(ExportSettings(exportFormat = scope.formats.first(), exportFormats = scope.formats.toSet(),
                formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL)))
            val saved = settings.getExportSettings()
            val dates = List(days) { capture.first().date.plusDays(it.toLong()) }
            val expectedOwners = if (fault == Fault.FOREIGN) listOf(capture.last().date)
                else capture.map { it.date }.filter { it in dates }.sortedDescending()
            val requests = mutableListOf<LocalDate>()
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val date = firstArg<List<LocalDate>>().single()
                requests += date
                val day = capture.firstOrNull { it.date == date }
                when {
                    fault == Fault.FOREIGN -> listOf(capture.last())
                    fault == Fault.DUPLICATE && date == capture.first().date -> listOf(checkNotNull(day), day)
                    else -> listOfNotNull(day)
                }
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), settings)
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observed = mutableListOf<LocalDate>()
            val sparseObserved = mutableListOf<LocalDate>()
            var binding: ExportRenderInput? = null
            var starts = 0
            val sink = TypeScriptDailyShadowEvidenceSink(evidence::add)
            suspend fun note(date: LocalDate) {
                assertFalse(currentCoroutineContext().allowsInteractiveRouteConsent())
                assertTrue(destination.outputDocumentIds.isEmpty())
                observed += date
            }
            val bounded = QualifiedForegroundV5BoundShadow.observer(sink) { selection, request, input ->
                note(request.data.date)
                assertEquals(scope, selection)
                checkNotNull(input.v5CapturedSemanticInput)
                val candidate = if (observed.size == 2 && fault == Fault.CROSSED) checkNotNull(binding) else input
                if (binding == null) binding = input
                NativeTypeScriptV5BoundPlanner(selection) {
                    starts++
                    TypeScriptDailyShadowProcessHost(boundScope = selection, captured = true)
                }.plan(request, candidate)
            }
            val core = HealthMdCoreService()
            val sparse = QualifiedForegroundSparseV5Shadow.observer(sink) { request, original ->
                note(request.data.date)
                sparseObserved += request.data.date
                val profile = AndroidExportProfile.android_analytical_v5
                val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                NativeTypeScriptSparseV5FramedPlanner(hostFactory = {
                    starts++
                    TypeScriptDailyShadowProcessHost()
                }).planForeground(request, original, registry)
            }
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = native, rustPlanner = HealthMdRustDailyAggregatePlanner(coreService = core),
                foregroundV5BoundShadowObserver = bounded, foregroundSparseV5TypeScriptShadowObserver = sparse,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), settings, dailyAggregatePlanner = planner)
            val request = if (fault == Fault.RECOVERED) saved.copy(
                executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
                executionSleepCaptureAuthorityIsFrozen = true,
            ) else saved
            val preview = ExportOrchestrator(health, repository).previewDates(dates, request)
            assertEquals(dates.sortedDescending(), requests)
            coVerify(exactly = 0) { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) }
            assertEquals(dates.size, preview.requestedDateCount)
            assertEquals(expectedOwners.size, preview.previewedDateCount)
            assertEquals(expectedOwners, preview.days.map { it.date })
            assertFalse(preview.isTruncated)
            assertFalse(preview.isRangeArtifact)
            val expectedObserved = when (fault) {
                Fault.NONE, Fault.CROSSED -> expectedOwners
                Fault.DUPLICATE -> expectedOwners - capture.first().date
                Fault.RECOVERED, Fault.FOREIGN -> emptyList()
            }
            assertEquals(expectedObserved, observed)
            val usesSparseObserver = stepsOnlyFirst && scope in setOf(V5BoundComparison.RICH_JSON, V5BoundComparison.RICH_PAIR)
            assertEquals(expectedObserved.filter { usesSparseObserver && it == capture.first().date }, sparseObserved)
            assertEquals(expectedObserved.size - if (fault == Fault.CROSSED) 1 else 0, starts)
            assertEquals(expectedObserved.size, evidence.size)
            evidence.forEachIndexed { index, item ->
                if (fault == Fault.CROSSED && index == 1) assertTrue(item is TypeScriptDailyShadowEvidence.Skipped)
                else assertTrue((item as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            }
            for (day in preview.days) {
                assertEquals(null, day.failureReason)
                assertTrue(day.issues.isEmpty() && day.sideEffects.isEmpty())
                assertEquals(scope.formats, day.files.map { it.format })
                val rows = expectedPlans.getValue("${day.date}/${scope.formatMask}").jsonArray
                assertEquals(rows.size, day.files.size)
                for ((row, file) in rows.zip(day.files)) {
                    val artifact = row.jsonObject
                    assertEquals(artifact.getValue("relative_path").jsonPrimitive.content, file.relativePath)
                    assertEquals(artifact.getValue("byte_count").jsonPrimitive.content.toInt(), file.byteCount)
                    assertEquals(artifact.getValue("sha256").jsonPrimitive.content, sha(file.content.encodeToByteArray()))
                }
            }
            assertTrue(destination.outputDocumentIds.isEmpty() && destination.outputModes.isEmpty())
            assertEquals(ids, destination.outputIdsByPath())
            assertArrayEquals(originalSentinel, destination.sentinelBytes())
            val after = destination.outputBytesByPath()
            assertEquals(initial.keys, after.keys)
            for ((path, bytes) in initial) assertArrayEquals(bytes, after.getValue(path))
        } finally {
            storeScope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(store.deleteRecursively())
        }
    }

    private fun sha(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
