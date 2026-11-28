package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.MarkdownMerger
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidShadowExportEvidenceRecorder
import com.healthmd.domain.exportengine.AnalyticalV5PreviewRegistry
import com.healthmd.domain.exportengine.CapturedV5PreviewCandidate
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.ForegroundV5DestinationComparison
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptV5BoundPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.V5BoundComparison
import com.healthmd.domain.exportengine.V5DestinationEvidence
import com.healthmd.domain.exportengine.V5DestinationFile
import com.healthmd.domain.exportengine.V5DestinationObserver
import com.healthmd.domain.exportengine.V5DestinationObservation
import com.healthmd.domain.exportengine.dailyAggregatePlanFromContents
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.ExportSignatureFixtures
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.time.ZoneId
import java.util.Locale
import java.util.TimeZone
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
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class AnalyticalV5DestinationComparisonTest {
    private enum class Control { MATCH, HOST_FAILED, RECOVERED, UNMARKED_WRITE }
    private enum class Generation { DISABLED, MATCH, HOST_FAILED, MISMATCH }

    @Test fun selectsRichPreviewPayloadBeforeReadingTheAppendOrUpdateDestination() = withEnvironment {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val data = ExportSignatureFixtures.syntheticDay
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val registry = TypeScriptDailyShadowProcessHost().use {
            AnalyticalV5PreviewRegistry.decode(it.registry(AnalyticalV5PreviewRegistry.REQUEST))
        }
        val health = mockk<HealthRepository>()
        coEvery { health.resolveCaptureContext(any(), any()) } returns clock
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
        every { health.isBeforeFirstUnlock() } returns false
        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
        for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
            for (selection in listOf(V5BoundComparison.RICH_PAIR, V5BoundComparison.FOUR_FORMATS)) {
                val formats = selection.formats
                val saved = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    writeMode = mode, formatCustomization = FormatCustomization.analyticalDefault()
                        .copy(unitPreference = UnitPreference.IMPERIAL))
                val oracle = fixture.getValue("cases").jsonObject
                    .getValue("0/${mode.name}/${selection.formatMask}").jsonArray
                val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
                try {
                    val destination = controller.get()
                    val baseline = destination.outputBytesByPath()
                    var nativeEvents = emptyList<String>()
                    for (control in listOf(Generation.DISABLED, Generation.MATCH, Generation.HOST_FAILED)) {
                        val initialEventCount = destination.events.size
                        var nativeCalls = 0
                        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                        val candidate = FolderPreviewPlanCandidate(null, {
                            DailyAggregateExportIds("11111111-1111-4111-8111-111111111111",
                                "22222222-2222-4222-8222-222222222222")
                        }, capturedV5 = CapturedV5PreviewCandidate(registryProvider = { registry }, hosts = { scope ->
                            assertEquals(selection, scope)
                            TypeScriptDailyShadowHostFactory {
                                assertEquals(initialEventCount, destination.events.size)
                                val host = TypeScriptDailyShadowProcessHost(captured = true).also(hosts::add)
                                object : TypeScriptDailyShadowHostClient by host {
                                    override fun execute(controlJSON: String, chunkBase64: String): String =
                                        if (control == Generation.HOST_FAILED && controlJSON.contains("produceV5PreviewSemantic"))
                                            """{"ok":true,"result":{}}""" else host.execute(controlJSON, chunkBase64)
                                }
                            }
                        }))
                        val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                            CsvExporter(), ObsidianBasesExporter(), preferences,
                            folderPreviewPlanCandidate = candidate.takeUnless { control == Generation.DISABLED },
                            dailyAggregatePlanner = { _, _ ->
                                nativeCalls++
                                LocalDailyAggregatePlanningResult.Legacy
                            })
                        val preview = ExportOrchestrator(health, repository).previewDates(listOf(data.date), saved).days.single()
                        assertTrue(preview.failureReason == null && preview.issues.isEmpty() && preview.sideEffects.isEmpty())
                        assertEquals(formats, preview.files.map { it.format })
                        assertEquals(oracle.size, preview.files.size)
                        for ((file, record) in preview.files.zip(oracle)) {
                            val expected = record.jsonObject
                            fun value(key: String) = expected.getValue(key).jsonPrimitive.content
                            assertEquals(value("relative_path"), file.relativePath)
                            assertEquals(value("baseline"), sha(baseline.getValue(file.relativePath)))
                            assertEquals(value("published"), sha(file.content.encodeToByteArray()))
                        }
                        val events = destination.events.drop(initialEventCount)
                        if (control == Generation.DISABLED) {
                            nativeEvents = events
                            assertEquals(oracle.map { "open:${it.jsonObject.getValue("document_id").jsonPrimitive.content}:r" },
                                nativeEvents.filter { it.startsWith("open:") })
                        } else assertEquals(nativeEvents, events)
                        assertEquals("$mode $selection $control", if (control == Generation.MATCH) 0 else 1, nativeCalls)
                        assertEquals(when (control) {
                            Generation.MATCH -> 2
                            Generation.HOST_FAILED -> 1
                            else -> 0
                        }, hosts.size)
                        assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive })
                    }
                    assertTrue(destination.outputDocumentIds.isEmpty() && destination.outputModes.isEmpty())
                    val after = destination.outputBytesByPath()
                    assertEquals(baseline.keys, after.keys)
                    for ((path, bytes) in baseline) assertArrayEquals(bytes, after.getValue(path))
                } finally {
                    controller.shutdown()
                }
            }
        }
    }

    @Test fun existingPreviewAndWriteMatchTheSealedNativeModes() = withEnvironment {
        val rich = ExportSignatureFixtures.syntheticDay
        val sparse = HealthData(rich.date, activity = ActivityData(steps = checkNotNull(rich.activity.steps)))
        val formats = ExportFormat.entries
        for ((cohort, input) in listOf(rich, sparse).withIndex()) {
            for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
                for (mask in 1..15) {
                    val selected = formats.filterIndexed { index, _ -> mask and (1 shl index) != 0 }.toSet()
                    verifyNativeMode(input, cohort, selected, mode, mask)
                }
            }
        }
    }

    @Test fun failedCandidateAndExcludedAuthoritiesPreserveTheNativeFiles() = withEnvironment {
        for (control in Control.entries - Control.MATCH) {
            verifyNativeMode(ExportSignatureFixtures.syntheticDay, 0, setOf(ExportFormat.JSON), WriteMode.APPEND, 4, control)
        }
    }

    @Test fun distinguishesMissingEmptyAndUnknownFolderBaselines() = withEnvironment {
        for (destination in ForegroundOwnedDocumentsProvider.Destination.entries) {
            for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
                verifyNativeMode(ExportSignatureFixtures.syntheticDay, 0, ExportFormat.entries.toSet(), mode, 15,
                    destinationShape = destination)
            }
        }
    }

    @Test fun comparesLargeNativeDestinationBodiesWithoutExtraProviderAccess() = withEnvironment {
        val header = "---\nlabel: synthetic\n---\n\n## Journal\n\n"
        val baseline = header + "x".repeat(65_535 - header.length) + "é\n" + "\"\\\n".repeat(24_000)
        for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
            verifyNativeMode(ExportSignatureFixtures.syntheticDay, 0, ExportFormat.entries.toSet(), mode, 15,
                largeBaseline = baseline)
        }
    }

    @Test fun submitsSmallValidatedCompositionInOneCallAndFramesEscapedInput() = withEnvironment {
        val small = V5DestinationFile(ExportFormat.JSON, "{}", "old", "old\n{}")
        val escaped = "\u0001".repeat(12_000)
        val fallback = V5DestinationFile(ExportFormat.CSV, "payload", escaped, escaped + "\npayload")
        val operations = mutableListOf<String>()
        val results = mutableListOf<ForegroundV5DestinationComparison.Result>()
        val observer = ForegroundV5DestinationComparison.observer({
            val host = TypeScriptDailyShadowProcessHost(v7Folder = true)
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    operations += Json.parseToJsonElement(controlJSON).jsonObject.getValue("op").jsonPrimitive.content
                    return host.execute(controlJSON, chunkBase64)
                }
            }
        }, results::add)
        observer.observe(WriteMode.APPEND, listOf(small, fallback))
        assertEquals(listOf(ForegroundV5DestinationComparison.Result.MATCH), results)
        assertEquals(listOf("composeV5FolderDestination", "beginV5FolderComposition", "acceptV5FolderCompositionPart",
            "finishV5FolderComposition", "readV5FolderCompositionPart", "disposeSession"), operations)
    }

    @Test fun logsOnlyClosedComparisonOutcomesAndLatency() = withEnvironment {
        withHostCore {
            val rich = ExportSignatureFixtures.syntheticDay
            val formats = setOf(ExportFormat.JSON)
            verifyNativeMode(rich, 0, formats, WriteMode.APPEND, 4, generation = Generation.MATCH, recordEvidence = true)
            verifyNativeMode(rich, 0, formats, WriteMode.UPDATE, 4, generation = Generation.HOST_FAILED, recordEvidence = true)
            verifyNativeMode(rich, 0, formats, WriteMode.APPEND, 4, generation = Generation.MISMATCH, recordEvidence = true)
            for (control in listOf(Control.HOST_FAILED, Control.RECOVERED, Control.UNMARKED_WRITE)) {
                verifyNativeMode(rich, 0, formats, WriteMode.APPEND, 4, control, generation = Generation.MATCH, recordEvidence = true)
            }
        }
    }

    @Test fun generatesTheSealedPayloadAtTheNativeDestinationBeforeComposition() = withEnvironment {
        withHostCore {
            val rich = ExportSignatureFixtures.syntheticDay
            val steps = HealthData(rich.date, activity = ActivityData(steps = checkNotNull(rich.activity.steps)))
            for ((cohort, input) in listOf(rich, steps).withIndex()) {
                for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
                    for (mask in 1..15) {
                        val formats = ExportFormat.entries.filterIndexed { index, _ -> mask and (1 shl index) != 0 }.toSet()
                        verifyNativeMode(input, cohort, formats, mode, mask, generation = Generation.MATCH)
                    }
                }
            }
            for (fault in listOf(Generation.HOST_FAILED, Generation.MISMATCH)) {
                verifyNativeMode(rich, 0, setOf(ExportFormat.JSON), WriteMode.APPEND, 4, generation = fault)
            }
            for (control in listOf(Control.RECOVERED, Control.UNMARKED_WRITE)) {
                verifyNativeMode(rich, 0, setOf(ExportFormat.JSON), WriteMode.UPDATE, 4, control, generation = Generation.MATCH)
            }
            for (destination in ForegroundOwnedDocumentsProvider.Destination.entries) {
                verifyNativeMode(rich, 0, ExportFormat.entries.toSet(), WriteMode.APPEND, 15,
                    destinationShape = destination, generation = Generation.MATCH)
            }
        }
    }

    @Test fun comparesCapturedPayloadAndNativePublicationWithoutJni() = withEnvironment {
        assumeTrue(System.getenv("HEALTHMD_NODE_BINARY") != null)
        val registry = TypeScriptDailyShadowProcessHost().use {
            AnalyticalV5PreviewRegistry.decode(it.registry(AnalyticalV5PreviewRegistry.REQUEST))
        }
        val candidate = CapturedV5PreviewCandidate(registryProvider = { registry }, hosts = {
            TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(captured = true) }
        })
        val rich = ExportSignatureFixtures.syntheticDay
        val steps = HealthData(rich.date, activity = ActivityData(steps = checkNotNull(rich.activity.steps)))
        for ((cohort, data) in listOf(rich, steps).withIndex()) {
            for (mode in listOf(WriteMode.APPEND, WriteMode.UPDATE)) {
                for (mask in 1..15) {
                    val formats = ExportFormat.entries.filterIndexed { index, _ -> mask and (1 shl index) != 0 }.toSet()
                    verifyNativeMode(data, cohort, formats, mode, mask,
                        generation = Generation.MATCH, recordEvidence = true, capturedCandidate = candidate)
                }
            }
        }
        for (fault in listOf(Generation.HOST_FAILED, Generation.MISMATCH)) {
            verifyNativeMode(rich, 0, setOf(ExportFormat.JSON), WriteMode.APPEND, 4,
                generation = fault, recordEvidence = true, capturedCandidate = candidate)
        }
        for (authority in listOf(Control.RECOVERED, Control.UNMARKED_WRITE)) {
            verifyNativeMode(rich, 0, setOf(ExportFormat.JSON), WriteMode.UPDATE, 4, authority,
                generation = Generation.MATCH, recordEvidence = true, capturedCandidate = candidate)
        }
    }

    private suspend fun withHostCore(block: suspend () -> Unit) {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue(library != null && Files.isRegularFile(Path.of(library)))
        val key = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previous = System.getProperty(key)
        try {
            System.setProperty(key, requireNotNull(library))
            block()
        } finally {
            if (previous == null) System.clearProperty(key) else System.setProperty(key, previous)
        }
    }

    private fun withEnvironment(block: suspend () -> Unit): Unit = runBlocking {
        assumeTrue(NativeTypeScriptSparseV5FramedPlanner.isEnabled())
        val zone = TimeZone.getDefault()
        val locale = Locale.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            Locale.setDefault(Locale.US)
            block()
        } finally {
            TimeZone.setDefault(zone)
            Locale.setDefault(locale)
        }
    }

    private suspend fun verifyNativeMode(
        data: HealthData, cohort: Int, formats: Set<ExportFormat>, mode: WriteMode, mask: Int, control: Control = Control.MATCH,
        destinationShape: ForegroundOwnedDocumentsProvider.Destination? = null,
        generation: Generation = Generation.DISABLED,
        largeBaseline: String? = null,
        recordEvidence: Boolean = false,
        capturedCandidate: CapturedV5PreviewCandidate? = null,
    ) {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val storeRoot = Files.createTempDirectory("healthmd-v5-write-modes-").toFile()
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
        try {
            val destination = controller.get()
            destinationShape?.let(destination::configureDestination)
            largeBaseline?.let(destination::replaceAggregateBaseline)
            val ids = destination.outputIdsByPath()
            val baseline = destination.outputBytesByPath()
            val sentinel = destination.sentinelBytes()
            val store = PreferenceDataStoreFactory.create(scope = scope) { storeRoot.resolve("export.preferences_pb") }
            val settings = SettingsRepositoryImpl(store, context)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            settings.updateExportSettings(ExportSettings(exportFormat = formats.first(), exportFormats = formats, writeMode = mode,
                formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL)))
            val saved = settings.getExportSettings().let {
                if (control == Control.RECOVERED) it.copy(
                    executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
                    executionSleepCaptureAuthorityIsFrozen = true,
                ) else it
            }
            assertEquals(mode, saved.writeMode)
            assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(saved))
            assertEquals(null, settings.getExportFolderUri())
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), settings)
            val captures = mutableListOf<List<V5DestinationFile>>()
            val results = mutableListOf<ForegroundV5DestinationComparison.Result>()
            val factory = TypeScriptDailyShadowHostFactory {
                check(control != Control.HOST_FAILED)
                TypeScriptDailyShadowProcessHost(v7Folder = true)
            }
            val delegate = ForegroundV5DestinationComparison.observer(factory, results::add)
            val composition = V5DestinationObserver { actualMode, files ->
                assertEquals(mode, actualMode)
                captures += files
                delegate.observe(actualMode, files)
            }
            val generationResults = mutableListOf<ForegroundV5DestinationComparison.Result>()
            suspend fun candidate(
                selection: V5BoundComparison, request: FrozenDailyAggregateExportRequest, input: ExportRenderInput,
            ): ExportArtifactPlan {
                assertEquals(formats.map { saved.aggregateRelativePath(data.date, it) }, request.formats.map(request::relativePath))
                assertEquals(data.date, request.data.date)
                check(generation != Generation.HOST_FAILED)
                return withGenerationOutcome(request, NativeTypeScriptV5BoundPlanner(selection) {
                    TypeScriptDailyShadowProcessHost(captured = true)
                }.plan(request, input), generation)
            }
            val evidence = mutableListOf<V5DestinationEvidence>()
            val tag = "HealthMdSharedCore"
            val existingLogs = ShadowLog.getLogsForTag(tag).size
            val observer = when {
                !recordEvidence && generation == Generation.DISABLED -> composition
                !recordEvidence -> ForegroundV5DestinationComparison.generatedObserver(
                    composition, HealthMdRustDailyAggregatePlanner(), generationResults::add, ::candidate,
                )
                else -> {
                    val recorder = AndroidShadowExportEvidenceRecorder(context)
                    val record: (V5DestinationEvidence) -> Unit = {
                        evidence += it
                        results += it.composition
                        generationResults += it.generation
                        recorder.recordV5Destination(it)
                    }
                    val recording = if (capturedCandidate == null) {
                        ForegroundV5DestinationComparison.recordingObserver(
                            factory, HealthMdRustDailyAggregatePlanner(), record, ::candidate,
                        )
                    } else {
                        ForegroundV5DestinationComparison.capturedRecordingObserver(factory, record) { selection, request ->
                            check(generation != Generation.HOST_FAILED)
                            withGenerationOutcome(request, capturedCandidate.plan(selection, request), generation)
                        }
                    }
                    object : V5DestinationObserver {
                        override suspend fun observe(mode: WriteMode, files: List<V5DestinationFile>) =
                            error("missing operation observation")

                        override suspend fun observe(
                            request: FrozenDailyAggregateExportRequest, mode: WriteMode, files: List<V5DestinationFile>,
                            observation: V5DestinationObservation,
                        ) {
                            captures += files
                            recording.observe(request, mode, files, observation)
                        }
                    }
                }
            }
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), settings, v5DestinationObserver = observer)
            val orchestrator = ExportOrchestrator(health, repository)
            val dates = listOf(data.date)
            val uncoupled = orchestrator.previewDates(dates, saved).days.single()
            settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            val preview = orchestrator.previewDates(dates, saved).days.single()
            val previewEvents = destination.events.toList()
            assertEquals(formats.toList(), uncoupled.files.map { it.format })
            assertEquals(formats.toList(), preview.files.map { it.format })
            assertTrue(listOf(uncoupled, preview).all { it.failureReason == null && it.issues.isEmpty() && it.sideEffects.isEmpty() })
            assertTrue(destination.outputDocumentIds.isEmpty() && destination.outputModes.isEmpty())
            for ((path, bytes) in baseline) assertArrayEquals(bytes, destination.outputBytesByPath().getValue(path))
            coVerify(exactly = 0) { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) }
            val result = if (control == Control.UNMARKED_WRITE) orchestrator.exportDates(dates, saved)
                else withInteractiveRouteConsent { orchestrator.exportDates(dates, saved) }
            assertTrue(result.isFullSuccess)
            val finalIds = destination.outputIdsByPath()
            assertEquals(preview.files.map { finalIds.getValue(it.relativePath) }, destination.outputDocumentIds)
            assertEquals(List(formats.size) { "wt" }, destination.outputModes)
            assertEquals(ids, finalIds.filterKeys { it in ids })
            assertEquals(preview.files.map { it.relativePath }.toSet() + ids.keys, finalIds.keys)
            assertArrayEquals(sentinel, destination.sentinelBytes())
            val after = destination.outputBytesByPath()
            val selectedPaths = preview.files.map { it.relativePath }.toSet()
            for (file in preview.files) assertArrayEquals(file.content.encodeToByteArray(), after.getValue(file.relativePath))
            for ((path, bytes) in baseline.filterKeys { it !in selectedPaths }) assertArrayEquals(bytes, after.getValue(path))
            coVerify(exactly = 3) {
                provider.fetchHealthDataRange(eq(dates), eq(saved.effectiveDataTypeSelection()), any(), any(), any(), any(), any())
            }
            coVerify(exactly = if (control == Control.UNMARKED_WRITE) 0 else 1) { provider.authorizeExerciseRouteConsent(eq(dates), any(), any(), any(), any()) }
            val oracle = fixture.getValue("cases").jsonObject.getValue("$cohort/${mode.name}/$mask").jsonArray
            assertEquals(preview.files.size, oracle.size)
            for ((index, element) in oracle.withIndex()) {
                val expected = element.jsonObject
                val shown = preview.files[index]
                val original = uncoupled.files[index]
                fun value(key: String) = expected.getValue(key).jsonPrimitive.content
                assertEquals(value("format"), shown.format.name)
                assertEquals(value("relative_path"), shown.relativePath)
                assertEquals(value("payload"), sha(original.content.encodeToByteArray()))
                val prior = baseline[shown.relativePath]
                val raw = original.content.encodeToByteArray()
                val unreadable = destinationShape == ForegroundOwnedDocumentsProvider.Destination.UNREADABLE &&
                    shown.format == ExportFormat.JSON
                val expectedSha = when {
                    largeBaseline != null -> {
                        assertEquals(largeBaseline, prior?.decodeToString())
                        val expected = when {
                            mode == WriteMode.APPEND -> largeBaseline + "\n" + original.content
                            shown.format in setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES) ->
                                MarkdownMerger().merge(largeBaseline, original.content)
                            else -> original.content
                        }
                        sha(expected.encodeToByteArray())
                    }
                    unreadable || prior?.isEmpty() == true -> sha(if (mode == WriteMode.APPEND) byteArrayOf(10) + raw else raw)
                    prior == null -> value("payload")
                    else -> {
                        assertEquals(value("baseline"), sha(prior))
                        value("published")
                    }
                }
                val id = value("document_id")
                assertEquals(if (prior == null) "new-$id" else id, destination.outputDocumentIds[index])
                assertEquals(expectedSha, sha(shown.content.encodeToByteArray()))
            }
            if (destinationShape != null || largeBaseline != null) {
                val previewOpens = preview.files.mapNotNull { file ->
                    val id = ids[file.relativePath] ?: return@mapNotNull null
                    if (destinationShape == ForegroundOwnedDocumentsProvider.Destination.UNREADABLE &&
                        file.format == ExportFormat.JSON) "unreadable:$id" else "open:$id:r"
                }
                fun io(events: List<String>) = events.filter { !it.startsWith("query-") }
                assertEquals(previewOpens, io(previewEvents))
                val writes = buildList {
                    if (destinationShape == ForegroundOwnedDocumentsProvider.Destination.NEW_FOLDER) {
                        add("create:${ForegroundOwnedDocumentsProvider.HEALTH_ID}")
                    }
                    for (file in preview.files) {
                        val id = finalIds.getValue(file.relativePath)
                        add(when {
                            file.relativePath !in ids -> "create:$id"
                            "unreadable:$id" in previewOpens -> "unreadable:$id"
                            else -> "open:$id:r"
                        })
                        add("open:$id:wt")
                    }
                }
                assertEquals(previewOpens + writes, io(destination.events))
            }
            val unknownBaseline = destinationShape == ForegroundOwnedDocumentsProvider.Destination.UNREADABLE ||
                destinationShape == ForegroundOwnedDocumentsProvider.Destination.LOADING
            val numberOfComparisons = when (control) {
                Control.RECOVERED -> 0
                Control.UNMARKED_WRITE -> 2
                else -> if (unknownBaseline) 1 else 3
            }
            assertEquals(numberOfComparisons, captures.size)
            assertEquals(List(numberOfComparisons) {
                if (control == Control.HOST_FAILED) ForegroundV5DestinationComparison.Result.FAILED
                else ForegroundV5DestinationComparison.Result.MATCH
            }, results)
            if (generation != Generation.DISABLED) {
                val expected = when (generation) {
                    Generation.MATCH -> ForegroundV5DestinationComparison.Result.MATCH
                    Generation.HOST_FAILED -> ForegroundV5DestinationComparison.Result.FAILED
                    Generation.MISMATCH -> ForegroundV5DestinationComparison.Result.MISMATCH
                    Generation.DISABLED -> error("Generation is disabled")
                }
                assertEquals("generation cohort $cohort mode $mode mask $mask", List(numberOfComparisons) { expected }, generationResults)
            }
            if (recordEvidence) {
                assertEquals(V5DestinationObservation.entries.take(numberOfComparisons), evidence.map { it.observation })
                assertEquals(List(numberOfComparisons) { mode }, evidence.map { it.mode })
                val messages = ShadowLog.getLogsForTag(tag).drop(existingLogs).map { it.msg }
                assertEquals(evidence.map {
                    "profile=android_analytical_v5 candidate=typescript_destination " +
                        "observation=${it.observation.name} mode=${mode.name} " +
                        "generation=${it.generation.name} composition=${it.composition.name} latency=${it.latency.name}"
                }, messages)
            }
            for ((index, files) in captures.withIndex()) {
                assertEquals(formats.toList(), files.map { it.format })
                for ((fileIndex, entry) in files.withIndex()) {
                    val raw = uncoupled.files[fileIndex].content
                    val stored = preview.files[fileIndex]
                    assertEquals(raw, entry.payload)
                    assertEquals(if (index == 0) null else baseline[stored.relativePath]?.decodeToString(), entry.baseline)
                    assertEquals(if (index == 0) raw else stored.content, entry.nativeContent)
                }
            }
        } finally {
            scope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(storeRoot.deleteRecursively())
        }
    }

    private fun withGenerationOutcome(
        request: FrozenDailyAggregateExportRequest, plan: ExportArtifactPlan, generation: Generation,
    ): ExportArtifactPlan =
        if (generation == Generation.MISMATCH) dailyAggregatePlanFromContents(request,
            plan.items.map { it.content + byteArrayOf(10) }) else plan

    private val fixture by lazy {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-v5-existing-write-modes-native-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals("46d901498e09ae6ac48f2178cec20bf79947074f18167eff53fb81ab087dd5a8", sha(bytes))
        Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true)).jsonObject
    }

    private fun sha(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

}
