package com.healthmd.data.storage

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Actual foreground chain + native writer; no Health.md application bootstrap or real SAF tree. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundLocalTypeScriptShadowWriteTest {
    private fun writeCapture(path: Path, text: String) {
        Files.write(path, text.encodeToByteArray())
    }

    @Test fun nativeBaselineThenPackagedShadowKeepExactOwnedDestinationEffect(): Unit = runBlocking {
        assumeTrue("Explicit synthetic foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_LOCAL") == "1")
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        require(library != null && Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        val root = TypeScriptDailyShadowTestSupport.root()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val expected = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
            .single { it.text("media_type") == "application/json" }
        val expectedBytes = Base64.getDecoder().decode(expected.text("content_base64"))
        val settings = sample.settings().copy(exportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.OVERWRITE,
            includeGranularData = false,
            individualTracking = sample.settings().individualTracking.copy(globalEnabled = false),
            dailyNoteInjection = sample.settings().dailyNoteInjection.copy(enabled = false))
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertNull(settings.executionEnginePin)
        assertEquals("UTC", requireNotNull(settings.executionSleepCaptureContext).zoneId.id)
        val core = HealthMdCoreService()
        val capture = System.getenv("HEALTHMD_CAPTURE_FOREGROUND_LOCAL") == "1"
        val captureId = System.getenv("HEALTHMD_FOREGROUND_LOCAL_CAPTURE_ID") ?: "first"
        require(Regex("[a-z0-9][a-z0-9-]{0,31}").matches(captureId))
        val output = root.resolve(".pi/rn-migration/M2/foreground-local/capture").resolve(captureId)
        if (capture) {
            check(!Files.exists(output)) { "Retain previous synthetic foreground attempt" }
            Files.createDirectories(output)
            writeCapture(output.resolve("source-input.json"), buildJsonObject {
                put("capture_utf8", sample.text("capture_utf8"))
                put("original_settings_utf8", sample.text("settings_utf8"))
                put("child_settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
                put("calendar_timezone", "UTC"); put("profile", "android-frozen-v4")
                put("initial_target_base64", Base64.getEncoder().encodeToString(ForegroundOwnedDocumentsProvider.OLD_TARGET))
                put("initial_sentinel_base64", Base64.getEncoder().encodeToString(ForegroundOwnedDocumentsProvider.SENTINEL))
            }.toString())
        }

        suspend fun execute(candidateEnabled: Boolean): JsonObject {
            val controller = ForegroundOwnedDocumentsProvider.create()
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            try {
                val provider = controller.get()
                val originalId = provider.targetDocumentId()
                assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, provider.targetBytes())
                assertTrue(provider.targetBytes().size > expectedBytes.size)
                var captures = 0
                var nativeCalls = 0
                var rustCalls = 0
                var candidateCalls = 0
                var nativePlan: ExportArtifactPlan? = null
                var rustPlan: ExportArtifactPlan? = null
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                val health = mockk<HealthRepository>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    captures++
                    assertEquals(listOf(sample.data().date), arg<List<java.time.LocalDate>>(0))
                    assertFalse(arg<Boolean>(2)); assertEquals("UTC", arg<ZoneId>(3).id)
                    assertFalse(arg<ExportDetailSelection>(6).any)
                    listOf(sample.data())
                }
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
                val nativeBuilder = TypeScriptDailyShadowTestSupport.nativePlanner()
                val incumbentRust = HealthMdRustDailyAggregatePlanner(coreService = core,
                    zoneIdProvider = { ZoneId.of("UTC") })
                val candidate = NativeTypeScriptDailyShadowPlanner(
                    TypeScriptDailyShadowRegistryProvider { request -> core.getMetricRegistry(request.profile.coreProfile) },
                    TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) })
                val observer = if (candidateEnabled) ComparingTypeScriptDailyShadowObserver(
                    candidate = DailyAggregateTypeScriptCandidatePlanner { request ->
                        candidateCalls++
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, provider.targetBytes())
                        assertTrue(provider.outputModes.isEmpty())
                        candidate.plan(request)
                    }, evidenceSink = TypeScriptDailyShadowEvidenceSink { evidence += it }) else null
                val planner = AndroidDailyAggregateExportPlanner(
                    nativePlanner = DailyAggregateNativePlanBuilder { request ->
                        nativeCalls++
                        nativeBuilder.plan(request).also { nativePlan = it }
                    },
                    policyResolver = LocalExportEnginePolicyResolver { profile ->
                        ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile, ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
                    },
                    rustPlanner = DailyAggregateRustPlanner { request ->
                        rustCalls++
                        incumbentRust.plan(request).also { rustPlan = it.plan }
                    },
                    idSource = DailyAggregateExportIdSource { sample.ids() }, typeScriptShadowObserver = observer,
                )
                val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                    MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                    dailyAggregatePlanner = planner)
                val result = ExportOrchestrator(health, repository).exportDates(listOf(sample.data().date), settings)
                val actual = provider.targetBytes()
                val proof = buildJsonObject {
                    put("candidate_enabled", candidateEnabled); put("capture_count", captures)
                    put("native_plan_count", nativeCalls); put("rust_plan_count", rustCalls); put("candidate_count", candidateCalls)
                    put("success_count", result.successCount); put("total_count", result.totalCount)
                    put("was_cancelled", result.wasCancelled)
                    put("document_id_before", originalId); put("document_id_after", provider.targetDocumentId())
                    put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    put("output_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                    put("final_target_base64", Base64.getEncoder().encodeToString(actual))
                    put("final_target_bytes", actual.size); put("final_target_sha256", sha256Hex(actual))
                    put("final_sentinel_base64", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
                }
                if (capture) writeCapture(output.resolve(if (candidateEnabled) "candidate-proof.json" else "native-baseline-proof.json"), proof.toString())
                assertEquals(1, captures); assertEquals(1, nativeCalls); assertEquals(1, rustCalls)
                assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
                assertTrue(result.failedDateDetails.isEmpty()); assertFalse(result.wasCancelled)
                assertArrayEquals(expectedBytes, requireNotNull(nativePlan).items.single().content)
                assertTrue(ExportArtifactPlanComparator().compare(requireNotNull(nativePlan), requireNotNull(rustPlan)).matches)
                assertEquals(expected.text("artifact_id"), requireNotNull(nativePlan).items.single().artifactId)
                assertEquals(originalId, provider.targetDocumentId())
                assertArrayEquals(expectedBytes, actual)
                assertEquals(expected.text("byte_count").toInt(), actual.size)
                assertEquals(expected.text("sha256"), sha256Hex(actual))
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                assertEquals(listOf("wt"), provider.outputModes)
                assertEquals(listOf(originalId), provider.outputDocumentIds)
                if (candidateEnabled) {
                    assertEquals(1, candidateCalls)
                    val compared = evidence.single() as TypeScriptDailyShadowEvidence.Compared
                    assertTrue(compared.comparison.matches)
                    val host = hosts.single()
                    assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                    assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                } else { assertEquals(0, candidateCalls); assertTrue(evidence.isEmpty()); assertTrue(hosts.isEmpty()) }
                return proof
            } finally {
                for (host in hosts) if (host.isProcessAlive) host.close()
                controller.shutdown()
            }
        }
        // Native expected effect is captured first, independently of any TypeScript callback.
        val baseline = execute(false)
        val candidate = execute(true)
        for (key in listOf("document_id_before", "document_id_after", "output_modes", "output_document_ids",
                "provider_events", "final_target_base64", "final_target_bytes", "final_target_sha256", "final_sentinel_base64")) {
            assertEquals(baseline.getValue(key), candidate.getValue(key))
        }
    }
    @Test fun qualifiedForegroundFourFormatsKeepExactOwnedOverwritesWithBothMetadataSettings(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val default = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val metadataFixture = root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-metadata-disabled-native-capture-v1.json")
        val metadataBytes = Files.readAllBytes(metadataFixture)
        assertEquals(9124, metadataBytes.size)
        assertEquals("c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7", sha256Hex(metadataBytes))
        val metadataCase = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(metadataBytes))
            .jsonObject.getValue("cases").jsonArray.single().jsonObject
        val metadataDisabled = TypeScriptDailyShadowCapturedCase(metadataCase)
        assertEquals("steps-metadata-disabled", metadataDisabled.id)
        assertEquals(default.text("capture_utf8"), metadataDisabled.text("capture_utf8"))
        assertTrue(default.settings().includeMetadata)
        assertFalse(metadataDisabled.settings().includeMetadata)

        val core = HealthMdCoreService()
        for (sample in listOf(default, metadataDisabled)) {
            val baseline = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT)
            assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND))
            assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED))
        }
    }

    @Test fun twoDayForegroundNoDataKeepsIncumbentWritesAndSkipsCandidate(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val emptyDay = sample.data().date.plusDays(1)
        assertEquals(LocalDate.of(2026, 3, 16), emptyDay)
        val core = HealthMdCoreService()

        val singleDay = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND)
        val incumbent = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, emptyDay)
        val observed = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND, emptyDay)
        assertEquals(singleDay, incumbent)
        assertEquals(incumbent, observed)
    }

    private fun qualifiedFourFormatRoot(): Path {
        assumeTrue("Explicit synthetic four-format writer characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_FOUR_FORMAT") == "1")
        assertTrue("Run with the explicit debug frozen-v4 shadow build",
            QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        require(library != null && Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        return TypeScriptDailyShadowTestSupport.root()
    }

    private enum class FourFormatWriterMode { INCUMBENT, FOREGROUND, UNMARKED }

    private data class FourFormatWriterProgress(
        val current: Int,
        val total: Int,
        val date: String,
        val alreadyWrittenIds: List<String>,
    )

    private data class ForegroundWriteCheckpoint(
        val outputModes: List<String>,
        val outputBytes: Map<String, ByteArray>,
        val sentinelBytes: ByteArray,
    )

    private suspend fun fourFormatWriterCase(
        root: Path,
        core: HealthMdCoreService,
        sample: TypeScriptDailyShadowCapturedCase,
        mode: FourFormatWriterMode,
        emptyFollowingDay: LocalDate? = null,
    ): List<String> {
        val data = sample.data()
        val dates = listOfNotNull(data.date, emptyFollowingDay)
        val expected = sample.plan()
        val items = expected.getValue("items").jsonArray.map { it.jsonObject }
        val paths = items.map { it.text("relative_path") }
        assertEquals(listOf("health/2026-03-15.md", "health/2026-03-15-bases.md",
            "health/2026-03-15.json", "health/2026-03-15.csv"), paths)
        // This steps-only journey cannot enter exercise-route consent.
        val capturedSettings = sample.settings()
        val settings = capturedSettings.copy(
            dataTypes = capturedSettings.dataTypes.copy(workouts = false),
            executionSleepCaptureContext = null,
            executionSleepCaptureAuthorityIsFrozen = false,
        )
        val freshCapture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        assertNull(freshCapture.exportProfileID)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertEquals(WriteMode.OVERWRITE, settings.writeMode)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertNull(settings.executionEnginePin)

        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        try {
            val provider = controller.get()
            val beforeIds = provider.outputIdsByPath()
            assertEquals(paths.toSet(), beforeIds.keys)
            assertEquals(4, beforeIds.values.toSet().size)
            val beforeBytes = provider.outputBytesByPath()
            for (item in items) {
                val seed = beforeBytes.getValue(item.text("relative_path"))
                assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, seed)
                assertTrue(seed.size > item.text("byte_count").toInt())
            }
            var captures = 0
            var registryCalls = 0
            var candidateCreations = 0
            val nativeCaptures = mutableListOf<AndroidCaptureContext?>()
            val rustCaptures = mutableListOf<AndroidCaptureContext?>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val candidateRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val candidatePlans = mutableListOf<ExportArtifactPlan>()
            val checkpoints = mutableListOf<ForegroundWriteCheckpoint>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.resolveCaptureContext(any(), any()) } returns freshCapture
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(dates, arg<List<LocalDate>>(0))
                assertFalse(arg<Boolean>(2))
                assertEquals("UTC", arg<ZoneId>(3).id)
                assertFalse(arg<ExportDetailSelection>(6).any)
                listOfNotNull(data, emptyFollowingDay?.let { HealthData(it) })
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val nativeBuilder = TypeScriptDailyShadowTestSupport.nativePlanner()
            val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
                zoneIdProvider = { ZoneId.of("UTC") })
            val candidate = NativeTypeScriptDailyShadowPlanner(
                TypeScriptDailyShadowRegistryProvider { request ->
                    registryCalls++
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
            )
            val observer = QualifiedForegroundTypeScriptShadow.observer(
                enabled = mode != FourFormatWriterMode.INCUMBENT && QualifiedForegroundTypeScriptShadow.isQualifiedBuild(),
                candidate = {
                    candidateCreations++
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        checkpoints += ForegroundWriteCheckpoint(provider.outputModes.toList(),
                            provider.outputBytesByPath(), provider.sentinelBytes())
                        candidateRequests += request
                        candidate.plan(request).also { candidatePlans += it }
                    }
                }, evidence = TypeScriptDailyShadowEvidenceSink { evidence += it },
            )
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    nativeCaptures += request.captureContext
                    nativeBuilder.plan(request).also { nativePlans += it }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rustCaptures += request.captureContext
                    rustBuilder.plan(request).also { rustPlans += it.plan }
                },
                idSource = DailyAggregateExportIdSource { sample.ids() },
                typeScriptShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { day, operationSettings ->
                    planner.plan(day, operationSettings).also { selection ->
                        val planned = selection as LocalDailyAggregatePlanningResult.Planned
                        assertEquals(ExportEngineMode.shadow, planned.mode)
                        assertSame(nativePlans.single(), planned.plan)
                    }
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val progress = mutableListOf<FourFormatWriterProgress>()
            val onProgress: (Int, Int, String) -> Unit = { current, total, date ->
                progress += FourFormatWriterProgress(current, total, date, provider.outputDocumentIds.toList())
            }
            val result = if (mode == FourFormatWriterMode.UNMARKED) orchestrator.exportDates(dates, settings, onProgress)
                else withInteractiveRouteConsent { orchestrator.exportDates(dates, settings, onProgress) }

            assertEquals(emptyFollowingDay == null, result.isFullSuccess)
            assertEquals(emptyFollowingDay != null, result.isPartialSuccess)
            assertEquals(1, result.successCount)
            assertEquals(dates.size, result.totalCount)
            assertEquals(ExportTarget.DEVICE_FOLDER, result.target)
            assertEquals(listOfNotNull(emptyFollowingDay?.let { FailedDateDetail(it, ExportFailureReason.NO_HEALTH_DATA) }),
                result.failedDateDetails)
            assertFalse(result.wasCancelled)
            assertTrue(result.remainingDates.isEmpty())
            assertFalse(result.usesDurableFolderJournal)
            assertEquals(1, captures)
            coVerify(exactly = 1) { health.resolveCaptureContext(any(), any()) }
            coVerify(exactly = 0) { health.fetchHealthData(any()) }
            coVerify(exactly = 1) { preferences.getExportFolderUri() }
            val orderedOutputIds = paths.map { beforeIds.getValue(it) }
            assertEquals(dates.mapIndexed { index, date ->
                FourFormatWriterProgress(index + 1, dates.size, date.toString(),
                    if (index == 0) emptyList() else orderedOutputIds)
            }, progress)
            assertEquals(freshCapture, nativeCaptures.single())
            assertEquals(freshCapture, rustCaptures.single())
            TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans.single())
            TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans.single())
            assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single()).matches)

            val afterBytes = provider.outputBytesByPath()
            assertEquals(beforeIds, provider.outputIdsByPath())
            assertEquals(orderedOutputIds, provider.outputDocumentIds)
            assertEquals(List(4) { "wt" }, provider.outputModes)
            for (item in items) {
                val actual = afterBytes.getValue(item.text("relative_path"))
                assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), actual)
                assertEquals(item.text("byte_count").toInt(), actual.size)
                assertEquals(item.text("sha256"), sha256Hex(actual))
            }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
            if (mode == FourFormatWriterMode.FOREGROUND && emptyFollowingDay == null) {
                assertEquals(1, candidateCreations)
                val request = candidateRequests.single()
                assertEquals(data, request.data)
                assertEquals(sample.ids(), request.ids)
                assertEquals(settings.includeMetadata, request.includeMetadata)
                assertEquals(freshCapture.copy(exportProfileID = "android-frozen-v4"), request.captureContext)
                assertEquals(paths, request.formats.map(request::relativePath))
                val beforeWrite = checkpoints.single()
                assertTrue(beforeWrite.outputModes.isEmpty())
                assertEquals(beforeBytes.keys, beforeWrite.outputBytes.keys)
                for (path in paths) {
                    assertArrayEquals(beforeBytes.getValue(path), beforeWrite.outputBytes.getValue(path))
                }
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, beforeWrite.sentinelBytes)
                TypeScriptDailyShadowTestSupport.assertPlan(expected, candidatePlans.single())
                assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                assertEquals(1, registryCalls)
                val host = hosts.single()
                assertEquals(1, host.closeCalls)
                assertEquals(0, host.cancelCalls)
                assertFalse(host.isProcessAlive)
                assertEquals(0L, host.diagnosticBytes)
            } else {
                assertEquals(0, candidateCreations)
                assertTrue(candidateRequests.isEmpty())
                assertTrue(candidatePlans.isEmpty())
                assertTrue(checkpoints.isEmpty())
                assertTrue(evidence.isEmpty())
                assertEquals(0, registryCalls)
                assertTrue(hosts.isEmpty())
            }
            return provider.events.toList()
        } finally {
            for (host in hosts) if (host.isProcessAlive) host.close()
            controller.shutdown()
        }
    }

    @Test fun defaultLegacyObserverUsesAlreadyRenderedJsonWithoutChangingProviderEffect(): Unit = runBlocking {
        legacyCase("none")
        legacyCase("actual")
        legacyCase("noninteractive")
    }

    @Test fun legacyCandidateAndObserverFaultsStillWriteTheIncumbentExactlyOnce(): Unit = runBlocking {
        for (mode in listOf("candidate_failure", "raw_failure", "raw_cancel", "id_failure")) legacyCase(mode)
    }

    @Test fun legacyActualParentCancellationAndFatalPropagateBeforeAnyWrite(): Unit = runBlocking {
        val parent = kotlinx.coroutines.Job()
        try {
            kotlinx.coroutines.withContext(parent) { legacyCase("parent_cancel", writeExpected = false, cancelParent = { parent.cancel() }) }
            fail("Actual parent cancellation was swallowed")
        } catch (_: kotlinx.coroutines.CancellationException) { assertTrue(parent.isCancelled) }
        val fatal = object : VirtualMachineError("fixed synthetic fatal") { }
        try {
            legacyCase("fatal", writeExpected = false, fatal = fatal)
            fail("Fatal observer failure was swallowed")
        } catch (error: VirtualMachineError) { assertSame(fatal, error) }
    }

    private suspend fun legacyCase(
        mode: String,
        writeExpected: Boolean = true,
        cancelParent: () -> Unit = {},
        fatal: VirtualMachineError? = null,
    ) {
        assumeTrue("Explicit synthetic foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_LOCAL") == "1")
        assertEquals(ExportEngineMode.legacy,
            ProfileScopedLocalExportEnginePolicyResolver().resolve(AndroidExportProfile.android_frozen_v4).mode)
        val root = TypeScriptDailyShadowTestSupport.root()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val expected = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
            .single { it.text("media_type") == "application/json" }
        val expectedBytes = Base64.getDecoder().decode(expected.text("content_base64"))
        val settings = sample.settings().copy(exportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.OVERWRITE,
            dataTypes = sample.settings().dataTypes.copy(workouts = false),
            includeGranularData = false,
            individualTracking = sample.settings().individualTracking.copy(globalEnabled = false),
            dailyNoteInjection = sample.settings().dailyNoteInjection.copy(enabled = false))
        val controller = ForegroundOwnedDocumentsProvider.create()
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        var captures = 0
        var callbacks = 0
        var identities = 0
        var observedPlan: ExportArtifactPlan? = null
        var observedMode: ExportEngineMode? = null
        var beforeObserver: ByteArray? = null
        var writesAtObservation: List<String>? = null
        val jsonExporter = io.mockk.spyk(JsonExporter())
        try {
            val provider = controller.get()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(listOf(sample.data().date), arg<List<java.time.LocalDate>>(0))
                assertEquals("UTC", arg<ZoneId>(3).id); assertFalse(arg<Boolean>(2))
                assertFalse(arg<ExportDetailSelection>(6).any)
                listOf(sample.data())
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val comparator = ComparingTypeScriptDailyShadowObserver(
                candidate = DailyAggregateTypeScriptCandidatePlanner { request ->
                    if (mode == "candidate_failure") throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                    val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
                    require(library != null && Files.isRegularFile(Path.of(library))) { "Pinned native core required" }
                    System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
                    val core = HealthMdCoreService()
                    NativeTypeScriptDailyShadowPlanner(
                        TypeScriptDailyShadowRegistryProvider { core.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4) },
                        TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
                    ).plan(request)
                }, evidenceSink = TypeScriptDailyShadowEvidenceSink { evidence += it },
            )
            val observer = if (mode == "none") null else DailyAggregateTypeScriptShadowObserver { request, native ->
                callbacks++
                observedMode = request.mode
                observedPlan = native
                beforeObserver = provider.targetBytes()
                writesAtObservation = provider.outputModes.toList()
                when (mode) {
                    "raw_failure" -> throw IllegalStateException("fixed synthetic observer failure")
                    "raw_cancel" -> throw kotlinx.coroutines.CancellationException("fixed observer-only cancellation")
                    "parent_cancel" -> cancelParent()
                    "fatal" -> throw requireNotNull(fatal)
                    else -> comparator.observe(request, native)
                }
            }
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), jsonExporter, CsvExporter(), ObsidianBasesExporter(), preferences,
                // Deliberately omit dailyAggregatePlanner: exercise the actual default legacy resolver/planner.
                legacyForegroundShadowObserver = observer,
                legacyForegroundShadowIds = DailyAggregateExportIdSource {
                    identities++
                    if (mode == "id_failure") error("fixed synthetic evidence identity failure")
                    sample.ids()
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val dates = listOf(sample.data().date)
            val result = if (mode == "noninteractive") orchestrator.exportDates(dates, settings)
                else withInteractiveRouteConsent { orchestrator.exportDates(dates, settings) }
            if (writeExpected) {
                assertTrue(result.isFullSuccess); assertEquals(1, result.successCount)
                assertArrayEquals(expectedBytes, provider.targetBytes())
                assertEquals(expected.text("sha256"), sha256Hex(provider.targetBytes()))
                assertEquals(listOf("wt"), provider.outputModes)
                assertEquals(listOf(provider.targetDocumentId()), provider.outputDocumentIds)
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                assertEquals(1, captures)
                assertEquals(if (mode in setOf("none", "noninteractive")) 0 else 1, identities)
                assertEquals(if (mode in setOf("none", "noninteractive", "id_failure")) 0 else 1, callbacks)
                if (mode == "actual") {
                    assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                    val host = hosts.single()
                    assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                    assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                } else if (mode == "candidate_failure") {
                    assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                        (evidence.single() as TypeScriptDailyShadowEvidence.Failed).reason)
                    assertTrue(hosts.isEmpty())
                } else { assertTrue(evidence.isEmpty()); assertTrue(hosts.isEmpty()) }
            }
        } finally {
            try {
                if (mode !in setOf("none", "noninteractive", "id_failure")) {
                    assertEquals(ExportEngineMode.shadow, observedMode)
                    val item = requireNotNull(observedPlan).items.single()
                    assertArrayEquals(expectedBytes, item.content)
                    assertEquals(expected.text("artifact_id"), item.artifactId)
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, beforeObserver)
                    assertEquals(emptyList<String>(), writesAtObservation)
                }
                if (!writeExpected) {
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, controller.get().targetBytes())
                    assertTrue(controller.get().outputModes.isEmpty())
                }
                io.mockk.verify(exactly = 1) { jsonExporter.export(any(), any(), any(), any(), any()) }
            } finally {
                for (host in hosts) if (host.isProcessAlive) host.close()
                controller.shutdown()
            }
        }
    }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
