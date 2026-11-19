package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import android.os.UserManager
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.test.core.app.ApplicationProvider
import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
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
    @Test fun ordinaryForegroundAppendKeepsExistingDocumentAndLegacyWriterBytes(): Unit = runBlocking {
        assumeTrue("Explicit synthetic ordinary foreground APPEND characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_APPEND") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_APPEND_OUTPUT")))
        require(Files.isDirectory(parent) && Files.list(parent).use { !it.findAny().isPresent })
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val frozen = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
            .single { it.text("media_type") == "application/json" }
        val expectedRaw = Base64.getDecoder().decode(frozen.text("content_base64"))
        val settings = sample.settings().copy(exportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.APPEND,
            includeGranularData = false,
            individualTracking = sample.settings().individualTracking.copy(globalEnabled = false),
            dailyNoteInjection = sample.settings().dailyNoteInjection.copy(enabled = false))
        assertNull(settings.executionEnginePin)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings))
        Files.write(parent.resolve("source-input.json"), buildJsonObject {
            put("capture_utf8", sample.text("capture_utf8"))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("canonical_json_artifact", frozen)
            put("initial_body_base64", Base64.getEncoder().encodeToString(ForegroundOwnedDocumentsProvider.OLD_TARGET))
        }.toString().encodeToByteArray(), CREATE_NEW)
        val controller = ForegroundOwnedDocumentsProvider.create()
        var captures = 0
        var selections = 0
        var nativePlans = 0
        var rustPlans = 0
        var identities = 0
        var callbacks = 0
        var renderCalls = 0
        var rendered: String? = null
        try {
            val provider = controller.get()
            val beforeId = provider.targetDocumentId()
            val before = provider.targetBytes()
            assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, before)
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(listOf(sample.data().date), arg<List<LocalDate>>(0))
                assertEquals("UTC", arg<ZoneId>(3).id)
                assertFalse(arg<Boolean>(2))
                assertFalse(arg<ExportDetailSelection>(6).any)
                listOf(sample.data())
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val jsonExporter = io.mockk.spyk(JsonExporter())
            every { jsonExporter.export(any(), any(), any(), any(), any()) } answers {
                renderCalls++
                val actual: String = callOriginal()
                rendered = actual
                Files.write(parent.resolve("native-rendered.json"), actual.encodeToByteArray(), CREATE_NEW)
                actual
            }
            val actualPlanner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { nativePlans++; error("APPEND must remain legacy-owned") },
                rustPlanner = DailyAggregateRustPlanner { rustPlans++; error("APPEND must not render with Rust planner") },
                idSource = DailyAggregateExportIdSource { identities++; error("APPEND must not allocate planning identity") },
                typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                    callbacks++; error("APPEND must not invoke aggregate TypeScript observer")
                },
            )
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), jsonExporter, CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, accepted ->
                    selections++
                    assertEquals(sample.data(), data)
                    assertEquals(WriteMode.APPEND, accepted.writeMode)
                    actualPlanner.plan(data, accepted).also { assertSame(LocalDailyAggregatePlanningResult.Legacy, it) }
                },
                legacyForegroundShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                    callbacks++; error("Legacy foreground JSON observer must refuse APPEND")
                },
                legacyForegroundShadowIds = DailyAggregateExportIdSource { identities++; error("APPEND must not allocate shadow identity") },
            )
            val result = withInteractiveRouteConsent {
                ExportOrchestrator(health, repository).exportDates(listOf(sample.data().date), settings)
            }
            val after = provider.targetBytes()
            Files.write(parent.resolve("written-document.bin"), after, CREATE_NEW)
            Files.write(parent.resolve("observation.json"), buildJsonObject {
                put("capture_count", captures); put("planner_selections", selections); put("json_render_count", renderCalls)
                put("native_plan_count", nativePlans); put("rust_plan_count", rustPlans)
                put("shadow_id_count", identities); put("observer_count", callbacks)
                put("success_count", result.successCount); put("total_count", result.totalCount)
                put("document_id_before", beforeId); put("document_id_after", provider.targetDocumentId())
                put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                put("written_byte_count", after.size); put("written_sha256", sha256Hex(after))
                put("sentinel_base64", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
            }.toString().encodeToByteArray(), CREATE_NEW)
            assertTrue(result.isFullSuccess)
            assertFalse(result.wasCancelled)
            assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
            assertEquals(listOf(1, 1, 1), listOf(captures, selections, renderCalls))
            assertEquals(listOf(0, 0, 0, 0), listOf(nativePlans, rustPlans, identities, callbacks))
            assertArrayEquals(expectedRaw, checkNotNull(rendered).encodeToByteArray())
            // Exact deployed FileExportManager rule, not a valid merged JSON document claim:
            // read entire existing text, append ONE extra LF and this unchanged new JSON text, then truncate-write.
            assertArrayEquals(before + byteArrayOf(10) + expectedRaw, after)
            assertEquals(beforeId, provider.targetDocumentId())
            assertEquals(listOf("wt"), provider.outputModes)
            assertEquals(listOf(beforeId), provider.outputDocumentIds)
            assertEquals(listOf("open:$beforeId:r", "open:$beforeId:wt"), provider.events.filter { it.startsWith("open:") })
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
        } catch (error: Throwable) {
            Files.write(parent.resolve("failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
            throw error
        } finally {
            controller.shutdown()
        }
    }

    @Test fun qualifiedFreshSingleDayAppendComparesOnlyNewPayloadBeforeExistingDocumentRead(): Unit = runBlocking {
        appendShadowOwnerCase("marked")
    }

    @Test fun unmarkedAndTwoDayAppendStayNativeWithoutAllocatingShadow(): Unit = runBlocking {
        appendShadowOwnerCase("unmarked")
        appendShadowOwnerCase("two-days")
    }

    @Test fun freshAppendAdmissionRefusesPinnedStagedAndNondefaultSettings(): Unit = runBlocking {
        assumeTrue(System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_APPEND_SHADOW") == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val sample = TypeScriptDailyShadowTestSupport.cases(TypeScriptDailyShadowTestSupport.root()).single { it.id == "steps-only" }
        val settings = sample.settings().copy(exportFormat = ExportFormat.JSON,
            exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.APPEND)
        val pin = testPin(ExportEngineMode.shadow)
        assertTrue(ExportEnginePinCodec.isStructurallyValid(pin))
        withInteractiveRouteConsent {
            QualifiedForegroundTypeScriptShadow.withOwnerDay(sample.data().date, freshSingleDay = true) {
                assertTrue(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(sample.data(), settings))
                val refused = listOf(
                    settings.copy(exportFormat = ExportFormat.MARKDOWN),
                    settings.copy(executionEnginePin = pin),
                    settings.copy(executionEngineAuthorityIsFrozen = true),
                    settings.copy(filenameFormat = "journal-{date}"),
                    settings.copy(includeMetadata = false),
                    settings.copy(includeGranularData = true),
                    settings.copy(metricSelection = MetricSelectionState(emptySet())),
                    settings.copy(executionSleepCaptureContext = checkNotNull(settings.executionSleepCaptureContext).copy(zoneId = ZoneId.of("Europe/Berlin"))),
                )
                refused.forEach { assertFalse(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(sample.data(), it)) }
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(
                    sample.data().copy(activity = sample.data().activity.copy(steps = 1235)), settings))
            }
            QualifiedForegroundTypeScriptShadow.withOwnerDay(sample.data().date) {
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(sample.data(), settings))
            }
        }
    }

    @Test fun openedAppendHostFailurePreservesTheExactNativeAppendEffect(): Unit = runBlocking {
        appendShadowOwnerCase("opened-failure")
    }

    @Test fun actualAppendOperationParentCancellationClosesOpenedHostWithoutDocumentOpen(): Unit = runBlocking {
        appendShadowOwnerCase("parent-cancel")
    }

    @Test fun preloadedCaptureAppendStaysNativeWithoutFreshOwnerAdmission(): Unit = runBlocking {
        appendShadowOwnerCase("preloaded-owner")
    }

    private suspend fun appendShadowOwnerCase(route: String) {
        assumeTrue("Explicit synthetic ordinary foreground APPEND characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_APPEND_SHADOW") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val outputRoot = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_APPEND_SHADOW_OUTPUT")))
        require(Files.isDirectory(outputRoot))
        val parent = Files.createDirectory(outputRoot.resolve(route))
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val frozen = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
            .single { it.text("media_type") == "application/json" }
        val expectedRaw = Base64.getDecoder().decode(frozen.text("content_base64"))
        val freshCapture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = sample.settings().copy(exportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.APPEND,
            executionSleepCaptureContext = if (route == "preloaded-owner") sample.settings().executionSleepCaptureContext else null,
            executionSleepCaptureAuthorityIsFrozen = route == "preloaded-owner",
            includeGranularData = false,
            individualTracking = sample.settings().individualTracking.copy(globalEnabled = false),
            dailyNoteInjection = sample.settings().dailyNoteInjection.copy(enabled = false))
        assertNull(settings.executionEnginePin)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings))
        Files.write(parent.resolve("source-input.json"), buildJsonObject {
            put("capture_utf8", sample.text("capture_utf8"))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("initial_sleep_context_present", settings.executionSleepCaptureContext != null)
            put("initial_sleep_capture_frozen", settings.executionSleepCaptureAuthorityIsFrozen)
            put("canonical_json_artifact", frozen)
            put("initial_body_base64", Base64.getEncoder().encodeToString(ForegroundOwnedDocumentsProvider.OLD_TARGET))
        }.toString().encodeToByteArray(), CREATE_NEW)
        val controller = ForegroundOwnedDocumentsProvider.create()
        var resolveReads = 0
        var captures = 0
        var selections = 0
        var nativePlans = 0
        var rustPlans = 0
        var identities = 0
        var callbacks = 0
        var renderCalls = 0
        var rendered: String? = null
        val dates = if (route == "two-days") listOf(sample.data().date, sample.data().date.plusDays(1)) else listOf(sample.data().date)
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val frames = mutableListOf<JsonObject>()
        var candidates = 0
        var registryReads = 0
        var comparedPlan: ExportArtifactPlan? = null
        val blockedHost = CompletableDeferred<Unit>()
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(property)
        try {
            val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
            require(Files.isRegularFile(library))
            System.setProperty(property, library.toString())
            val provider = controller.get()
            val beforeId = provider.targetDocumentId()
            val before = provider.targetBytes()
            assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, before)
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.resolveCaptureContext(any(), any()) } coAnswers {
                resolveReads++
                freshCapture
            }
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(if (route == "preloaded-owner") 0 else 1, resolveReads)
                assertEquals(dates, arg<List<LocalDate>>(0))
                assertEquals("UTC", arg<ZoneId>(3).id)
                assertFalse(arg<Boolean>(2))
                assertFalse(arg<ExportDetailSelection>(6).any)
                listOf(sample.data())
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val jsonExporter = io.mockk.spyk(JsonExporter())
            every { jsonExporter.export(any(), any(), any(), any(), any()) } answers {
                renderCalls++
                val actual: String = callOriginal()
                rendered = actual
                Files.write(parent.resolve("native-rendered.json"), actual.encodeToByteArray(), CREATE_NEW)
                actual
            }
            val actualPlanner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { nativePlans++; error("APPEND must remain legacy-owned") },
                rustPlanner = DailyAggregateRustPlanner { rustPlans++; error("APPEND must not render with Rust planner") },
                idSource = DailyAggregateExportIdSource { identities++; error("APPEND must not allocate planning identity") },
                typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                    callbacks++; error("APPEND must not invoke aggregate TypeScript observer")
                },
            )
            val qualified = checkNotNull(QualifiedForegroundTypeScriptShadow.appendObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertArrayEquals(before, provider.targetBytes())
                    assertTrue(provider.outputModes.isEmpty())
                    assertTrue(provider.events.none { it.startsWith("open:") })
                    val core = HealthMdCoreService()
                    val planner = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = { request ->
                            registryReads++
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = {
                            val process = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                            object : TypeScriptDailyShadowHostClient {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val ordinal = frames.size
                                    Files.write(parent.resolve("host-control-$ordinal.json"), controlJSON.encodeToByteArray(), CREATE_NEW)
                                    Files.write(parent.resolve("host-chunk-$ordinal.txt"), chunkBase64.encodeToByteArray(), CREATE_NEW)
                                    val response = process.execute(controlJSON, chunkBase64)
                                    Files.write(parent.resolve("host-response-$ordinal.json"), response.encodeToByteArray(), CREATE_NEW)
                                    frames += buildJsonObject {
                                        put("control_utf8", controlJSON); put("chunk_base64", chunkBase64); put("response_utf8", response)
                                    }
                                    if (Json.parseToJsonElement(controlJSON).jsonObject.text("op") == "beginInput" &&
                                        route in setOf("opened-failure", "parent-cancel")) {
                                        assertTrue(Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean)
                                        if (route == "parent-cancel") {
                                            blockedHost.complete(Unit)
                                            CountDownLatch(1).await()
                                            error("Parent cancellation barrier unexpectedly returned")
                                        }
                                        throw IllegalStateException("fixed synthetic failure after opened APPEND host")
                                    }
                                    return response
                                }
                                override fun close() = process.close()
                                override fun cancel() = process.cancel()
                            }
                        },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(sample.data(), request.data)
                        assertEquals(sample.ids(), request.ids)
                        assertEquals(listOf(ExportFormat.JSON), request.formats)
                        planner.planAppend(request).also { comparedPlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), jsonExporter, CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, accepted ->
                    selections++
                    assertEquals(sample.data(), data)
                    assertEquals(WriteMode.APPEND, accepted.writeMode)
                    assertEquals(ExportFormat.JSON, accepted.exportFormat)
                    assertTrue(accepted.executionSleepCaptureAuthorityIsFrozen)
                    assertEquals(if (route == "preloaded-owner") sample.settings().executionSleepCaptureContext else freshCapture,
                        accepted.executionSleepCaptureContext)
                    actualPlanner.plan(data, accepted).also { assertSame(LocalDailyAggregatePlanningResult.Legacy, it) }
                },
                legacyForegroundAppendShadowObserver = DailyAggregateTypeScriptShadowObserver { request, native ->
                    callbacks++
                    assertArrayEquals(before, provider.targetBytes())
                    assertTrue(provider.outputModes.isEmpty())
                    qualified.observe(request, native)
                },
                legacyForegroundShadowIds = DailyAggregateExportIdSource { identities++; sample.ids() },
            )
            val orchestrator = ExportOrchestrator(health, repository)
            if (route == "parent-cancel") {
                coroutineScope {
                    val call = async(Dispatchers.Default) {
                        withInteractiveRouteConsent { orchestrator.exportDates(dates, settings) }
                    }
                    withTimeout(10_000) { blockedHost.await() }
                    assertTrue(call.isActive)
                    call.cancel(CancellationException("fixed synthetic owning APPEND operation cancellation"))
                    try {
                        withTimeout(10_000) { call.await() }
                        fail("Owning APPEND parent cancellation was swallowed")
                    } catch (_: CancellationException) {
                        assertTrue(call.isCancelled)
                        assertTrue(call.isCompleted)
                    }
                }
                val after = provider.targetBytes()
                Files.write(parent.resolve("cancelled-document.bin"), after, CREATE_NEW)
                Files.write(parent.resolve("cancelled-append-trace.json"), buildJsonObject {
                    put("frames", JsonArray(frames)); put("packet_count", frames.size)
                    put("resolve_context_reads", resolveReads); put("captures", captures); put("selections", selections); put("renders", renderCalls)
                    put("shadow_ids", identities); put("callbacks", callbacks); put("candidates", candidates)
                    put("registry_reads", registryReads)
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                    put("written_byte_count", after.size); put("written_sha256", sha256Hex(after))
                }.toString().encodeToByteArray(), CREATE_NEW)
                assertEquals(1, resolveReads)
                coVerify(exactly = 1) { health.resolveCaptureContext(any(), any()) }
                assertEquals(listOf(1, 1, 1, 1, 1, 1, 1),
                    listOf(captures, selections, renderCalls, identities, callbacks, candidates, registryReads))
                assertEquals(listOf(0, 0), listOf(nativePlans, rustPlans))
                assertArrayEquals(expectedRaw, checkNotNull(rendered).encodeToByteArray())
                assertArrayEquals(before, after)
                assertEquals(beforeId, provider.targetDocumentId())
                assertTrue(provider.outputModes.isEmpty())
                assertTrue(provider.events.none { it.startsWith("open:") })
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                assertNull(comparedPlan); assertTrue(evidence.isEmpty())
                val host = hosts.single()
                assertEquals(1, host.cancelCalls); assertEquals(1, host.closeCalls)
                assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                assertEquals(listOf("open", "beginInput"), frames.map {
                    Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op")
                })
                return
            }
            val result = if (route == "unmarked") orchestrator.exportDates(dates, settings)
                else withInteractiveRouteConsent { orchestrator.exportDates(dates, settings) }
            val after = provider.targetBytes()
            Files.write(parent.resolve("written-document.bin"), after, CREATE_NEW)
            Files.write(parent.resolve("observation.json"), buildJsonObject {
                put("resolve_context_reads", resolveReads); put("capture_count", captures); put("planner_selections", selections); put("json_render_count", renderCalls)
                put("native_plan_count", nativePlans); put("rust_plan_count", rustPlans)
                put("shadow_id_count", identities); put("observer_count", callbacks)
                put("success_count", result.successCount); put("total_count", result.totalCount)
                put("document_id_before", beforeId); put("document_id_after", provider.targetDocumentId())
                put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                put("written_byte_count", after.size); put("written_sha256", sha256Hex(after))
                put("sentinel_base64", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
            }.toString().encodeToByteArray(), CREATE_NEW)
            if (route == "two-days") {
                assertEquals(listOf(FailedDateDetail(dates.last(), ExportFailureReason.NO_HEALTH_DATA)), result.failedDateDetails)
            } else assertTrue(result.isFullSuccess)
            assertFalse(result.wasCancelled)
            assertEquals(1, result.successCount); assertEquals(dates.size, result.totalCount)
            val expectedResolveReads = if (route == "preloaded-owner") 0 else 1
            assertEquals(expectedResolveReads, resolveReads)
            coVerify(exactly = expectedResolveReads) { health.resolveCaptureContext(any(), any()) }
            assertEquals(listOf(1, 1, 1), listOf(captures, selections, renderCalls))
            assertEquals(listOf(0, 0), listOf(nativePlans, rustPlans))
            val expectedComparisons = if (route in setOf("marked", "opened-failure")) 1 else 0
            assertEquals(List(4) { expectedComparisons }, listOf(identities, callbacks, candidates, registryReads))
            if (route == "marked") {
                val item = checkNotNull(comparedPlan).items.single()
                assertEquals(ExportArtifactWriteMode.append, item.writeMode)
                assertEquals(frozen.text("relative_path"), item.relativePath)
                assertEquals(frozen.text("media_type"), item.mediaType)
                assertArrayEquals(expectedRaw, item.content)
                assertEquals(frozen.text("sha256"), item.sha256)
                assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                val host = hosts.single()
                assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                Files.write(parent.resolve("accepted-append-trace.json"), buildJsonObject {
                    put("frames", JsonArray(frames)); put("packet_count", frames.size)
                    put("plan", oraclePlanJson(checkNotNull(comparedPlan)))
                    put("uploads", JsonArray(host.uploads.mapIndexed { index, (kind, bytes) -> buildJsonObject {
                        put("ordinal", index); put("kind", kind); put("utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                    } }))
                }.toString().encodeToByteArray(), CREATE_NEW)
            } else if (route == "opened-failure") {
                assertNull(comparedPlan)
                val failure = evidence.single() as TypeScriptDailyShadowEvidence.Failed
                assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE, failure.reason)
                val host = hosts.single()
                assertEquals(1, host.cancelCalls); assertEquals(1, host.closeCalls)
                assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                assertEquals(listOf("open", "beginInput"), frames.map {
                    Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op")
                })
                Files.write(parent.resolve("failed-append-trace.json"), buildJsonObject {
                    put("frames", JsonArray(frames)); put("packet_count", frames.size)
                }.toString().encodeToByteArray(), CREATE_NEW)
            } else {
                assertNull(comparedPlan); assertTrue(evidence.isEmpty()); assertTrue(hosts.isEmpty()); assertTrue(frames.isEmpty())
            }
            assertArrayEquals(expectedRaw, checkNotNull(rendered).encodeToByteArray())
            // Exact deployed FileExportManager rule, not a valid merged JSON document claim:
            // read entire existing text, append ONE extra LF and this unchanged new JSON text, then truncate-write.
            assertArrayEquals(before + byteArrayOf(10) + expectedRaw, after)
            assertEquals(beforeId, provider.targetDocumentId())
            assertEquals(listOf("wt"), provider.outputModes)
            assertEquals(listOf(beforeId), provider.outputDocumentIds)
            assertEquals(listOf("open:$beforeId:r", "open:$beforeId:wt"), provider.events.filter { it.startsWith("open:") })
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
        } catch (error: Throwable) {
            Files.write(parent.resolve("failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
            throw error
        } finally {
            hosts.forEach { if (it.isProcessAlive) it.close() }
            controller.shutdown()
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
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

    @Test fun qualifiedForegroundMarkdownOnlyComparesBeforeExactOwnedOverwrite(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        assertEquals("28e19ad2595abefa5cf5d36a551f24d79303127048d3c7172913ff2a04b2d5e9",
            sha256Hex(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val output = System.getenv("HEALTHMD_FOREGROUND_MARKDOWN_SHADOW_TRIAL")?.let { trial ->
            require(trial.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
            val runs = root.resolve(".pi/rn-migration/M2/android-v4-next-required/shadow-owner-stage/raw-runs")
            Files.createDirectories(runs)
            Files.createDirectory(runs.resolve(trial))
        }
        val core = HealthMdCoreService()
        val baseline = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, markdownOnly = true)
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND,
            markdownOnly = true, nativeMarkdownCapture = output))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED, markdownOnly = true))
        val stepsOnly = MetricSelectionState(enabledMetrics = setOf("steps"))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.REFUSED,
            markdownOnly = true, metricSelectionOverride = stepsOnly))
    }

    @Test fun qualifiedForegroundCustomDateKeyComparesBeforeExactOwnedOverwrites(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val output = System.getenv("HEALTHMD_FOREGROUND_CUSTOM_DATE_KEY_SHADOW_TRIAL")?.let { trial ->
            require(trial.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
            val runs = root.resolve(".pi/rn-migration/M2/android-v4-customization-next/shadow-stage/raw-runs")
            Files.createDirectories(runs)
            Files.createDirectory(runs.resolve(trial))
        }
        val core = HealthMdCoreService()
        val baseline = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT)
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND,
            customDateKeyDay = true, nativeDateKeyCapture = output))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED,
            customDateKeyDay = true))
        val stepsOnly = MetricSelectionState(enabledMetrics = setOf("steps"))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.REFUSED,
            customDateKeyDay = true, metricSelectionOverride = stepsOnly))
    }

    @Test fun savedJournalFilenameKeepsNativeBytesAndOwnedDocumentCustody(): Unit = runBlocking {
        val trial = System.getenv("HEALTHMD_FOREGROUND_JOURNAL_FILENAME_TRIAL")
        assumeTrue("Explicit synthetic journal filename characterization only", trial != null)
        require(requireNotNull(trial).matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
        val root = qualifiedFourFormatRoot()
        val runs = root.resolve(".pi/rn-migration/M2/android-v4-foreground-filename-next/raw-runs")
        Files.createDirectories(runs)
        journalFilenameOwner(root, Files.createDirectory(runs.resolve(trial)), JournalFilenameMode.INCUMBENT)
    }

    @Test fun qualifiedForegroundJournalFilenameComparesBeforeTheSameOwnedOverwrites(): Unit = runBlocking {
        val trial = System.getenv("HEALTHMD_FOREGROUND_JOURNAL_FILENAME_SHADOW_TRIAL")
        assumeTrue("Explicit synthetic journal filename shadow only", trial != null)
        require(requireNotNull(trial).matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
        val root = qualifiedFourFormatRoot()
        val runs = root.resolve(".pi/rn-migration/M2/android-v4-foreground-filename-next/shadow-stage/raw-runs")
        Files.createDirectories(runs)
        val output = Files.createDirectory(runs.resolve(trial))
        for (mode in JournalFilenameMode.entries) {
            journalFilenameOwner(root, Files.createDirectory(output.resolve(mode.name.lowercase())), mode)
        }
    }

    private enum class JournalFilenameMode { INCUMBENT, OBSERVED, UNMARKED, LOOKALIKE, PINNED }

    private suspend fun journalFilenameOwner(root: Path, output: Path, mode: JournalFilenameMode) {
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        assertEquals("28e19ad2595abefa5cf5d36a551f24d79303127048d3c7172913ff2a04b2d5e9",
            sha256Hex(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val expected = sample.plan()
        val expectedItems = expected.getValue("items").jsonArray.map { it.jsonObject }
        val originalPaths = expectedItems.map { it.text("relative_path") }
        val customPaths = listOf("health/journal-2026-03-15.md", "health/journal-2026-03-15-bases.md",
            "health/journal-2026-03-15.json", "health/journal-2026-03-15.csv")
        val day = sample.data().date
        val zone = ZoneId.of("UTC")
        val capture = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS)
        val defaultSettings = sample.settings().copy(
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true),
            executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false,
        )
        val filename = if (mode == JournalFilenameMode.LOOKALIKE) "journal-$day" else "journal-{date}"
        val requested = defaultSettings.copy(filenameFormat = filename)
        val context = ApplicationProvider.getApplicationContext<Context>()
        val settingsRoot = Files.createTempDirectory("healthmd-foreground-filename-settings-")
        val settingsScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val previousZone = TimeZone.getDefault()
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true, journalNames = true)
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone(zone.id))
            val prefs = PreferenceDataStoreFactory.create(scope = settingsScope) {
                settingsRoot.resolve("export.preferences_pb").toFile()
            }
            val settings = SettingsRepositoryImpl(prefs, context)
            settings.updateExportSettings(requested)
            settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            val restored = SettingsRepositoryImpl(prefs, context).getExportSettings()
            assertEquals(requested, restored)
            assertEquals(defaultSettings, restored.copy(filenameFormat = ExportSettings.DEFAULT_FILENAME_FORMAT))
            assertEquals(ExportTarget.DEVICE_FOLDER, restored.exportTarget)
            assertEquals(WriteMode.OVERWRITE, restored.writeMode)
            assertFalse(restored.executionEngineAuthorityIsFrozen)
            assertFalse(restored.executionSleepCaptureAuthorityIsFrozen)
            assertNull(restored.executionEnginePin)
            assertNull(restored.executionSleepCaptureContext)
            assertEquals(customPaths, restored.selectedExportFormats.sortedBy(ExportFormat::ordinal)
                .map { restored.aggregateRelativePath(day, it) })

            val provider = controller.get()
            val beforeIds = provider.outputIdsByPath()
            val beforeBodies = provider.outputBytesByPath()
            assertEquals((originalPaths + customPaths).toSet(), beforeIds.keys)
            assertEquals(8, beforeIds.values.toSet().size)
            assertTrue(provider.outputModes.isEmpty())
            beforeBodies.values.forEach { assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, it) }

            val aggregate = mockk<AggregationResult>()
            every { aggregate[StepsRecord.COUNT_TOTAL] } returns 1_234L
            val sdk = mockk<HealthConnectClient>()
            val features = mockk<HealthConnectFeatures>()
            every { sdk.features } returns features
            every { features.getFeatureStatus(any()) } returns HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
            coEvery { sdk.aggregate(any<AggregateRequest>()) } coAnswers {
                assertTrue(provider.outputModes.isEmpty())
                val request = firstArg<AggregateRequest>()
                fun field(name: String) = AggregateRequest::class.java.getDeclaredField(name).let {
                    it.isAccessible = true
                    requireNotNull(it.get(request))
                }
                assertEquals(setOf(StepsRecord.COUNT_TOTAL), field("metrics"))
                val timeRange = field("timeRangeFilter") as TimeRangeFilter
                assertEquals(day.atStartOfDay(zone).toInstant(), timeRange.startTime)
                assertEquals(day.plusDays(1).atStartOfDay(zone).toInstant(), timeRange.endTime)
                aggregate
            }
            coEvery { sdk.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
            coEvery { sdk.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } returns
                ReadRecordsResponse(emptyList(), null)
            val sdkContext = mockk<Context>()
            val user = mockk<UserManager>()
            every { sdkContext.getSystemService(Context.USER_SERVICE) } returns user
            every { user.isUserUnlocked } returns true
            val health = HealthRepositoryImpl(HealthProviderRegistry(
                HealthConnectDataProvider(HealthConnectManager(sdkContext, sdk))), settings)

            val core = HealthMdCoreService()
            val expectedPin = if (mode == JournalFilenameMode.PINNED) {
                val profile = AndroidExportProfile.android_frozen_v4
                ExportEnginePin.create(ExportEngineMode.shadow, profile, zone.id, core.checkReadiness(),
                    core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
            } else {
                null
            }
            val operationSettings = if (expectedPin != null) {
                restored.copy(executionEnginePin = expectedPin, executionEngineAuthorityIsFrozen = true)
            } else {
                restored
            }
            val recordedRenderInputs = mutableListOf<ExportRenderInput>()
            val engine = io.mockk.spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                recordedRenderInputs += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val incumbentNative = TypeScriptDailyShadowTestSupport.nativePlanner()
            val incumbentRust = HealthMdRustDailyAggregatePlanner(core, rustEngine = engine,
                zoneIdProvider = { error("Native filename owner must use its captured UTC clock") })
            val nativeRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<DailyAggregateRustPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            var candidateFactories = 0
            var registryReads = 0
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidatePlan: ExportArtifactPlan? = null
            val foregroundGuard = QualifiedForegroundTypeScriptShadow.observer(
                enabled = mode != JournalFilenameMode.INCUMBENT,
                candidate = {
                    candidateFactories++
                    assertEquals(JournalFilenameMode.OBSERVED, mode)
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = { request ->
                            registryReads++
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertTrue(request.usesVerifiedJournalFilename)
                        assertNull(request.suppliedPin)
                        assertSame(nativeRequests.single().data, request.data)
                        assertEquals(capture.copy(exportProfileID = AndroidExportProfile.android_frozen_v4.publicProfileId),
                            request.captureContext)
                        assertEquals(sample.ids(), request.ids)
                        assertEquals(customPaths, request.formats.map(request::relativePath))
                        assertTrue(provider.outputModes.isEmpty())
                        assertEquals(beforeIds, provider.outputIdsByPath())
                        provider.outputBytesByPath().values.forEach {
                            assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, it)
                        }
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                        assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single().plan).matches)
                        candidate.plan(request).also {
                            assertTrue(provider.outputModes.isEmpty())
                            candidatePlan = it
                        }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            )
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertTrue(provider.outputModes.isEmpty())
                    nativeRequests += request
                    incumbentNative.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    assertTrue(provider.outputModes.isEmpty())
                    assertSame(nativeRequests.single(), request)
                    incumbentRust.plan(request).also(rustPlans::add)
                },
                idSource = DailyAggregateExportIdSource { sample.ids() },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                typeScriptShadowObserver = foregroundGuard,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), settings,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { capturedDay, execution ->
                    val result = planner.plan(capturedDay, execution)
                    assertTrue(result is LocalDailyAggregatePlanningResult.Planned)
                    result as LocalDailyAggregatePlanningResult.Planned
                    assertEquals(ExportEngineMode.shadow, result.mode)
                    assertSame(nativePlans.single(), result.plan)
                    result
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val result = if (mode == JournalFilenameMode.UNMARKED) {
                orchestrator.exportDates(listOf(day), operationSettings)
            } else {
                withInteractiveRouteConsent { orchestrator.exportDates(listOf(day), operationSettings) }
            }
            val afterBodies = provider.outputBytesByPath()
            val retained = buildJsonObject {
                put("source_settings_utf8", sample.text("settings_utf8"))
                put("default_owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), defaultSettings))
                put("owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), restored))
                nativeRequests.singleOrNull()?.let { request ->
                    put("capture_utf8", Json.encodeToString(HealthData.serializer(), request.data))
                }
                nativePlans.singleOrNull()?.let { put("kotlin_plan_utf8", oraclePlanJson(it).toString()) }
                rustPlans.singleOrNull()?.let { put("rust_plan_utf8", oraclePlanJson(it.plan).toString()) }
                recordedRenderInputs.singleOrNull()?.let { rendered ->
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(rendered.configurationBytes()))
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(rendered.semanticResultBytes()))
                    put("render_batches_utf8", JsonArray(rendered.renderBatches().map {
                        JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                    }))
                }
                put("native_success", result.isFullSuccess)
                put("native_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                put("write_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                put("candidate_factories", candidateFactories)
                put("registry_reads", registryReads)
                put("host_creates", hosts.size)
                put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
            }
            Files.write(output.resolve("native-journal-filename-owner.json"), retained.toString().encodeToByteArray(), CREATE_NEW)
            customPaths.forEachIndexed { index, path ->
                Files.write(output.resolve("document-$index.bin"), afterBodies.getValue(path), CREATE_NEW)
            }
            originalPaths.forEachIndexed { index, path ->
                Files.write(output.resolve("unchanged-$index.bin"), afterBodies.getValue(path), CREATE_NEW)
            }
            Files.write(output.resolve("sentinel.bin"), provider.sentinelBytes(), CREATE_NEW)

            assertTrue(result.isFullSuccess)
            assertEquals(1, result.successCount)
            assertEquals(1, result.totalCount)
            assertEquals(ExportTarget.DEVICE_FOLDER, result.target)
            assertFalse(result.usesDurableFolderJournal)
            coVerify(exactly = 1) { sdk.aggregate(any<AggregateRequest>()) }
            val request = nativeRequests.single()
            assertEquals(sample.text("capture_utf8"), Json.encodeToString(HealthData.serializer(), request.data))
            assertEquals(capture, request.captureContext)
            assertEquals(expectedPin, request.suppliedPin)
            if (expectedPin != null) assertEquals(expectedPin, rustPlans.single().pin)
            assertEquals(mode != JournalFilenameMode.LOOKALIKE && mode != JournalFilenameMode.PINNED,
                request.usesVerifiedJournalFilename)
            assertEquals(customPaths, request.formats.map(request::relativePath))
            assertEquals(sample.ids(), request.ids)
            assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            val native = nativePlans.single()
            val rust = rustPlans.single().plan
            assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
            assertEquals(sample.ids().requestId, native.requestId)
            assertEquals(sample.ids().sessionId, native.sessionId)
            assertEquals(AndroidExportProfile.android_frozen_v4, native.profile)
            assertEquals(378uL, native.totalByteCount)
            assertEquals(customPaths, native.items.map { it.relativePath })
            assertEquals(4, native.items.map { it.artifactId }.toSet().size)
            for ((index, item) in native.items.withIndex()) {
                val donor = expectedItems[index]
                assertEquals(ExportArtifactWriteMode.overwrite, item.writeMode)
                assertEquals(donor.text("media_type"), item.mediaType)
                assertEquals(donor.text("byte_count").toULong(), item.byteCount)
                assertEquals(donor.text("sha256"), item.sha256)
                assertNotEquals(donor.text("artifact_id"), item.artifactId)
                assertEquals(artifactIdHex(native.requestId, native.sessionId, native.profile,
                    customPaths[index], item.mediaType, item.writeMode, donor.text("sha256")), item.artifactId)
                assertArrayEquals(Base64.getDecoder().decode(donor.text("content_base64")), item.content)
                assertArrayEquals(item.content, afterBodies.getValue(customPaths[index]))
            }
            val input = recordedRenderInputs.single()
            val config = Json.parseToJsonElement(input.configurationBytes().decodeToString()).jsonObject
            val paths = config.getValue("paths").jsonObject
            assertEquals("journal-2026-03-15", paths.text("filename_template"))
            val restoredPaths = JsonObject(paths + ("filename_template" to JsonPrimitive(day.toString())))
            val originalConfig = JsonObject(config + ("paths" to restoredPaths))
            assertEquals(sample.text("render_configuration_utf8"), originalConfig.toString())
            assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), input.semanticResultBytes())
            assertEquals(sample.texts("render_batches_utf8"), input.renderBatches().map { it.decodeToString() })
            assertEquals(beforeIds, provider.outputIdsByPath())
            assertEquals(customPaths.map(beforeIds::getValue), provider.outputDocumentIds)
            assertEquals(List(4) { "wt" }, provider.outputModes)
            originalPaths.forEach { path -> assertArrayEquals(beforeBodies.getValue(path), afterBodies.getValue(path)) }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
            if (mode == JournalFilenameMode.OBSERVED) {
                assertEquals(1, candidateFactories)
                assertEquals(1, registryReads)
                val host = hosts.single()
                assertEquals(1, host.closeCalls)
                assertEquals(0, host.cancelCalls)
                assertEquals(0L, host.diagnosticBytes)
                assertFalse(host.isProcessAlive)
                val compared = evidence.single() as TypeScriptDailyShadowEvidence.Compared
                assertTrue(compared.comparison.matches)
                val plan = checkNotNull(candidatePlan)
                TypeScriptDailyShadowTestSupport.assertPlan(oraclePlanJson(native), plan)
                writeSingleDayCandidateFrames(output.resolve("candidate-journal-filename-owner.json"),
                    host, plan, listOf("markdown", "obsidian_bases", "json", "csv"))
                val frames = Json.parseToJsonElement(Files.readAllBytes(
                    output.resolve("candidate-journal-filename-owner.json")).decodeToString()).jsonObject
                assertEquals(sample.text("semantic_configuration_utf8"), frames.text("semantic_configuration_utf8"))
                assertEquals(sample.texts("semantic_batches_utf8"),
                    frames.getValue("semantic_batches_utf8").jsonArray.map { it.jsonPrimitive.content })
                assertEquals(sample.text("semantic_result_utf8"), frames.text("semantic_result_utf8"))
                assertEquals(input.configurationBytes().decodeToString(), frames.text("render_configuration_utf8"))
                assertEquals(sample.texts("render_batches_utf8"),
                    frames.getValue("render_batches_utf8").jsonArray.map { it.jsonPrimitive.content })
            } else {
                assertEquals(0, candidateFactories)
                assertEquals(0, registryReads)
                assertTrue(hosts.isEmpty())
                assertTrue(evidence.isEmpty())
                assertNull(candidatePlan)
            }
        } finally {
            for (host in hosts) if (host.isProcessAlive) host.close()
            TimeZone.setDefault(previousZone)
            settingsScope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(settingsRoot.toFile().deleteRecursively())
        }
    }

    @Test fun qualifiedForegroundMixedBodyKeepsExactOwnedOverwrites(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256Hex(sample.text("capture_utf8").encodeToByteArray()))
        assertEquals("8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99",
            sha256Hex(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val data = sample.data()
        val weight = requireNotNull(data.body.weight)
        val detailed = data.copy(body = data.body.copy(weightSamples =
            listOf(TimestampedSample(data.date.atTime(12, 0), weight))))
        val refused = TypeScriptDailyShadowCapturedCase(buildJsonObject {
            put("id", sample.id)
            put("capture_utf8", Json.encodeToString(HealthData.serializer(), detailed))
            put("settings_utf8", sample.text("settings_utf8"))
            put("render_configuration_utf8", sample.text("render_configuration_utf8"))
            put("artifact_plan_utf8", sample.text("artifact_plan_utf8"))
        })
        val core = HealthMdCoreService()
        val baseline = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, mixedBody = true)
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND, mixedBody = true))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED, mixedBody = true))
        assertEquals(baseline, fourFormatWriterCase(root, core, refused, FourFormatWriterMode.REFUSED, mixedBody = true))
    }

    @Test fun twoDayForegroundNoDataKeepsIncumbentWritesAndSkipsCandidate(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val emptyDay = sample.data().date.plusDays(1)
        assertEquals(LocalDate.of(2026, 3, 16), emptyDay)
        val core = HealthMdCoreService()

        val freshSingleDay = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND)
        val incumbent = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, emptyDay)
        val observed = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND, emptyDay)
        assertEquals(freshSingleDay, incumbent)
        assertEquals(incumbent, observed)
    }

    @Test fun captureSecondForegroundDayThroughNativeAndRustOracle(): Unit = runBlocking {
        assumeTrue("Explicit second-day native fixture acquisition only",
            System.getenv("HEALTHMD_CAPTURE_FOREGROUND_SECOND_DAY") == "1")
        val root = qualifiedFourFormatRoot()
        val runId = requireNotNull(System.getenv("HEALTHMD_FOREGROUND_SECOND_DAY_RUN"))
        require(runId.matches(Regex("[a-z0-9][a-z0-9-]{0,31}"))) { "Invalid synthetic run ID" }
        val runs = root.resolve(".pi/rn-migration/M2/foreground-two-success-next/stage/native-runs")
        Files.createDirectories(runs)
        val output = Files.createDirectory(runs.resolve(runId))
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val context = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = sample.settings().copy(executionSleepCaptureContext = context)
        val data = secondSuccessfulForegroundCapture()
        val request = FrozenDailyAggregateExportRequest.capture(data, settings,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
            DailyAggregateExportIds("migration-foreground-2026-03-16-request", "migration-foreground-2026-03-16-session"))
        val inputs = buildJsonObject {
            put("capture_utf8", Json.encodeToString(HealthData.serializer(), data))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("calendar_time_zone", context.zoneId.id)
            put("sleep_day_attribution", context.sleepDayAttribution.name)
        }
        writeCapture(output.resolve("inputs.json"), inputs.toString())
        val kotlin = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        writeCapture(output.resolve("kotlin-plan.json"), oraclePlanJson(kotlin).toString())
        val rust = HealthMdRustDailyAggregatePlanner().plan(request).plan
        writeCapture(output.resolve("rust-plan.json"), oraclePlanJson(rust).toString())

        assertTrue(ExportArtifactPlanComparator().compare(kotlin, rust).matches)
        assertEquals(oraclePlanJson(kotlin), oraclePlanJson(rust))
        assertEquals(request.formats.map(request::relativePath), kotlin.items.map { it.relativePath })
        assertEquals(4, kotlin.items.size)
    }

    @Test fun twoSuccessfulForegroundDaysPreserveAllEightNativeOverwrites(): Unit = runBlocking {
        assumeTrue("Explicit verified second-day fixture only",
            System.getenv("HEALTHMD_VERIFY_FOREGROUND_SECOND_DAY") == "1")
        val root = qualifiedFourFormatRoot()
        val first = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val second = readSecondForegroundDay(root)
        assertEquals(first.data().date.plusDays(1), second.data.date)
        assertEquals(first.settings(), second.settings)
        val core = HealthMdCoreService()
        val incumbent = fourFormatWriterCase(root, core, first, FourFormatWriterMode.INCUMBENT, following = second)
        val observed = fourFormatWriterCase(root, core, first, FourFormatWriterMode.FOREGROUND, following = second)
        val unmarked = fourFormatWriterCase(root, core, first, FourFormatWriterMode.UNMARKED, following = second)
        assertEquals(incumbent, observed)
        assertEquals(incumbent, unmarked)
    }

    @Test fun captureQualifiedForegroundTwoDayHostFrames(): Unit = runBlocking {
        assumeTrue("Explicit two-date host-frame acquisition only",
            System.getenv("HEALTHMD_CAPTURE_TWO_DAY_HOST_FRAMES") == "1")
        val root = qualifiedFourFormatRoot()
        val run = requireNotNull(System.getenv("HEALTHMD_TWO_DAY_HOST_FRAME_RUN"))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}"))) { "Invalid synthetic capture run" }
        val parent = root.resolve(".pi/rn-migration/M2/foreground-two-day-hermes-next/stage/raw-runs")
        Files.createDirectories(parent)
        val output = Files.createDirectory(parent.resolve(run)).resolve("capture.json")
        val first = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val second = readSecondForegroundDay(root)
        assertEquals(first.data().date.plusDays(1), second.data.date)
        assertEquals(first.settings(), second.settings)
        fourFormatWriterCase(root, HealthMdCoreService(), first, FourFormatWriterMode.FOREGROUND,
            following = second, transportCapture = output)
        assertTrue(Files.isRegularFile(output))
    }

    private fun writeTwoDayHostFrames(
        root: Path,
        output: Path,
        requests: List<FrozenDailyAggregateExportRequest>,
        hosts: List<TypeScriptDailyShadowProcessHost>,
        registries: List<CoreMetricRegistrySnapshot>,
        plans: List<ExportArtifactPlan>,
    ) {
        assertEquals(2, requests.size)
        val nativeRegistry = registries.first()
        assertEquals(listOf(nativeRegistry, nativeRegistry), registries)
        val registryOracle = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/registry-oracle-v1.json"))
        assertEquals("9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217", sha256Hex(registryOracle))
        val registryCase = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(registryOracle))
            .jsonObject.getValue("cases").jsonArray.map { it.jsonObject }.single { row ->
                val request = Json.parseToJsonElement(row.text("request_utf8")).jsonObject
                request.text("profile_id") == nativeRegistry.profileId &&
                    request.text("registry_version").toUInt() == nativeRegistry.registryVersion &&
                    request.text("registry_sha256") == nativeRegistry.registrySha256
            }
        val registryRequest = registryCase.text("request_utf8")
        val registryResponse = TypeScriptDailyShadowProcessHost(root).use { host ->
            val response = host.registry(registryRequest)
            val responseBytes = response.encodeToByteArray()
            assertEquals(registryCase.text("response_length").toInt(), responseBytes.size)
            assertEquals(registryCase.text("response_sha256"), sha256Hex(responseBytes))
            assertEquals(nativeRegistry, TypeScriptDailyShadowTestSupport.registry(host, root))
            response
        }
        val cases = requests.indices.map { index ->
            val host = hosts[index]
            assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"),
                host.uploads.map { it.first })
            val uploads = host.uploads.map { TypeScriptDailyShadowTestSupport.strictUtf8(it.second) }
            val semantic = ByteArrayOutputStream()
            for ((offset, bytes) in host.semanticReads) {
                assertEquals(semantic.size(), offset)
                semantic.write(bytes)
            }
            val semanticText = TypeScriptDailyShadowTestSupport.strictUtf8(semantic.toByteArray())
            val day = requests[index].data.date.toString()
            val semanticDays = Json.parseToJsonElement(semanticText).jsonObject.getValue("days").jsonArray
            assertEquals(day, semanticDays.single().jsonObject.text("owner_date"))
            buildJsonObject {
                put("id", "foreground-$day")
                put("owner_date", day)
                put("semantic_configuration_utf8", uploads[0])
                put("semantic_batches_utf8", JsonArray(listOf(JsonPrimitive(uploads[1]))))
                put("semantic_result_utf8", semanticText)
                put("render_configuration_utf8", uploads[2])
                put("render_batches_utf8", JsonArray(listOf(JsonPrimitive(uploads[3]))))
                put("artifact_plan_utf8", oraclePlanJson(plans[index]).toString())
            }
        }
        val capture = buildJsonObject {
            put("schema", "healthmd.migration_android_two_day_foreground_host_frames")
            put("schema_version", 1)
            put("operation", "android_frozen_v4_daily_overwrite_shadow")
            put("native_range_capture_count", 1)
            put("registry_request_utf8", registryRequest)
            put("registry_response_utf8", registryResponse)
            put("cases", JsonArray(cases))
        }
        Files.write(output, capture.toString().encodeToByteArray(), CREATE_NEW)
    }

    private data class SecondForegroundDay(
        val data: HealthData,
        val settings: ExportSettings,
        val ids: DailyAggregateExportIds,
        val plan: JsonObject,
    )

    private fun secondSuccessfulForegroundCapture() =
        HealthData(LocalDate.of(2026, 3, 16), activity = ActivityData(steps = 2345))

    private fun readSecondForegroundDay(root: Path): SecondForegroundDay {
        val bytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-local-second-day-native-capture-v1.json"))
        assertEquals("cab724f7751572970810b613ab47ab76fe33cbb6b4cefbef8c1125ca5ce6640e", sha256Hex(bytes))
        val source = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        assertEquals("healthmd.migration_android_local_second_day", source.text("schema"))
        val inputs = source.getValue("inputs").jsonObject
        assertEquals("UTC", inputs.text("calendar_time_zone"))
        assertEquals("NIGHT_BEGINS", inputs.text("sleep_day_attribution"))
        val data = Json.decodeFromString(HealthData.serializer(), inputs.text("capture_utf8"))
        assertEquals(secondSuccessfulForegroundCapture(), data)
        val settings = Json.decodeFromString(ExportSettings.serializer(), inputs.text("settings_utf8")).copy(
            executionSleepCaptureContext = AndroidCaptureContext(
                ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS, AndroidExportProfile.android_frozen_v4.publicProfileId),
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        val plan = source.getValue("plan").jsonObject
        return SecondForegroundDay(data, settings,
            DailyAggregateExportIds(plan.text("request_id"), plan.text("session_id")), plan)
    }

    private fun oraclePlanJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema)
        put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId)
        put("session_id", plan.sessionId)
        put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item ->
            buildJsonObject {
                put("artifact_id", item.artifactId)
                put("relative_path", item.relativePath)
                put("media_type", item.mediaType)
                put("write_mode", item.writeMode.name)
                put("byte_count", item.byteCount.toLong())
                put("sha256", item.sha256)
                put("content_base64", Base64.getEncoder().encodeToString(item.content))
            }
        }))
    }

    @Test fun captureHistoricalProviderSleepSummaryThroughNativeAndRustOracle(): Unit = runBlocking {
        assumeTrue("Explicit historical sleep provider fixture acquisition only",
            System.getenv("HEALTHMD_CAPTURE_HISTORICAL_PROVIDER_SLEEP") == "1")
        val root = qualifiedFourFormatRoot()
        val run = requireNotNull(System.getenv("HEALTHMD_HISTORICAL_PROVIDER_SLEEP_RUN"))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}"))) { "Invalid synthetic run ID" }
        val parent = root.resolve(".pi/rn-migration/M2/foreground-coarse-sleep-next/stage/raw-runs")
        Files.createDirectories(parent)
        val output = Files.createDirectory(parent.resolve(run))

        val bytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-coarse-sleep-native-capture-v1.json"))
        assertEquals(14352, bytes.size)
        assertEquals("036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4", sha256Hex(bytes))
        val coarse = TypeScriptDailyShadowCapturedCase(
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject)
        val archive = coarse.data()
        val day = archive.date
        val zone = ZoneId.of("UTC")
        val start = day.atTime(22, 0).toInstant(ZoneOffset.UTC)
        val deepEnd = start.plusSeconds(5400)
        val remEnd = deepEnd.plusSeconds(7200)
        val end = remEnd.plusSeconds(14400)
        val record = SleepSessionRecord(
            startTime = start,
            startZoneOffset = ZoneOffset.UTC,
            endTime = end,
            endZoneOffset = ZoneOffset.UTC,
            metadata = Metadata.manualEntry(clientRecordId = "synthetic-v4-sleep-summary"),
            stages = listOf(
                SleepSessionRecord.Stage(start, deepEnd, SleepSessionRecord.STAGE_TYPE_DEEP),
                SleepSessionRecord.Stage(deepEnd, remEnd, SleepSessionRecord.STAGE_TYPE_REM),
                SleepSessionRecord.Stage(remEnd, end, SleepSessionRecord.STAGE_TYPE_LIGHT),
            ),
        )
        val client = mockk<HealthConnectClient>()
        coEvery { client.readRecords(any<ReadRecordsRequest<SleepSessionRecord>>()) } returns
            ReadRecordsResponse(listOf(record), null)
        val manager = HealthConnectManager(mockk<Context>(relaxed = true), client)
        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getSelectedHealthProviderId() } returns "health_connect"
        coEvery { preferences.getSleepDayAttribution() } returns SleepDayAttribution.NIGHT_BEGINS
        val repository = HealthRepositoryImpl(HealthProviderRegistry(HealthConnectDataProvider(manager)), preferences)
        val context = repository.resolveCaptureContext(zone)
        assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), context)
        val settings = coarse.settings().copy(
            dataTypes = DataTypeSelection().deselectAll().copy(sleep = true),
            executionSleepCaptureContext = context,
        )
        val selection = settings.effectiveDataTypeSelection()
        val data = repository.forCaptureOperation(settings).fetchHealthDataRange(
            dates = listOf(day),
            dataTypes = selection,
            includeGranularData = settings.shouldFetchGranularData(),
            zoneId = context.zoneId,
            sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
            detail = settings.captureDetailSelection(),
        ).single().filtered(selection).filtered(settings.metricSelection, context)
        coVerify(exactly = 1) { client.readRecords(any<ReadRecordsRequest<SleepSessionRecord>>()) }

        val sleep = data.sleep
        assertEquals(archive.sleep.totalDuration, sleep.totalDuration)
        assertEquals(archive.sleep.deepSleep, sleep.deepSleep)
        assertEquals(archive.sleep.remSleep, sleep.remSleep)
        assertEquals(archive.sleep.lightSleep, sleep.lightSleep)
        assertEquals(sleep.totalDuration, sleep.inBedTime)
        assertEquals(day.atTime(22, 0), sleep.sessionStart)
        assertEquals(day.plusDays(1).atTime(5, 30), sleep.sessionEnd)
        assertTrue(sleep.stages.isEmpty())
        assertEquals(1, sleep.sessions.size)
        assertFalse(archive == data)
        val request = FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
            DailyAggregateExportIds("migration-historical-provider-sleep-request", "migration-historical-provider-sleep-session"),
        )
        val input = buildJsonObject {
            put("capture_utf8", Json.encodeToString(HealthData.serializer(), data))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("calendar_time_zone", context.zoneId.id)
            put("sleep_day_attribution", context.sleepDayAttribution.name)
            put("source_start", start.toString())
            put("source_end", end.toString())
        }
        writeCapture(output.resolve("inputs.json"), input.toString())
        val native = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        writeCapture(output.resolve("kotlin-plan.json"), oraclePlanJson(native).toString())
        val rust = HealthMdRustDailyAggregatePlanner().plan(request).plan
        writeCapture(output.resolve("rust-plan.json"), oraclePlanJson(rust).toString())

        assertEquals(4, native.items.size)
        assertEquals(request.formats.map(request::relativePath), native.items.map { it.relativePath })
        assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
        assertEquals(oraclePlanJson(native), oraclePlanJson(rust))
    }

    @Test fun historicalProviderSleepUsesPackagedNodeAndRetainsExactOutcomes(): Unit = runBlocking {
        assumeTrue("Explicit historical provider-sleep candidate diagnostic only",
            System.getenv("HEALTHMD_COMPARE_HISTORICAL_PROVIDER_SLEEP") == "1")
        val root = qualifiedFourFormatRoot()
        val run = requireNotNull(System.getenv("HEALTHMD_HISTORICAL_PROVIDER_SLEEP_COMPARE_RUN"))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}"))) { "Invalid synthetic comparison run ID" }
        val parent = root.resolve(".pi/rn-migration/M2/foreground-provider-sleep-portable-next/stage/raw-runs")
        Files.createDirectories(parent)
        val output = Files.createDirectory(parent.resolve(run))
        val frozen = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-provider-sleep-native-capture-v1.json"))
        assertEquals(5211, frozen.size)
        assertEquals("637ea5a3abf20a57275374bde0cb8306a82ac9a3d540a1ff4915bef9973a4917", sha256Hex(frozen))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(frozen)).jsonObject
        val input = fixture.getValue("inputs").jsonObject
        val expected = Json.parseToJsonElement(fixture.text("artifact_plan_utf8")).jsonObject
        val data = Json.decodeFromString(HealthData.serializer(), input.text("capture_utf8"))
        val context = AndroidCaptureContext(ZoneId.of(input.text("calendar_time_zone")),
            SleepDayAttribution.valueOf(input.text("sleep_day_attribution")))
        val settings = Json.decodeFromString(ExportSettings.serializer(), input.text("settings_utf8")).copy(
            executionSleepCaptureContext = context,
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        val request = FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
            DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id")),
        )
        val projected = request.forFreshForegroundShadow()
        assertSame(data, projected.data)
        assertEquals("UTC", context.zoneId.id)
        assertEquals(SleepDayAttribution.NIGHT_BEGINS, context.sleepDayAttribution)
        assertNull(request.captureContext?.exportProfileID)
        assertEquals(context.copy(exportProfileID = "android-frozen-v4"), projected.captureContext)
        assertFalse(settings.shouldFetchGranularData())
        assertEquals(data.sleep.totalDuration, data.sleep.inBedTime)
        assertTrue(data.sleep.stages.isEmpty())
        val session = data.sleep.sessions.single()
        val start = requireNotNull(data.sleep.sessionStart)
        val end = requireNotNull(data.sleep.sessionEnd)
        assertEquals(start, session.startTime)
        assertEquals(end, session.endTime)
        assertEquals(input.text("source_start"), start.toInstant(ZoneOffset.UTC).toString())
        assertEquals(input.text("source_end"), end.toInstant(ZoneOffset.UTC).toString())
        writeCapture(output.resolve("calendar-facts.json"), buildJsonObject {
            put("owner_date", data.date.toString())
            put("zone", context.zoneId.id)
            put("attribution", context.sleepDayAttribution.name)
            put("session_start_utc", start.toInstant(ZoneOffset.UTC).toString())
            put("session_end_utc", end.toInstant(ZoneOffset.UTC).toString())
            put("in_bed_milliseconds", data.sleep.inBedTime.inWholeMilliseconds)
            put("retained_session_count", data.sleep.sessions.size)
            put("stage_detail_count", data.sleep.stages.size)
        }.toString())

        val core = HealthMdCoreService()
        val native = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        writeCapture(output.resolve("kotlin-plan.json"), oraclePlanJson(native).toString())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core).plan(request).plan
        writeCapture(output.resolve("rust-plan.json"), oraclePlanJson(rust).toString())
        TypeScriptDailyShadowTestSupport.assertPlan(expected, native)
        TypeScriptDailyShadowTestSupport.assertPlan(expected, rust)
        assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)

        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val attempts = mutableListOf<JsonObject>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        val candidate = NativeTypeScriptDailyShadowPlanner(
            TypeScriptDailyShadowRegistryProvider { received ->
                assertSame(projected, received)
                registryReads++
                core.getMetricRegistry(received.profile.coreProfile, received.profile.contractVersions.registry)
            },
            TypeScriptDailyShadowHostFactory {
                val host = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                object : TypeScriptDailyShadowHostClient by host {
                    override fun execute(controlJSON: String, chunkBase64: String): String {
                        attempts += buildJsonObject {
                            put("control_utf8", controlJSON)
                            put("chunk_base64", chunkBase64)
                        }
                        return host.execute(controlJSON, chunkBase64)
                    }
                }
            },
        )
        val observer = ComparingTypeScriptDailyShadowObserver(
            candidate = { received -> candidate.plan(received).also { candidatePlan = it } },
            evidenceSink = TypeScriptDailyShadowEvidenceSink { evidence += it },
        )
        try {
            observer.observe(projected, native)
            writeCapture(output.resolve("transport-attempts.json"), JsonArray(attempts).toString())
            candidatePlan?.let { writeCapture(output.resolve("candidate-plan.json"), oraclePlanJson(it).toString()) }
            val host = hosts.singleOrNull()
            writeCapture(output.resolve("candidate-evidence.json"), buildJsonObject {
                put("registry_reads", registryReads)
                put("hosts_opened", hosts.size)
                host?.let {
                    put("close_calls", it.closeCalls)
                    put("cancel_calls", it.cancelCalls)
                    put("diagnostic_bytes", it.diagnosticBytes)
                    it.lastFailure?.let { (stage, code) ->
                        put("host_stage", stage)
                        put("host_code", code)
                    }
                }
                put("evidence", JsonArray(evidence.map { result ->
                    buildJsonObject {
                        when (result) {
                            is TypeScriptDailyShadowEvidence.Compared -> {
                                put("status", "compared")
                                put("matches", result.comparison.matches)
                                put("dimensions", JsonArray(result.comparison.dimensions.map { JsonPrimitive(it.name) }))
                            }
                            is TypeScriptDailyShadowEvidence.Failed -> {
                                put("status", "failed")
                                put("reason", result.reason.name)
                            }
                            is TypeScriptDailyShadowEvidence.Skipped -> {
                                put("status", "skipped")
                                put("reason", result.reason.name)
                            }
                        }
                    }
                }))
            }.toString())
            if (host != null) {
                val semantic = ByteArrayOutputStream()
                for ((offset, bytes) in host.semanticReads) {
                    assertEquals(semantic.size(), offset)
                    semantic.write(bytes)
                }
                writeCapture(output.resolve("accepted-frames.json"), buildJsonObject {
                    put("uploads", JsonArray(host.uploads.map { (kind, bytes) ->
                        buildJsonObject {
                            put("kind", kind)
                            put("input_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                        }
                    }))
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic.toByteArray()))
                }.toString())
            }

            val comparison = evidence.singleOrNull() as? TypeScriptDailyShadowEvidence.Compared
            assertTrue("Historical provider sleep parity pending. See retained synthetic outcomes.",
                comparison?.comparison?.matches == true)
            TypeScriptDailyShadowTestSupport.assertPlan(expected, requireNotNull(candidatePlan))
            assertEquals(1, registryReads)
            assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"),
                hosts.single().uploads.map { it.first })
            assertEquals(1, hosts.single().closeCalls)
            assertEquals(0, hosts.single().cancelCalls)
            assertEquals(0L, hosts.single().diagnosticBytes)
            assertFalse(hosts.single().isProcessAlive)
        } finally {
            for (host in hosts) if (host.isProcessAlive) host.close()
        }
    }

    @Test fun qualifiedForegroundProviderSleepKeepsExactNativeOwnerWrites(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val fixtures = root.resolve("packages/healthmd-typescript/tests/fixtures")
        val nativeBytes = Files.readAllBytes(fixtures.resolve("android-frozen-provider-sleep-native-capture-v1.json"))
        val transportBytes = Files.readAllBytes(fixtures.resolve("android-frozen-provider-sleep-host-frames-v1.json"))
        assertEquals("637ea5a3abf20a57275374bde0cb8306a82ac9a3d540a1ff4915bef9973a4917", sha256Hex(nativeBytes))
        assertEquals("e06ebe4508bdbaf4d4d30bcee5a6d207b12dd7a56cb22b681673056771da0e76", sha256Hex(transportBytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(nativeBytes)).jsonObject
        val transport = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(transportBytes)).jsonObject
        assertEquals(fixture.text("artifact_plan_utf8"), transport.text("artifact_plan_utf8"))
        val inputs = fixture.getValue("inputs").jsonObject
        assertEquals("UTC", inputs.text("calendar_time_zone"))
        assertEquals("NIGHT_BEGINS", inputs.text("sleep_day_attribution"))
        val rows = buildJsonObject {
            put("id", "historical-provider-sleep")
            put("capture_utf8", inputs.text("capture_utf8"))
            put("settings_utf8", inputs.text("settings_utf8"))
            put("render_configuration_utf8", transport.text("render_configuration_utf8"))
            put("artifact_plan_utf8", fixture.text("artifact_plan_utf8"))
        }
        val sample = TypeScriptDailyShadowCapturedCase(rows)
        assertEquals(transport.text("owner_date"), sample.data().date.toString())
        val data = sample.data()
        val session = data.sleep.sessions.single()
        val annotated = data.copy(sleep = data.sleep.copy(sessions = listOf(session.copy(notes = "synthetic refusal"))))
        val refused = TypeScriptDailyShadowCapturedCase(JsonObject(rows + (
            "capture_utf8" to JsonPrimitive(Json.encodeToString(HealthData.serializer(), annotated)))))
        val core = HealthMdCoreService()
        val incumbent = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT)
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND))
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED))
        assertEquals(incumbent, fourFormatWriterCase(root, core, refused, FourFormatWriterMode.REFUSED))
    }

    @Test fun qualifiedForegroundPersistedWorkoutKeepsExactNativeOwnerWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic stored-workout owner comparison only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_PROVIDER_WORKOUT") == "1")
        val root = qualifiedFourFormatRoot()
        val folder = root.resolve(
            ".pi/rn-migration/M2/foreground-workout-owner-analysis/owner-next/read-side-runs/combined-r2-1")
        fun frozen(name: String, bytes: Int, hash: String): String {
            val raw = Files.readAllBytes(folder.resolve(name))
            assertEquals(bytes, raw.size)
            assertEquals(hash, sha256Hex(raw))
            return TypeScriptDailyShadowTestSupport.strictUtf8(raw)
        }
        val input = Json.parseToJsonElement(frozen("inputs.json", 3005,
            "6835faafb88d7c22b81f9b466cf380fd12de757bc383ca56b19f444cc3d00c71")).jsonObject
        val plan = frozen("kotlin-plan.json", 3219,
            "fc2e09e91492c5cd26e7d27d9fc46c6bf9cf5e54bd8653048445e59e4f3c7584")
        assertEquals(plan, frozen("rust-plan.json", 3219,
            "fc2e09e91492c5cd26e7d27d9fc46c6bf9cf5e54bd8653048445e59e4f3c7584"))
        val original = Json.parseToJsonElement(plan).jsonObject
        val row = buildJsonObject {
            put("id", "historical-stored-provider-workout")
            put("capture_utf8", input.text("capture_utf8"))
            put("settings_utf8", input.text("settings_utf8"))
            put("artifact_plan_utf8", plan)
            // The captured-case helper reads only request and session IDs from this field.
            put("render_configuration_utf8", buildJsonObject {
                put("request_id", original.text("request_id"))
                put("session_id", original.text("session_id"))
            }.toString())
        }
        val sample = TypeScriptDailyShadowCapturedCase(row)
        val data = sample.data()
        val workout = data.workouts.single()
        val refusedData = data.copy(workouts = listOf(workout.copy(exactEndTime = null)))
        val refused = TypeScriptDailyShadowCapturedCase(JsonObject(row +
            ("capture_utf8" to JsonPrimitive(Json.encodeToString(HealthData.serializer(), refusedData)))))
        val core = HealthMdCoreService()
        val incumbent = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, workoutCase = true)
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND, workoutCase = true))
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED, workoutCase = true))
        assertEquals(incumbent, fourFormatWriterCase(root, core, refused, FourFormatWriterMode.REFUSED, workoutCase = true))
    }

    @Test fun qualifiedForegroundIsoWeekUsesExactNestedNativeOwnerWrites(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val path = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-iso-week-native-capture-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(9268, bytes.size)
        assertEquals("41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d", sha256Hex(bytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        val row = fixture.getValue("cases").jsonArray.single().jsonObject
        val sample = TypeScriptDailyShadowCapturedCase(row)
        assertEquals("steps-iso-week", sample.id)
        val settings = sample.settings()
        assertEquals(ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE, settings.folderStructure)
        assertTrue(settings.includeMetadata)
        val day = sample.data().date
        val literal = settings.copy(folderStructure = "2026/Week 11")
        assertEquals(settings.aggregateSubfolderPath(day), literal.aggregateSubfolderPath(day))
        val refused = TypeScriptDailyShadowCapturedCase(JsonObject(row + (
            "settings_utf8" to JsonPrimitive(Json.encodeToString(ExportSettings.serializer(), literal)))))
        val core = HealthMdCoreService()
        val incumbent = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, isoWeek = true)
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND, isoWeek = true))
        assertEquals(incumbent, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED, isoWeek = true))
        assertEquals(incumbent, fourFormatWriterCase(root, core, refused, FourFormatWriterMode.REFUSED, isoWeek = true))

        val firstWrite = incumbent.indexOfFirst { it.startsWith("open:") && it.endsWith(":wt") }
        assertTrue(firstWrite > 0)
        val firstLookup = incumbent.take(firstWrite)
        val health = firstLookup.indexOf("query-children:${ForegroundOwnedDocumentsProvider.HEALTH_ID}")
        val year = firstLookup.indexOf("query-children:${ForegroundOwnedDocumentsProvider.ISO_YEAR_ID}")
        val week = firstLookup.indexOf("query-children:${ForegroundOwnedDocumentsProvider.ISO_WEEK_ID}")
        assertTrue(health >= 0 && year > health && week > year)
    }

    @Test fun qualifiedForegroundLosAngelesUsesExactOwnedUntimedStepWrites(): Unit = runBlocking {
        val root = qualifiedFourFormatRoot()
        val path = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-nonautc-local-native-capture-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(18957, bytes.size)
        assertEquals("11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381", sha256Hex(bytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        val sample = TypeScriptDailyShadowCapturedCase(fixture.getValue("cases").jsonArray.map { it.jsonObject }
            .single { it.text("id") == "native-local-timezone-los-angeles" })
        val context = Json.decodeFromString(AndroidCaptureContext.serializer(), sample.text("capture_context_utf8"))
        assertEquals("America/Los_Angeles", sample.text("calendar_time_zone"))
        assertEquals(ZoneId.of("America/Los_Angeles"), context.zoneId)
        assertEquals(SleepDayAttribution.NIGHT_BEGINS, context.sleepDayAttribution)
        assertEquals(AndroidExportProfile.android_frozen_v4.publicProfileId, context.exportProfileID)
        assertEquals(HealthData(LocalDate.of(2026, 3, 8), activity = ActivityData(steps = 1234)), sample.data())

        val core = HealthMdCoreService()
        val baseline = fourFormatWriterCase(root, core, sample, FourFormatWriterMode.INCUMBENT, captureZone = context.zoneId)
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.FOREGROUND,
            captureZone = context.zoneId))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.UNMARKED,
            captureZone = context.zoneId))
        assertEquals(baseline, fourFormatWriterCase(root, core, sample, FourFormatWriterMode.REFUSED,
            captureZone = ZoneId.of("US/Pacific")))
    }

    /** Native-only baseline preserved after separately admitting the exact detailed owner. */
    @Test fun characterizeFrozenGroupedDetailThroughNativeForegroundWriter(): Unit = runBlocking {
        assumeTrue("Explicit synthetic grouped-detail foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_GROUPED_DETAIL") == "1")
        val root = qualifiedFourFormatRoot()
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_GROUPED_DETAIL_OUTPUT")))
        require(Files.isDirectory(output))
        val fixturePath = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-grouped-detail-native-capture-v1.json")
        val frozen = Files.readAllBytes(fixturePath)
        assertEquals(376645, frozen.size)
        assertEquals("a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a", sha256Hex(frozen))
        val cases = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(frozen))
            .jsonObject.getValue("cases").jsonArray.map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
        assertEquals(listOf("full-day-summary-control", "full-day-granular"), cases.map { it.id })
        val divergences = mutableListOf<String>()
        for (sample in cases) {
            try { groupedDetailWriterCase(root, sample, output, GroupedDetailOwnerMode.NATIVE_CONTROL) }
            catch (error: Throwable) { divergences += sample.id + ":" + error.javaClass.name }
        }
        assertTrue("Actual foreground divergences retained per case: $divergences", divergences.isEmpty())
    }

    @Test fun qualifiedGroupedDetailComparesBeforeNativeWritesAndRefusesOtherOwners(): Unit = runBlocking {
        assumeTrue("Explicit synthetic grouped-detail foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_GROUPED_DETAIL") == "1")
        val root = qualifiedFourFormatRoot()
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_GROUPED_DETAIL_OUTPUT")))
        require(Files.isDirectory(output))
        val fixturePath = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-grouped-detail-native-capture-v1.json")
        val frozen = Files.readAllBytes(fixturePath)
        assertEquals(376645, frozen.size)
        assertEquals("a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a", sha256Hex(frozen))
        val cases = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(frozen))
            .jsonObject.getValue("cases").jsonArray.map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
        assertEquals(listOf("full-day-summary-control", "full-day-granular"), cases.map { it.id })
        val granular = cases.single { it.id == "full-day-granular" }
        for (mode in listOf(GroupedDetailOwnerMode.MARKED, GroupedDetailOwnerMode.UNMARKED,
                GroupedDetailOwnerMode.UNSUPPORTED_ZONE, GroupedDetailOwnerMode.PINNED)) {
            groupedDetailWriterCase(root, granular, Files.createDirectory(output.resolve(mode.name.lowercase())), mode)
        }
        groupedDetailWriterCase(root, cases.single { it.id == "full-day-summary-control" },
            Files.createDirectory(output.resolve("summary-marked")), GroupedDetailOwnerMode.MARKED)
    }

    @Test fun characterizeFrozenRichAliasesThroughNativeForegroundWriter(): Unit = runBlocking {
        assumeTrue("Explicit synthetic rich-aliases foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_RICH_ALIASES") == "1")
        val root = qualifiedFourFormatRoot()
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_RICH_ALIASES_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty }) {
            "Fresh evidence directory required"
        }
        val samples = richFidelityWriterCases(root)
        val divergences = mutableListOf<String>()
        for (sample in samples) {
            try {
                groupedDetailWriterCase(root, sample, output, GroupedDetailOwnerMode.RICH_FIDELITY)
            } catch (error: AssertionError) {
                divergences += sample.id + ":" + error.javaClass.name
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                divergences += sample.id + ":" + error.javaClass.name
            }
        }
        assertTrue("Actual foreground divergences retained per case: $divergences", divergences.isEmpty())
    }

    @Test fun qualifiedRichAliasesCompareBeforeTheSameNativeOverwrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic rich-aliases foreground characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_RICH_ALIASES") == "1")
        val root = qualifiedFourFormatRoot()
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_RICH_ALIASES_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty }) {
            "Fresh evidence directory required"
        }
        val samples = richFidelityWriterCases(root)
        val marked = Files.createDirectory(output.resolve("marked"))
        for (sample in samples) {
            groupedDetailWriterCase(root, sample, marked, GroupedDetailOwnerMode.RICH_FIDELITY_MARKED)
        }
        val aliases = samples.last()
        groupedDetailWriterCase(root, aliases, Files.createDirectory(output.resolve("unmarked")),
            GroupedDetailOwnerMode.RICH_FIDELITY_UNMARKED)
        groupedDetailWriterCase(root, aliases, Files.createDirectory(output.resolve("pinned")),
            GroupedDetailOwnerMode.RICH_FIDELITY_PINNED)
        assertRichFidelityNearMatchesStayNative(aliases)
    }

    private fun richFidelityWriterCases(root: Path): List<TypeScriptDailyShadowCapturedCase> {
        val fixturePath = root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-rich-detail-native-capture-v1.json")
        val frozen = Files.readAllBytes(fixturePath)
        assertEquals(194728, frozen.size)
        assertEquals("9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1", sha256Hex(frozen))
        val cases = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(frozen))
            .jsonObject.getValue("cases").jsonArray.map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
        assertEquals(listOf("fidelity-default", "fidelity-android-aliases", "workout-summary", "workout-granular"),
            cases.map { it.id })
        val pair = cases.take(2)
        assertEquals(pair[0].text("capture_utf8"), pair[1].text("capture_utf8"))
        return pair
    }

    private suspend fun assertRichFidelityNearMatchesStayNative(sample: TypeScriptDailyShadowCapturedCase) {
        val data = sample.data()
        val settings = sample.settings().copy(executionSleepCaptureContext =
            AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS))
        fun request(source: HealthData = data, preferences: ExportSettings = settings) =
            FrozenDailyAggregateExportRequest.capture(source, preferences,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids())
        val exact = request()
        val incumbent = TypeScriptDailyShadowTestSupport.nativePlanner().plan(exact)
        TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), incumbent)
        val differentlyOrdered = ExportArtifactPlan(incumbent.schema, incumbent.artifactPlanVersion,
            incumbent.requestId, incumbent.sessionId, incumbent.profile, incumbent.items.reversed())
        var attempts = 0
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.observer(enabled = true, candidate = {
            attempts++
            error("Unqualified foreground request must not create a candidate")
        }))
        val oneFlag = settings.copy(formatCustomization =
            settings.formatCustomization.copy(includeAndroidNativeFields = false))
        val otherSource = data.copy(mobility = data.mobility.copy(vo2MaxMeasurementMethod = "other"))
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            observer.observe(request(preferences = oneFlag), incumbent)
            observer.observe(request(source = otherSource), incumbent)
            observer.observe(exact, differentlyOrdered)
        }
        assertEquals(0, attempts)
    }

    private enum class GroupedDetailOwnerMode(val richFidelity: Boolean = false) {
        NATIVE_CONTROL, MARKED, UNMARKED, UNSUPPORTED_ZONE, PINNED,
        RICH_FIDELITY(true), RICH_FIDELITY_MARKED(true), RICH_FIDELITY_UNMARKED(true), RICH_FIDELITY_PINNED(true),
    }

    private suspend fun groupedDetailWriterCase(root: Path, sample: TypeScriptDailyShadowCapturedCase,
        output: Path, mode: GroupedDetailOwnerMode) {
        val caseOutput = Files.createDirectory(output.resolve(sample.id))
        val data = sample.data()
        val originalSettings = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
        val pinned = mode == GroupedDetailOwnerMode.PINNED || mode == GroupedDetailOwnerMode.RICH_FIDELITY_PINNED
        val settings = if (pinned) {
            val authority = HealthMdCoreService()
            val pin = ExportEnginePin.create(ExportEngineMode.shadow, AndroidExportProfile.android_frozen_v4,
                "UTC", authority.checkReadiness(), authority.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4))
            originalSettings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
        } else originalSettings
        val context = AndroidCaptureContext(ZoneId.of(if (mode == GroupedDetailOwnerMode.UNSUPPORTED_ZONE) "Etc/UTC" else "UTC"),
            SleepDayAttribution.NIGHT_BEGINS)
        assertNull(originalSettings.executionEnginePin)
        assertFalse(originalSettings.executionEngineAuthorityIsFrozen)
        assertNull(settings.executionSleepCaptureContext)
        assertFalse(settings.executionSleepCaptureAuthorityIsFrozen)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertEquals(WriteMode.OVERWRITE, settings.writeMode)
        val richFidelity = mode.richFidelity
        val richFidelityComparison = richFidelity && mode != GroupedDetailOwnerMode.RICH_FIDELITY
        assertEquals(richFidelity || sample.id == "full-day-granular", settings.includeGranularData)
        if (richFidelity) {
            val aliases = sample.id == "fidelity-android-aliases"
            assertEquals(ExportSettings(exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES,
                ExportFormat.JSON, ExportFormat.CSV), includeGranularData = true,
                formatCustomization = FormatCustomization(includeLegacyAndroidAliases = aliases,
                    includeAndroidNativeFields = aliases)), originalSettings)
        }
        val expected = sample.plan()
        val expectedItems = expected.getValue("items").jsonArray.map { it.jsonObject }
        val paths = expectedItems.map { it.text("relative_path") }
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        try {
            val provider = controller.get()
            val beforeIds = provider.outputIdsByPath()
            val beforeBytes = provider.outputBytesByPath()
            assertEquals(paths.toSet(), beforeIds.keys)
            var captures = 0
            var contextReads = 0
            var candidateCreations = 0
            var hostCreations = 0
            var registryReads = 0
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val candidatePlans = mutableListOf<ExportArtifactPlan>()
            val candidateRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val checkpoints = mutableListOf<ForegroundWriteCheckpoint>()
            val nativeRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult>()
            val boundaryFailures = mutableListOf<Throwable>()
            val semanticConfigurations = mutableListOf<ByteArray>()
            val semanticBatches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val acceptedFrames = mutableListOf<JsonObject>()
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.resolveCaptureContext(any(), any()) } coAnswers { contextReads++; context }
            coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
                val expectedSelection = if (richFidelity) settings.effectiveDataTypeSelection() else settings.dataTypes
                assertEquals(expectedSelection, arg<DataTypeSelection>(1))
                assertEquals(settings.shouldFetchGranularData(), arg<Boolean>(2))
                assertEquals(context.zoneId, arg<ZoneId>(3))
                assertEquals(settings.captureDetailSelection(), arg<ExportDetailSelection>(6))
                listOf(data)
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val core = io.mockk.spyk(HealthMdCoreService())
            every { core.createSemanticSession(any()) } answers {
                semanticConfigurations += firstArg<ByteArray>().copyOf()
                val actual: com.healthmd.core.HealthMdCoreSemanticSession = callOriginal()
                io.mockk.spyk(actual).also { session ->
                    every { session.processBatch(any()) } answers {
                        semanticBatches += firstArg<ByteArray>().copyOf()
                        callOriginal()
                    }
                }
            }
            val engine = io.mockk.spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                renderInputs += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val rust = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                zoneIdProvider = { error("Captured clock required; no fallback") })
            val candidate = NativeTypeScriptDailyShadowPlanner(
                TypeScriptDailyShadowRegistryProvider { request ->
                    registryReads++
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                },
                TypeScriptDailyShadowHostFactory {
                    hostCreations++
                    val host = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                    if (!richFidelityComparison) host else object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val response = host.execute(controlJSON, chunkBase64)
                            if (Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) {
                                acceptedFrames += buildJsonObject {
                                    put("control_utf8", controlJSON)
                                    put("chunk_base64", chunkBase64)
                                    put("response_utf8", response)
                                }
                            }
                            return response
                        }
                    }
                },
            )
            // The native characterization stays an incumbent-only control after the guard widens.
            val observer = QualifiedForegroundTypeScriptShadow.observer(
                enabled = mode != GroupedDetailOwnerMode.NATIVE_CONTROL && mode != GroupedDetailOwnerMode.RICH_FIDELITY,
                candidate = {
                    candidateCreations++
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        checkpoints += ForegroundWriteCheckpoint(provider.outputModes.toList(),
                            provider.outputDocumentIds.toList(), provider.outputBytesByPath(), provider.sentinelBytes())
                        candidateRequests += request
                        candidate.plan(request).also(candidatePlans::add)
                    }
                }, evidence = TypeScriptDailyShadowEvidenceSink { evidence += it })
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    nativeRequests += request
                    try { native.plan(request).also { nativePlans += it } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    try { rust.plan(request).also { rustPlans += it.plan } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                idSource = DailyAggregateExportIdSource { sample.ids() },
                typeScriptShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, operationSettings ->
                    if (richFidelity) {
                        // Preserve the real post-filter input even if planning fails or chooses fallback.
                        Files.write(caseOutput.resolve("post-filter-capture.json"),
                            Json.encodeToString(HealthData.serializer(), captured).encodeToByteArray(), CREATE_NEW)
                        Files.write(caseOutput.resolve("operation-settings.json"),
                            Json.encodeToString(ExportSettings.serializer(), operationSettings).encodeToByteArray(), CREATE_NEW)
                    }
                    planner.plan(captured, operationSettings).also { selections += it }
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val result = if (mode == GroupedDetailOwnerMode.UNMARKED ||
                mode == GroupedDetailOwnerMode.RICH_FIDELITY_UNMARKED) {
                orchestrator.exportDates(listOf(data.date), settings)
            } else withInteractiveRouteConsent {
                orchestrator.exportDates(listOf(data.date), settings)
            }
            val afterBytes = provider.outputBytesByPath()
            val observation = buildJsonObject {
                put("case_id", sample.id)
                put("owner_mode", mode.name)
                put("original_capture_utf8", sample.text("capture_utf8"))
                put("original_settings_utf8", sample.text("settings_utf8"))
                put("actual_native_request_capture_utf8", nativeRequests.singleOrNull()?.let {
                    Json.encodeToString(HealthData.serializer(), it.data)
                })
                put("capture_calls", captures); put("capture_context_reads", contextReads)
                put("candidate_creations", candidateCreations); put("host_creations", hostCreations)
                put("candidate_registry_reads", registryReads); put("candidate_evidence_count", evidence.size)
                put("candidate_uploads", JsonArray(hosts.flatMap { host -> host.uploads.map { upload ->
                    buildJsonObject {
                        put("kind", upload.first)
                        put("bytes_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(upload.second))
                    }
                } }))
                put("native_plan_utf8", nativePlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                put("rust_plan_utf8", rustPlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                put("semantic_configurations_utf8", JsonArray(semanticConfigurations.map {
                    JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                }))
                put("semantic_batches_utf8", JsonArray(semanticBatches.map {
                    JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                }))
                put("render_inputs", JsonArray(renderInputs.map { input -> buildJsonObject {
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes()))
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.semanticResultBytes()))
                    put("render_batches_utf8", JsonArray(input.renderBatches().map {
                        JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                    }))
                } }))
                put("result_success", result.isFullSuccess)
                put("result_success_count", result.successCount); put("result_total_count", result.totalCount)
                put("boundary_failure_classes", JsonArray(boundaryFailures.map { JsonPrimitive(it.javaClass.name) }))
                put("selected_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                if (richFidelity) {
                    put("before_document_ids_by_path", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                    put("after_document_ids_by_path", JsonObject(provider.outputIdsByPath().mapValues {
                        JsonPrimitive(it.value)
                    }))
                    put("sentinel_base64_after", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
                    if (richFidelityComparison) {
                        put("candidate_plan_utf8", candidatePlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                        put("accepted_candidate_frames", JsonArray(acceptedFrames))
                    }
                }
            }
            Files.write(caseOutput.resolve("actual-owner.json"), observation.toString().encodeToByteArray(), CREATE_NEW)
            for ((index, path) in paths.withIndex()) {
                Files.write(caseOutput.resolve("document-$index.bin"), afterBytes.getValue(path), CREATE_NEW)
            }
            // Preserve both actual cases before reporting any genuine divergence.
            try {
                boundaryFailures.firstOrNull()?.let { throw it }
                assertTrue(result.isFullSuccess)
                assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
                assertTrue(result.failedDateDetails.isEmpty()); assertFalse(result.wasCancelled)
                assertFalse(result.usesDurableFolderJournal)
                assertEquals(1, captures); assertEquals(1, contextReads)
                assertEquals(1, nativeRequests.size); assertEquals(data, nativeRequests.single().data)
                assertEquals(context, nativeRequests.single().captureContext)
                assertEquals(settings.executionEnginePin, nativeRequests.single().suppliedPin)
                if (richFidelity) {
                    val request = nativeRequests.single()
                    if (pinned) {
                        val actualPin = requireNotNull(request.suppliedPin)
                        assertTrue(settings.executionEngineAuthorityIsFrozen)
                        Files.write(caseOutput.resolve("native-request-pin.json"),
                            ExportEnginePinCodec.encodeCanonical(actualPin).encodeToByteArray(), CREATE_NEW)
                    }
                    assertArrayEquals(sample.text("capture_utf8").encodeToByteArray(),
                        Files.readAllBytes(caseOutput.resolve("post-filter-capture.json")))
                    assertArrayEquals(sample.text("capture_utf8").encodeToByteArray(),
                        Json.encodeToString(HealthData.serializer(), request.data).encodeToByteArray())
                    assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
                    assertEquals(settings.formatCustomization, request.customization)
                    assertEquals(settings.exportDetailSelection(), request.detail)
                    assertEquals(settings.executionEnginePin, request.suppliedPin)
                    assertTrue(provider.events.none { it.startsWith("open:${ForegroundOwnedDocumentsProvider.SENTINEL_ID}:") })
                }
                assertEquals(1, nativePlans.size); assertEquals(1, rustPlans.size)
                val selection = selections.single() as LocalDailyAggregatePlanningResult.Planned
                assertEquals(ExportEngineMode.shadow, selection.mode)
                assertSame(nativePlans.single(), selection.plan)
                TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans.single())
                TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans.single())
                assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single()).matches)
                assertEquals(beforeIds, provider.outputIdsByPath())
                assertEquals(paths.map(beforeIds::getValue), provider.outputDocumentIds)
                assertEquals(List(4) { "wt" }, provider.outputModes)
                for (item in expectedItems) {
                    val path = item.text("relative_path")
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, beforeBytes.getValue(path))
                    val actual = afterBytes.getValue(path)
                    assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), actual)
                    assertEquals(item.text("byte_count").toInt(), actual.size)
                    assertEquals(item.text("sha256"), sha256Hex(actual))
                }
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                assertEquals(1, semanticConfigurations.size); assertEquals(1, renderInputs.size)
                val input = renderInputs.single()
                fun expectedConfiguration(field: String): ByteArray {
                    val configuration = sample.text(field)
                    val clock = "\"calendar_time_zone\":\"UTC\""
                    check(configuration.indexOf(clock) >= 0 && configuration.indexOf(clock) == configuration.lastIndexOf(clock))
                    return configuration.replace(clock, "\"calendar_time_zone\":\"${context.zoneId.id}\"").encodeToByteArray()
                }
                assertArrayEquals(expectedConfiguration("semantic_configuration_utf8"), semanticConfigurations.single())
                assertEquals(sample.texts("semantic_batches_utf8"), semanticBatches.map(TypeScriptDailyShadowTestSupport::strictUtf8))
                assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), input.semanticResultBytes())
                assertArrayEquals(expectedConfiguration("render_configuration_utf8"), input.configurationBytes())
                assertEquals(sample.texts("render_batches_utf8"), input.renderBatches().map(TypeScriptDailyShadowTestSupport::strictUtf8))
                val observes = mode == GroupedDetailOwnerMode.RICH_FIDELITY_MARKED ||
                    (mode == GroupedDetailOwnerMode.MARKED && sample.id == "full-day-granular")
                if (observes) {
                    assertEquals(1, candidateCreations); assertEquals(1, registryReads); assertEquals(1, hostCreations)
                    assertEquals(1, candidatePlans.size); assertEquals(1, candidateRequests.size)
                    assertEquals(data, candidateRequests.single().data)
                    assertNull(candidateRequests.single().suppliedPin)
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, candidatePlans.single())
                    assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                    val checkpoint = checkpoints.single()
                    assertTrue(checkpoint.outputModes.isEmpty()); assertTrue(checkpoint.outputDocumentIds.isEmpty())
                    assertEquals(beforeBytes.keys, checkpoint.outputBytes.keys)
                    for ((path, bytes) in beforeBytes) assertArrayEquals(bytes, checkpoint.outputBytes.getValue(path))
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, checkpoint.sentinelBytes)
                    val host = hosts.single()
                    val uploads = host.uploads
                    assertEquals(listOf("semantic_configuration") + List(semanticBatches.size) { "semantic_batch" } +
                        listOf("render_configuration") + List(input.renderBatches().size) { "render_batch" }, uploads.map { it.first })
                    val expectedUploads = listOf(semanticConfigurations.single()) + semanticBatches +
                        listOf(input.configurationBytes()) + input.renderBatches()
                    expectedUploads.zip(uploads).forEach { (bytes, upload) -> assertArrayEquals(bytes, upload.second) }
                    assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                    assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                    if (richFidelityComparison) assertTrue(acceptedFrames.isNotEmpty())
                } else {
                    assertEquals(0, candidateCreations); assertEquals(0, registryReads); assertEquals(0, hostCreations)
                    assertTrue(candidatePlans.isEmpty()); assertTrue(candidateRequests.isEmpty())
                    assertTrue(checkpoints.isEmpty()); assertTrue(evidence.isEmpty()); assertTrue(hosts.isEmpty())
                    assertTrue(acceptedFrames.isEmpty())
                }
                coVerify(exactly = 1) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
                coVerify(exactly = 0) { health.fetchHealthData(any()) }
            } catch (error: Throwable) {
                Files.write(caseOutput.resolve("verification-failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
                throw error
            }
        } finally {
            hosts.filter { it.isProcessAlive }.forEach { it.close() }
            controller.shutdown()
        }
    }

    /** Native baseline remains fifteen operations with no observer or JS authority. */
    @Test fun characterizeAllFifteenMixedBodyFormatSubsetsThroughNativeForegroundWriter(): Unit = runBlocking {
        formatSubsetForegroundWriterCases(shadow = false)
    }

    @Test fun qualifiedMixedBodyFormatSubsetsCompareBeforeWritesAndRefuseUnmarkedBases(): Unit = runBlocking {
        assumeTrue("Explicit synthetic qualified subset owner only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_FORMAT_SUBSETS_SHADOW") == "1")
        formatSubsetForegroundWriterCases(shadow = true)
    }

    private suspend fun formatSubsetForegroundWriterCases(shadow: Boolean) {
        assumeTrue("Explicit synthetic foreground format-subset characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_FORMAT_SUBSETS") == "1")
        val root = qualifiedFourFormatRoot()
        val outputRoot = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_FORMAT_SUBSETS_OUTPUT")))
        require(Files.isDirectory(outputRoot))
        val output = if (shadow) Files.createDirectory(outputRoot.resolve("shadow-owner")) else outputRoot
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256Hex(sample.text("capture_utf8").encodeToByteArray()))
        assertEquals("8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99",
            sha256Hex(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val subsetFixture = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-foreground-format-subsets-v1.json"))
        assertEquals(23923, subsetFixture.size)
        assertEquals("5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3", sha256Hex(subsetFixture))
        val subsetCorpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(subsetFixture)).jsonObject
        assertEquals("healthmd.migration.android-v4-foreground-format-subsets", subsetCorpus.text("schema"))
        assertEquals("1", subsetCorpus.text("schema_version"))
        assertEquals("steps-body-bmi", subsetCorpus.text("donor_id"))
        assertEquals("43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92", subsetCorpus.text("donor_fixture_sha256"))
        val subsetCases = subsetCorpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((1..15).toList(), subsetCases.map { it.text("mask").toInt() })
        val data = sample.data()
        val originalSettings = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
        assertEquals(ExportTarget.DEVICE_FOLDER, originalSettings.exportTarget)
        assertEquals(WriteMode.OVERWRITE, originalSettings.writeMode)
        assertTrue(originalSettings.includeMetadata)
        assertNull(originalSettings.executionEnginePin)
        assertNull(originalSettings.executionSleepCaptureContext)
        assertFalse(originalSettings.executionEngineAuthorityIsFrozen)
        assertFalse(originalSettings.executionSleepCaptureAuthorityIsFrozen)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val wires = listOf("markdown", "obsidian_bases", "json", "csv")
        val fullPlan = sample.plan()
        val fullItems = fullPlan.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(4, fullItems.size)
        val allPaths = fullItems.map { it.text("relative_path") }
        val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val failures = mutableListOf<String>()
        var totalCaptures = 0
        var totalWrites = 0
        var totalCandidates = 0
        var totalHosts = 0
        val operations = (1 until (1 shl formats.size)).map { it to true } +
            if (shadow) listOf(2 to false) else emptyList()
        for ((mask, marked) in operations) {
            val label = "mask-${mask.toString().padStart(2, '0')}" + if (marked) "" else "-unmarked"
            val caseOutput = Files.createDirectory(output.resolve(label))
            val selected = formats.filterIndexed { index, _ -> (mask and (1 shl index)) != 0 }
            val selectedWires = wires.filterIndexed { index, _ -> (mask and (1 shl index)) != 0 }
            val frozenCase = subsetCases[mask - 1]
            assertEquals(mask, frozenCase.text("mask").toInt())
            assertEquals(selectedWires, frozenCase.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
            // Expected plans are verbatim independently replayed Rust output, never a path/ID splice.
            val expected = Json.parseToJsonElement(frozenCase.text("artifact_plan_utf8")).jsonObject
            val items = expected.getValue("items").jsonArray.map { it.jsonObject }
            val paths = items.map { it.text("relative_path") }
            assertEquals(selected.size, items.size)
            assertEquals(paths.size, paths.toSet().size)
            assertTrue(allPaths.containsAll(paths))
            if (mask == 15) assertEquals(fullPlan, expected)
            val settings = originalSettings.copy(exportFormats = selected.toSet())
            assertEquals(selected, settings.selectedExportFormats.sortedBy(ExportFormat::ordinal))
            val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            try {
                val provider = controller.get()
                val beforeIds = provider.outputIdsByPath()
                val beforeBytes = provider.outputBytesByPath()
                assertEquals(allPaths.toSet(), beforeIds.keys)
                assertEquals(4, beforeIds.values.toSet().size)
                var captures = 0
                var clockReads = 0
                var idsRead = 0
                var candidates = 0
                var registryReads = 0
                val candidateRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
                val candidatePlans = mutableListOf<ExportArtifactPlan>()
                val checkpoints = mutableListOf<ForegroundWriteCheckpoint>()
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                val acceptedFrames = mutableListOf<JsonObject>()
                val nativeRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
                val nativePlans = mutableListOf<ExportArtifactPlan>()
                val rustPlans = mutableListOf<ExportArtifactPlan>()
                val selections = mutableListOf<LocalDailyAggregatePlanningResult>()
                val boundaryFailures = mutableListOf<Throwable>()
                val semanticConfigurations = mutableListOf<ByteArray>()
                val semanticBatches = mutableListOf<ByteArray>()
                val renderInputs = mutableListOf<ExportRenderInput>()
                val health = mockk<HealthRepository>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(any(), any()) } coAnswers { clockReads++; capture }
                coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    captures++; totalCaptures++
                    assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
                    assertEquals(settings.dataTypes, arg<DataTypeSelection>(1))
                    assertFalse(arg<Boolean>(2))
                    assertEquals(capture.zoneId, arg<ZoneId>(3))
                    assertFalse(arg<ExportDetailSelection>(6).any)
                    listOf(data)
                }
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
                val core = io.mockk.spyk(HealthMdCoreService())
                every { core.createSemanticSession(any()) } answers {
                    semanticConfigurations += firstArg<ByteArray>().copyOf()
                    val actual: com.healthmd.core.HealthMdCoreSemanticSession = callOriginal()
                    io.mockk.spyk(actual).also { session ->
                        every { session.processBatch(any()) } answers {
                            semanticBatches += firstArg<ByteArray>().copyOf()
                            callOriginal()
                        }
                    }
                }
                val engine = io.mockk.spyk(RustExportEngine(core))
                every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                    renderInputs += firstArg<ExportRenderInput>()
                    callOriginal()
                }
                val native = TypeScriptDailyShadowTestSupport.nativePlanner()
                val rust = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                    zoneIdProvider = { error("Fresh native clock required; no fallback") })
                // Native baseline creates no observer. Qualified case uses the real private owner gate.
                val observer = if (shadow) QualifiedForegroundTypeScriptShadow.observer(enabled = true,
                    candidate = {
                        candidates++; totalCandidates++
                        val candidate = NativeTypeScriptDailyShadowPlanner(
                            TypeScriptDailyShadowRegistryProvider { request ->
                                registryReads++
                                core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                            },
                            TypeScriptDailyShadowHostFactory {
                                totalHosts++
                                val real = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                                object : TypeScriptDailyShadowHostClient {
                                    override fun execute(controlJSON: String, chunkBase64: String): String {
                                        val responseJSON = real.execute(controlJSON, chunkBase64)
                                        val response = Json.parseToJsonElement(responseJSON).jsonObject
                                        if (response.getValue("ok").jsonPrimitive.boolean) {
                                            acceptedFrames += buildJsonObject {
                                                put("controlJSON", controlJSON); put("chunkBase64", chunkBase64)
                                                put("responseJSON", responseJSON)
                                            }
                                        }
                                        return responseJSON
                                    }
                                    override fun cancel() = real.cancel()
                                    override fun close() = real.close()
                                }
                            },
                        )
                        DailyAggregateTypeScriptCandidatePlanner { request ->
                            checkpoints += ForegroundWriteCheckpoint(provider.outputModes.toList(),
                                provider.outputDocumentIds.toList(), provider.outputBytesByPath(), provider.sentinelBytes())
                            candidateRequests += request
                            candidate.plan(request).also(candidatePlans::add)
                        }
                    }, evidence = TypeScriptDailyShadowEvidenceSink { evidence += it }) else null
                val planner = AndroidDailyAggregateExportPlanner(
                    nativePlanner = DailyAggregateNativePlanBuilder { request ->
                        nativeRequests += request
                        try { native.plan(request).also { nativePlans += it } }
                        catch (error: Throwable) { boundaryFailures += error; throw error }
                    },
                    rustPlanner = DailyAggregateRustPlanner { request ->
                        try { rust.plan(request).also { rustPlans += it.plan } }
                        catch (error: Throwable) { boundaryFailures += error; throw error }
                    },
                    idSource = DailyAggregateExportIdSource { idsRead++; sample.ids() },
                    typeScriptShadowObserver = observer,
                )
                val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                    MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                    dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, operationSettings ->
                        planner.plan(captured, operationSettings).also { selections += it }
                    })
                val orchestrator = ExportOrchestrator(health, repository)
                val result = if (marked) withInteractiveRouteConsent {
                    orchestrator.exportDates(listOf(data.date), settings)
                } else orchestrator.exportDates(listOf(data.date), settings)
                val afterBytes = provider.outputBytesByPath()
                totalWrites += provider.outputModes.size
                val observation = buildJsonObject {
                    put("case_id", "steps-body-bmi-mask-$mask"); put("mask", mask)
                    put("formats", JsonArray(selectedWires.map(::JsonPrimitive)))
                    put("qualified_shadow", shadow); put("marked", marked)
                    put("candidate_creations", candidates); put("candidate_registry_reads", registryReads)
                    put("host_creations", hosts.size)
                    put("candidate_plan_utf8", candidatePlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                    put("accepted_frames", JsonArray(acceptedFrames))
                    put("candidate_uploads", JsonArray(hosts.flatMap { host -> host.uploads.map { upload -> buildJsonObject {
                        put("kind", upload.first); put("bytes_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(upload.second))
                    } } }))
                    put("independent_rust_plan_utf8", frozenCase.text("artifact_plan_utf8"))
                    put("source_capture_utf8", sample.text("capture_utf8"))
                    put("source_settings_utf8", sample.text("settings_utf8"))
                    put("owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
                    put("actual_capture_utf8", nativeRequests.singleOrNull()?.let { Json.encodeToString(HealthData.serializer(), it.data) })
                    put("capture_calls", captures); put("clock_reads", clockReads); put("id_reads", idsRead)
                    put("native_plan_utf8", nativePlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                    put("rust_plan_utf8", rustPlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                    put("semantic_configurations_utf8", JsonArray(semanticConfigurations.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("semantic_batches_utf8", JsonArray(semanticBatches.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    put("render_inputs", JsonArray(renderInputs.map { input -> buildJsonObject {
                        put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes()))
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.semanticResultBytes()))
                        put("render_batches_utf8", JsonArray(input.renderBatches().map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) }))
                    } }))
                    put("result_full_success", result.isFullSuccess)
                    put("boundary_failure_classes", JsonArray(boundaryFailures.map { JsonPrimitive(it.javaClass.name) }))
                    put("selected_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                }
                Files.write(caseOutput.resolve("actual-owner.json"), observation.toString().encodeToByteArray(), CREATE_NEW)
                allPaths.forEachIndexed { index, path ->
                    Files.write(caseOutput.resolve("document-$index.bin"), afterBytes.getValue(path), CREATE_NEW)
                }
                try {
                    boundaryFailures.firstOrNull()?.let { throw it }
                    assertTrue(result.isFullSuccess); assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
                    assertTrue(result.failedDateDetails.isEmpty()); assertFalse(result.wasCancelled)
                    assertFalse(result.usesDurableFolderJournal)
                    assertEquals(1, captures); assertEquals(1, clockReads); assertEquals(1, idsRead)
                    assertEquals(1, nativeRequests.size); assertEquals(data, nativeRequests.single().data)
                    assertEquals(capture, nativeRequests.single().captureContext)
                    assertEquals(selected, nativeRequests.single().formats)
                    assertEquals(1, nativePlans.size); assertEquals(1, rustPlans.size)
                    val chosen = selections.single() as LocalDailyAggregatePlanningResult.Planned
                    assertEquals(ExportEngineMode.shadow, chosen.mode); assertSame(nativePlans.single(), chosen.plan)
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans.single(), selected.size)
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans.single(), selected.size)
                    assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single()).matches)
                    assertEquals(beforeIds, provider.outputIdsByPath())
                    assertEquals(paths.map(beforeIds::getValue), provider.outputDocumentIds)
                    assertEquals(List(selected.size) { "wt" }, provider.outputModes)
                    for (item in items) {
                        val actual = afterBytes.getValue(item.text("relative_path"))
                        assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), actual)
                        assertEquals(item.text("byte_count").toInt(), actual.size)
                        assertEquals(item.text("sha256"), sha256Hex(actual))
                    }
                    for (path in allPaths - paths.toSet()) {
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, beforeBytes.getValue(path))
                        assertArrayEquals(beforeBytes.getValue(path), afterBytes.getValue(path))
                    }
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                    assertEquals(1, semanticConfigurations.size); assertEquals(1, renderInputs.size)
                    assertArrayEquals(sample.text("semantic_configuration_utf8").encodeToByteArray(), semanticConfigurations.single())
                    assertEquals(sample.texts("semantic_batches_utf8"), semanticBatches.map(TypeScriptDailyShadowTestSupport::strictUtf8))
                    assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), renderInputs.single().semanticResultBytes())
                    val render = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(renderInputs.single().configurationBytes())).jsonObject
                    assertEquals(selectedWires, render.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
                    if (shadow && marked) {
                        assertEquals(1, candidates); assertEquals(1, registryReads); assertEquals(1, hosts.size)
                        assertEquals(1, candidateRequests.size); assertEquals(1, candidatePlans.size)
                        val candidateRequest = candidateRequests.single()
                        assertSame(nativeRequests.single().data, candidateRequest.data)
                        assertEquals(sample.ids(), candidateRequest.ids); assertNull(candidateRequest.suppliedPin)
                        assertEquals(capture.copy(exportProfileID = "android-frozen-v4"), candidateRequest.captureContext)
                        assertEquals(selected, candidateRequest.formats)
                        assertEquals(paths, selected.map(candidateRequest::relativePath))
                        TypeScriptDailyShadowTestSupport.assertPlan(expected, candidatePlans.single(), selected.size)
                        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                        val checkpoint = checkpoints.single()
                        assertTrue(checkpoint.outputModes.isEmpty()); assertTrue(checkpoint.outputDocumentIds.isEmpty())
                        assertEquals(beforeBytes.keys, checkpoint.outputBytes.keys)
                        for ((path, bytes) in beforeBytes) assertArrayEquals(bytes, checkpoint.outputBytes.getValue(path))
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, checkpoint.sentinelBytes)
                        val host = hosts.single()
                        val input = renderInputs.single()
                        val expectedUploads = listOf(semanticConfigurations.single()) + semanticBatches +
                            listOf(input.configurationBytes()) + input.renderBatches()
                        val expectedKinds = listOf("semantic_configuration") + List(semanticBatches.size) { "semantic_batch" } +
                            listOf("render_configuration") + List(input.renderBatches().size) { "render_batch" }
                        assertEquals(expectedKinds, host.uploads.map { it.first })
                        assertEquals(expectedUploads.size, host.uploads.size)
                        expectedUploads.zip(host.uploads).forEach { (bytes, upload) -> assertArrayEquals(bytes, upload.second) }
                        assertTrue(host.semanticReads.isNotEmpty())
                        val semantic = ByteArrayOutputStream()
                        for ((offset, bytes) in host.semanticReads) {
                            assertEquals(semantic.size(), offset); semantic.write(bytes)
                        }
                        assertArrayEquals(input.semanticResultBytes(), semantic.toByteArray())
                        assertTrue(acceptedFrames.isNotEmpty())
                        val ops = acceptedFrames.map { Json.parseToJsonElement(it.text("controlJSON")).jsonObject.text("op") }
                        assertEquals("open", ops.first()); assertEquals("disposeSession", ops.last())
                        assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                        assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                    } else {
                        assertEquals(0, candidates); assertEquals(0, registryReads); assertTrue(hosts.isEmpty())
                        assertTrue(candidateRequests.isEmpty()); assertTrue(candidatePlans.isEmpty())
                        assertTrue(checkpoints.isEmpty()); assertTrue(evidence.isEmpty()); assertTrue(acceptedFrames.isEmpty())
                    }
                    coVerify(exactly = 1) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
                    coVerify(exactly = 0) { health.fetchHealthData(any()) }
                } catch (error: Throwable) {
                    Files.write(caseOutput.resolve("verification-failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
                    failures += label + ":" + error.javaClass.name
                }
            } finally {
                hosts.filter { it.isProcessAlive }.forEach { it.close() }
                controller.shutdown()
            }
        }
        assertEquals(if (shadow) 16 else 15, totalCaptures)
        assertEquals(if (shadow) 33 else 32, totalWrites)
        assertEquals(if (shadow) 15 else 0, totalCandidates)
        assertEquals(if (shadow) 15 else 0, totalHosts)
        assertTrue("Actual subset divergences retained without changing expected bytes: $failures", failures.isEmpty())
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

    private enum class FourFormatWriterMode { INCUMBENT, FOREGROUND, UNMARKED, REFUSED }

    private data class FourFormatWriterProgress(
        val current: Int,
        val total: Int,
        val date: String,
        val alreadyWrittenIds: List<String>,
    )

    private data class ForegroundWriteCheckpoint(
        val outputModes: List<String>,
        val outputDocumentIds: List<String>,
        val outputBytes: Map<String, ByteArray>,
        val sentinelBytes: ByteArray,
    )

    private suspend fun fourFormatWriterCase(
        root: Path,
        core: HealthMdCoreService,
        sample: TypeScriptDailyShadowCapturedCase,
        mode: FourFormatWriterMode,
        emptyFollowingDay: LocalDate? = null,
        following: SecondForegroundDay? = null,
        transportCapture: Path? = null,
        isoWeek: Boolean = false,
        captureZone: ZoneId = ZoneId.of("UTC"),
        workoutCase: Boolean = false,
        mixedBody: Boolean = false,
        markdownOnly: Boolean = false,
        nativeMarkdownCapture: Path? = null,
        metricSelectionOverride: MetricSelectionState? = null,
        customDateKeyDay: Boolean = false,
        nativeDateKeyCapture: Path? = null,
    ): List<String> {
        require(emptyFollowingDay == null || following == null)
        if (markdownOnly) {
            require(following == null && emptyFollowingDay == null && transportCapture == null &&
                !isoWeek && !workoutCase && !mixedBody && captureZone.id == "UTC")
        }
        require(nativeMarkdownCapture == null || markdownOnly)
        require(metricSelectionOverride == null || markdownOnly || customDateKeyDay)
        require(nativeDateKeyCapture == null || customDateKeyDay)
        if (customDateKeyDay) {
            require(!markdownOnly && !isoWeek && !workoutCase && !mixedBody &&
                following == null && emptyFollowingDay == null && transportCapture == null && captureZone.id == "UTC")
        }
        val artifactsPerDay = if (markdownOnly) 1 else 4
        val data = sample.data()
        val dates = if (following != null) ExportOrchestrator.dateRange(data.date, following.data.date)
            else listOfNotNull(data.date, emptyFollowingDay)
        val donorPlan = sample.plan()
        val expected = if (markdownOnly) {
            val item = donorPlan.getValue("items").jsonArray.first().jsonObject
            assertEquals("text/markdown; charset=utf-8", item.text("media_type"))
            assertEquals(118, item.text("byte_count").toInt())
            assertEquals("c73af937c466f2968fca8af6935105622839fdb6b640cbae18297024738ee031", item.text("sha256"))
            JsonObject(donorPlan + mapOf("items" to JsonArray(listOf(item)), "total_byte_count" to item.getValue("byte_count")))
        } else donorPlan
        val expectedPlans = listOfNotNull(expected, following?.plan)
        val items = expectedPlans.flatMap { plan -> plan.getValue("items").jsonArray.map { it.jsonObject } }
        val paths = items.map { it.text("relative_path") }
        val successfulDates = listOfNotNull(data.date, following?.data?.date)
        val outputDirectory = if (isoWeek) "health/2026/Week 11" else "health"
        val seededPaths = successfulDates.flatMap { day ->
            listOf("$outputDirectory/$day.md", "$outputDirectory/$day-bases.md",
                "$outputDirectory/$day.json", "$outputDirectory/$day.csv")
        }
        assertEquals(if (markdownOnly) listOf(seededPaths.first()) else seededPaths, paths)
        val ids = listOfNotNull(sample.ids(), following?.ids).iterator()
        assertEquals(items.size, items.map { it.text("artifact_id") }.toSet().size)
        val capturedSettings = sample.settings()
        val categories = if (mixedBody) DataTypeSelection().deselectAll().copy(activity = true, body = true)
            else capturedSettings.dataTypes.copy(workouts = workoutCase)
        val defaultSettings = capturedSettings.copy(
            exportFormats = if (markdownOnly) setOf(ExportFormat.MARKDOWN) else capturedSettings.exportFormats,
            metricSelection = metricSelectionOverride ?: capturedSettings.metricSelection,
            dataTypes = categories,
            executionSleepCaptureContext = null,
            executionSleepCaptureAuthorityIsFrozen = false,
        )
        val settings = if (customDateKeyDay) {
            val original = defaultSettings.formatCustomization
            assertEquals(FormatCustomization(), original)
            assertEquals("date", original.frontmatterConfig.customDateKey)
            assertTrue(original.frontmatterConfig.includeDate)
            assertTrue(defaultSettings.includeMetadata)
            defaultSettings.copy(formatCustomization = original.copy(
                frontmatterConfig = original.frontmatterConfig.copy(customDateKey = "day"),
            )).also { changed ->
                val custom = changed.formatCustomization
                assertEquals("day", custom.frontmatterConfig.customDateKey)
                assertEquals(defaultSettings, changed.copy(formatCustomization = custom.copy(
                    frontmatterConfig = custom.frontmatterConfig.copy(customDateKey = "date"),
                )))
            }
        } else defaultSettings
        val freshCapture = AndroidCaptureContext(captureZone, SleepDayAttribution.NIGHT_BEGINS)
        assertNull(freshCapture.exportProfileID)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertEquals(WriteMode.OVERWRITE, settings.writeMode)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertNull(settings.executionEnginePin)
        if (markdownOnly) {
            assertEquals(setOf(ExportFormat.MARKDOWN), settings.selectedExportFormats)
            assertTrue(settings.includeMetadata)
            assertTrue(settings.groupByCategory)
            assertEquals(FormatCustomization(), settings.formatCustomization)
            assertFalse(settings.dailyNoteInjection.enabled)
            assertFalse(settings.individualTracking.globalEnabled)
        }

        val controller = ForegroundOwnedDocumentsProvider.create(
            fourFormats = true,
            secondDay = following != null,
            isoWeek = isoWeek,
            march8 = data.date == LocalDate.of(2026, 3, 8),
        )
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        try {
            val provider = controller.get()
            val beforeIds = provider.outputIdsByPath()
            assertEquals(seededPaths.toSet(), beforeIds.keys)
            assertEquals(seededPaths.size, beforeIds.values.toSet().size)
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
            val registrySnapshots = transportCapture?.let { mutableListOf<CoreMetricRegistrySnapshot>() }
            val checkpoints = mutableListOf<ForegroundWriteCheckpoint>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val health = mockk<HealthRepository>()
            every { health.isBeforeFirstUnlock() } returns false
            coEvery { health.resolveCaptureContext(any(), any()) } returns freshCapture
            if (workoutCase) {
                coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } coAnswers {
                    assertEquals(dates, arg<List<LocalDate>>(0))
                    assertTrue(arg<DataTypeSelection>(1).workouts)
                    assertFalse(arg<Boolean>(2))
                    assertEquals(captureZone, arg<ZoneId>(3))
                    assertFalse(arg<ExportDetailSelection>(4).any)
                }
            }
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                captures++
                assertEquals(dates, arg<List<LocalDate>>(0))
                val selection = arg<DataTypeSelection>(1)
                assertEquals(workoutCase, selection.workouts)
                if (mixedBody) assertEquals(categories, selection)
                assertFalse(arg<Boolean>(2))
                assertEquals(captureZone, arg<ZoneId>(3))
                assertFalse(arg<ExportDetailSelection>(6).any)
                listOfNotNull(data, emptyFollowingDay?.let { HealthData(it) }, following?.data)
            }
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
            val nativeBuilder = TypeScriptDailyShadowTestSupport.nativePlanner()
            val nativeRenderInputs = mutableListOf<ExportRenderInput>()
            val rustEngine = RustExportEngine(core)
            val recordingRustEngine = if (nativeMarkdownCapture == null && nativeDateKeyCapture == null) rustEngine else
                io.mockk.spyk(rustEngine).also { engine ->
                    every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                        nativeRenderInputs += firstArg<ExportRenderInput>()
                        callOriginal()
                    }
                }
            val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = recordingRustEngine,
                zoneIdProvider = { captureZone })
            val candidate = NativeTypeScriptDailyShadowPlanner(
                TypeScriptDailyShadowRegistryProvider { request ->
                    registryCalls++
                    core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        .also { registrySnapshots?.add(it) }
                },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
            )
            val observer = QualifiedForegroundTypeScriptShadow.observer(
                enabled = mode != FourFormatWriterMode.INCUMBENT && QualifiedForegroundTypeScriptShadow.isQualifiedBuild(),
                candidate = {
                    candidateCreations++
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        checkpoints += ForegroundWriteCheckpoint(
                            provider.outputModes.toList(), provider.outputDocumentIds.toList(),
                            provider.outputBytesByPath(), provider.sentinelBytes(),
                        )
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
                idSource = DailyAggregateExportIdSource { ids.next() },
                typeScriptShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(ApplicationProvider.getApplicationContext()),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { day, operationSettings ->
                    planner.plan(day, operationSettings).also { selection ->
                        val planned = selection as LocalDailyAggregatePlanningResult.Planned
                        assertEquals(ExportEngineMode.shadow, planned.mode)
                        assertSame(nativePlans.last(), planned.plan)
                    }
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val progress = mutableListOf<FourFormatWriterProgress>()
            val onProgress: (Int, Int, String) -> Unit = { current, total, date ->
                progress += FourFormatWriterProgress(current, total, date, provider.outputDocumentIds.toList())
            }
            val result = if (mode == FourFormatWriterMode.UNMARKED) orchestrator.exportDates(dates, settings, onProgress)
                else withInteractiveRouteConsent { orchestrator.exportDates(dates, settings, onProgress) }

            if (nativeDateKeyCapture != null) {
                val raw = buildJsonObject {
                    put("capture_utf8", sample.text("capture_utf8"))
                    put("source_settings_utf8", sample.text("settings_utf8"))
                    put("default_owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), defaultSettings))
                    put("owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
                    put("native_kotlin_plan_utf8", nativePlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                    put("native_rust_plan_utf8", rustPlans.singleOrNull()?.let { oraclePlanJson(it).toString() })
                    nativeRenderInputs.singleOrNull()?.let { input ->
                        put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes()))
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.semanticResultBytes()))
                        put("render_batches_utf8", JsonArray(input.renderBatches().map {
                            JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                        }))
                    }
                    put("selected_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                }
                // Retain both real outputs before parity assertions so a red gate remains reproducible.
                Files.write(nativeDateKeyCapture.resolve("native-custom-date-key-owner.json"),
                    raw.toString().encodeToByteArray(), CREATE_NEW)
                val actualFiles = provider.outputBytesByPath()
                paths.forEachIndexed { index, path ->
                    Files.write(nativeDateKeyCapture.resolve("document-$index.bin"), actualFiles.getValue(path), CREATE_NEW)
                }
                val input = nativeRenderInputs.single()
                assertEquals(sample.ids().requestId, input.requestId)
                assertEquals(sample.ids().sessionId, input.sessionId)
                val render = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes()))
                    .jsonObject
                assertEquals("day", render.getValue("frontmatter").jsonObject.text("date_key"))
                assertEquals("09ae10c78528cc7fb41cd24b805fd3993a74465f3b8ba8d68e61e81c0a407a72",
                    sha256Hex(input.configurationBytes()))
                assertEquals("735edc3d739961658cf4840bde07c643b8322399e9bf3bfc35a36ccd614a3ca2",
                    sha256Hex(input.semanticResultBytes()))
                assertEquals(listOf("a987d9d0b52c3b113cfc122aef60221cdba95d719bfe23c59dea55bb93f668b4"),
                    input.renderBatches().map(::sha256Hex))
            }

            assertEquals(emptyFollowingDay == null, result.isFullSuccess)
            assertEquals(emptyFollowingDay != null, result.isPartialSuccess)
            assertEquals(successfulDates.size, result.successCount)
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
            val consentPreflights = if (workoutCase && mode != FourFormatWriterMode.UNMARKED) 1 else 0
            coVerify(exactly = consentPreflights) { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) }
            coVerify(exactly = successfulDates.size) { preferences.getExportFolderUri() }
            val orderedOutputIds = paths.map { beforeIds.getValue(it) }
            assertEquals(dates.mapIndexed { index, date ->
                FourFormatWriterProgress(index + 1, dates.size, date.toString(),
                    orderedOutputIds.take(index * artifactsPerDay))
            }, progress)
            assertEquals(List(successfulDates.size) { freshCapture }, nativeCaptures)
            assertEquals(List(successfulDates.size) { freshCapture }, rustCaptures)
            assertFalse(ids.hasNext())
            assertEquals(expectedPlans.size, nativePlans.size)
            assertEquals(expectedPlans.size, rustPlans.size)
            for (index in expectedPlans.indices) {
                val expectedPlan = if (customDateKeyDay) {
                    assertNativeDateKeyDelta(data.date, items, nativePlans[index])
                    val actual = oraclePlanJson(nativePlans[index])
                    assertEquals("022031e9ab5a97e55f97aa1a7f8320e0c161a5b074bc16a07da01aa4c349f538",
                        sha256Hex(actual.toString().encodeToByteArray()))
                    actual
                } else expectedPlans[index]
                TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, nativePlans[index], artifactsPerDay)
                TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, rustPlans[index], artifactsPerDay)
                assertTrue(ExportArtifactPlanComparator().compare(nativePlans[index], rustPlans[index]).matches)
            }

            val afterBytes = provider.outputBytesByPath()
            assertEquals(beforeIds, provider.outputIdsByPath())
            if (markdownOnly) {
                assertEquals(beforeBytes.keys, afterBytes.keys)
                for (path in seededPaths.drop(1)) {
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, beforeBytes.getValue(path))
                    assertArrayEquals(beforeBytes.getValue(path), afterBytes.getValue(path))
                }
            }
            assertEquals(orderedOutputIds, provider.outputDocumentIds)
            assertEquals(List(paths.size) { "wt" }, provider.outputModes)
            val writtenPlanItems = if (customDateKeyDay) {
                oraclePlanJson(nativePlans.single()).getValue("items").jsonArray.map { it.jsonObject }
            } else items
            for (item in writtenPlanItems) {
                val actual = afterBytes.getValue(item.text("relative_path"))
                assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), actual)
                assertEquals(item.text("byte_count").toInt(), actual.size)
                assertEquals(item.text("sha256"), sha256Hex(actual))
            }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
            if (mode == FourFormatWriterMode.FOREGROUND && emptyFollowingDay == null) {
                val expectedData = listOfNotNull(data, following?.data)
                val expectedIds = listOfNotNull(sample.ids(), following?.ids)
                assertEquals(expectedData.size, candidateCreations)
                assertEquals(expectedData.size, registryCalls)
                assertEquals(expectedData.size, candidatePlans.size)
                assertEquals(expectedData.size, checkpoints.size)
                assertEquals(expectedData.size, evidence.size)
                assertEquals(expectedData.size, hosts.size)
                assertEquals(expectedData, candidateRequests.map { it.data })
                assertEquals(expectedIds, candidateRequests.map { it.ids })
                for (index in expectedData.indices) {
                    val request = candidateRequests[index]
                    val ownerPaths = paths.drop(index * artifactsPerDay).take(artifactsPerDay)
                    assertEquals(settings.includeMetadata, request.includeMetadata)
                    assertEquals(isoWeek, request.usesCanonicalIsoWeekFolder)
                    assertEquals(freshCapture.copy(exportProfileID = "android-frozen-v4"), request.captureContext)
                    assertEquals(ownerPaths, request.formats.map(request::relativePath))

                    val beforeWrite = checkpoints[index]
                    val previousWrites = orderedOutputIds.take(index * artifactsPerDay)
                    assertEquals(previousWrites, beforeWrite.outputDocumentIds)
                    assertEquals(List(previousWrites.size) { "wt" }, beforeWrite.outputModes)
                    assertEquals(beforeBytes.keys, beforeWrite.outputBytes.keys)
                    for ((itemIndex, item) in items.withIndex()) {
                        val path = item.text("relative_path")
                        val expectedBytes = if (itemIndex < previousWrites.size) {
                            Base64.getDecoder().decode(item.text("content_base64"))
                        } else {
                            beforeBytes.getValue(path)
                        }
                        assertArrayEquals(expectedBytes, beforeWrite.outputBytes.getValue(path))
                    }
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, beforeWrite.sentinelBytes)
                    if (markdownOnly) {
                        for (path in seededPaths.drop(1)) {
                            assertArrayEquals(beforeBytes.getValue(path), beforeWrite.outputBytes.getValue(path))
                        }
                    }
                    val expectedCandidate = if (customDateKeyDay) oraclePlanJson(nativePlans[index]) else expectedPlans[index]
                    TypeScriptDailyShadowTestSupport.assertPlan(expectedCandidate, candidatePlans[index], artifactsPerDay)
                    assertTrue((evidence[index] as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                    val host = hosts[index]
                    val configurations = host.uploads.filter {
                        it.first == "semantic_configuration" || it.first == "render_configuration"
                    }
                    assertEquals(2, configurations.size)
                    for ((_, bytes) in configurations) {
                        val config = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
                        assertEquals(captureZone.id, config.text("calendar_time_zone"))
                    }
                    assertEquals(1, host.closeCalls)
                    assertEquals(0, host.cancelCalls)
                    assertFalse(host.isProcessAlive)
                    assertEquals(0L, host.diagnosticBytes)
                }
            } else {
                assertEquals(0, candidateCreations)
                assertTrue(candidateRequests.isEmpty())
                assertTrue(candidatePlans.isEmpty())
                assertTrue(checkpoints.isEmpty())
                assertTrue(evidence.isEmpty())
                assertEquals(0, registryCalls)
                assertTrue(hosts.isEmpty())
            }
            if (transportCapture != null) {
                writeTwoDayHostFrames(root, transportCapture, candidateRequests, hosts,
                    requireNotNull(registrySnapshots), nativePlans)
            }
            if (nativeMarkdownCapture != null) {
                val input = nativeRenderInputs.single()
                assertEquals(sample.ids().requestId, input.requestId)
                assertEquals(sample.ids().sessionId, input.sessionId)
                val render = TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes())
                val exported = buildJsonObject {
                    put("capture_utf8", sample.text("capture_utf8"))
                    put("source_settings_utf8", sample.text("settings_utf8"))
                    put("owner_settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
                    put("native_kotlin_plan_utf8", oraclePlanJson(nativePlans.single()).toString())
                    put("native_rust_plan_utf8", oraclePlanJson(rustPlans.single()).toString())
                    put("render_configuration_utf8", render)
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.semanticResultBytes()))
                    put("render_batches_utf8", JsonArray(input.renderBatches().map {
                        JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                    }))
                    put("selected_document_id", orderedOutputIds.single())
                    put("output_mode", provider.outputModes.single())
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                    put("unchanged_paths", JsonArray(seededPaths.drop(1).map(::JsonPrimitive)))
                }
                Files.write(nativeMarkdownCapture.resolve("native-markdown-owner.json"),
                    exported.toString().encodeToByteArray(), CREATE_NEW)
                Files.write(nativeMarkdownCapture.resolve("written-markdown.bin"), afterBytes.getValue(paths.single()), CREATE_NEW)
                writeSingleDayCandidateFrames(nativeMarkdownCapture.resolve("candidate-markdown-owner.json"),
                    hosts.single(), candidatePlans.single(), formats = listOf("markdown"))
            }
            if (nativeDateKeyCapture != null) {
                writeSingleDayCandidateFrames(nativeDateKeyCapture.resolve("candidate-custom-date-key-owner.json"),
                    hosts.single(), candidatePlans.single(), formats = listOf("markdown", "obsidian_bases", "json", "csv"),
                    customDateKey = "day")
            }
            return provider.events.toList()
        } finally {
            for (host in hosts) if (host.isProcessAlive) host.close()
            controller.shutdown()
        }
    }

    private fun assertNativeDateKeyDelta(date: LocalDate, donor: List<JsonObject>, actual: ExportArtifactPlan) {
        assertEquals(donor.size, actual.items.size)
        donor.zip(actual.items).forEach { (expected, item) ->
            assertEquals(expected.text("relative_path"), item.relativePath)
            assertEquals(expected.text("media_type"), item.mediaType)
            assertEquals(expected.text("write_mode"), item.writeMode.name)
            val original = Base64.getDecoder().decode(expected.text("content_base64"))
            if (item.mediaType == "text/markdown; charset=utf-8") {
                val text = TypeScriptDailyShadowTestSupport.strictUtf8(item.content)
                assertEquals(1, text.lineSequence().count { it == "day: $date" })
                assertFalse(text.lineSequence().any { it == "date: $date" })
                val normalized = text.replaceFirst("\nday: $date\n", "\ndate: $date\n")
                assertArrayEquals(original, normalized.encodeToByteArray())
                assertNotEquals(expected.text("artifact_id"), item.artifactId)
            } else {
                assertArrayEquals(original, item.content)
                assertEquals(expected.text("artifact_id"), item.artifactId)
                assertEquals(expected.text("sha256"), item.sha256)
            }
        }
    }

    private fun writeSingleDayCandidateFrames(
        output: Path,
        host: TypeScriptDailyShadowProcessHost,
        plan: ExportArtifactPlan,
        formats: List<String>,
        customDateKey: String? = null,
    ) {
        assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"),
            host.uploads.map { it.first })
        val uploads = host.uploads.map { TypeScriptDailyShadowTestSupport.strictUtf8(it.second) }
        val render = Json.parseToJsonElement(uploads[2]).jsonObject
        assertEquals(formats, render.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
        if (customDateKey != null) {
            assertEquals(customDateKey, render.getValue("frontmatter").jsonObject.text("date_key"))
        }
        val semanticResult = ByteArrayOutputStream()
        for ((offset, bytes) in host.semanticReads) {
            assertEquals(semanticResult.size(), offset)
            semanticResult.write(bytes)
        }
        val trace = buildJsonObject {
            put("semantic_configuration_utf8", uploads[0])
            put("semantic_batches_utf8", JsonArray(listOf(JsonPrimitive(uploads[1]))))
            put("render_configuration_utf8", uploads[2])
            put("render_batches_utf8", JsonArray(listOf(JsonPrimitive(uploads[3]))))
            put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semanticResult.toByteArray()))
            put("artifact_plan_utf8", oraclePlanJson(plan).toString())
        }
        Files.write(output, trace.toString().encodeToByteArray(), CREATE_NEW)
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
