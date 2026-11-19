package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.core.HealthMdCoreSemanticSession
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
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.DailyAggregateRustPlanner
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.RustExportEngine
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.TimeZone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The actual foreground owner and writer against an isolated provider and frozen plain steps. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundStepFormatFamilyTest {
    @Test fun foregroundStepMasksMatchIndependentNativeWriter(): Unit = runBlocking {
        assumeTrue("Explicit synthetic foreground family characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_STEP_FORMAT_FAMILY") == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library.toString())
        val matrix = Files.readAllBytes(Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_MATRIX"))))
        assertEquals("19fa5c5d50a16092b7514ee776e416cbd45a0ac020aaf38669282d3958112c24", sha256Hex(matrix))
        val rows = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(matrix))
            .jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        val dateMasks = listOf("2026-03-08", "2026-03-15", "2026-03-16").flatMap { date ->
            (1..15).map { mask -> "$date/mask-${mask.toString().padStart(2, '0')}" }
        }
        assertEquals(dateMasks, rows.map { it.text("case_id") })

        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        val context = ApplicationProvider.getApplicationContext<Application>()
        val preferencesRoot = Files.createTempDirectory("healthmd-step-family-prefs-")
        val preferenceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val previousZone = TimeZone.getDefault()
        val failures = mutableListOf<String>()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            assertEquals("UTC", ZoneId.systemDefault().id)
            val preferences = PreferenceDataStoreFactory.create(scope = preferenceScope) {
                preferencesRoot.resolve("export.preferences_pb").toFile()
            }
            val settings = SettingsRepositoryImpl(preferences, context)
            settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            for (row in rows) {
                val label = row.text("case_id")
                val directory = Files.createDirectories(output.resolve(label))
                try {
                    characterize(row, directory, settings, context)
                } catch (error: AssertionError) {
                    recordFailure(directory, label, error, failures)
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    recordFailure(directory, label, error, failures)
                }
            }
        } finally {
            TimeZone.setDefault(previousZone)
            preferenceScope.coroutineContext.job.cancelAndJoin()
            check(preferencesRoot.toFile().deleteRecursively())
        }
        assertTrue("Retained marked foreground divergences: $failures", failures.isEmpty())
    }

    private suspend fun characterize(row: JsonObject, output: Path, preferences: SettingsRepositoryImpl,
        context: Application) {
        val rawCapture = row.text("capture_utf8")
        val data = Json.decodeFromString(HealthData.serializer(), rawCapture)
        assertEquals(row.text("capture_sha256"), sha256Hex(rawCapture.encodeToByteArray()))
        val steps = requireNotNull(data.activity.steps)
        assertTrue(steps > 0)
        assertEquals(HealthData(data.date, activity = ActivityData(steps = steps)), data)
        val requested = Json.decodeFromString(ExportSettings.serializer(), row.getValue("settings").toString())
        val formats = requested.selectedExportFormats.sortedBy(ExportFormat::ordinal)
        assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), requested)
        preferences.updateExportSettings(requested)
        val settings = preferences.getExportSettings()
        assertEquals(requested, settings)
        assertNull(settings.executionEnginePin)
        assertNull(settings.executionSleepCaptureContext)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertFalse(settings.executionSleepCaptureAuthorityIsFrozen)
        val paths = row.strings("expected_artifact_paths")
        assertEquals(paths, formats.map { settings.aggregateRelativePath(data.date, it) })
        val ids = row.getValue("ids").jsonObject.let { DailyAggregateExportIds(it.text("request_id"), it.text("session_id")) }
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val seed = row.text("provider_seed")
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true,
            secondDay = seed == "secondDay", march8 = seed == "march8")
        try {
            val destination = controller.get()
            val beforeIds = destination.outputIdsByPath()
            val before = destination.outputBytesByPath()
            val nativeRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult>()
            val configurations = mutableListOf<ByteArray>()
            val batches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val boundaryFailures = mutableListOf<Throwable>()
            var reads = 0
            var idReads = 0

            // Real repository and stored-clock resolver. Only the provider read itself is scripted.
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                reads++
                assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
                assertEquals(settings.effectiveDataTypeSelection(), arg<DataTypeSelection>(1))
                assertFalse(arg<Boolean>(2))
                assertEquals(clock.zoneId, arg<ZoneId>(3))
                assertFalse(arg<Boolean>(4))
                assertEquals(clock.sleepDayAttribution, arg<SleepDayAttribution>(5))
                assertEquals(ExportDetailSelection(), arg<ExportDetailSelection>(6))
                assertTrue(destination.outputModes.isEmpty())
                listOf(data)
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), preferences)
            val core = spyk(HealthMdCoreService())
            every { core.createSemanticSession(any()) } answers {
                configurations += firstArg<ByteArray>().copyOf()
                val session: HealthMdCoreSemanticSession = callOriginal()
                spyk(session).also { forwarding ->
                    every { forwarding.processBatch(any()) } answers {
                        batches += firstArg<ByteArray>().copyOf()
                        callOriginal()
                    }
                }
            }
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                renderInputs += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                zoneIdProvider = { error("Fresh native owner must use its captured UTC context") })
            val capturePlanner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    nativeRequests += request
                    try { native.plan(request).also(nativePlans::add) }
                    catch (error: Exception) { boundaryFailures += error; throw error }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    try { retained.plan(request).also { rustPlans += it.plan } }
                    catch (error: Exception) { boundaryFailures += error; throw error }
                },
                idSource = DailyAggregateExportIdSource { idReads++; ids },
                typeScriptShadowObserver = null,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, operationSettings ->
                    write(output.resolve("post-filter-capture.json"), Json.encodeToString(HealthData.serializer(), captured))
                    write(output.resolve("operation-settings.json"),
                        Json.encodeToString(ExportSettings.serializer(), operationSettings))
                    capturePlanner.plan(captured, operationSettings).also(selections::add)
                })
            val result = withInteractiveRouteConsent {
                ExportOrchestrator(health, repository).exportDates(listOf(data.date), settings)
            }
            val after = destination.outputBytesByPath()
            val base64 = Base64.getEncoder()
            val observed = buildJsonObject {
                put("case_id", row.text("case_id"))
                put("capture_calls", reads); put("id_reads", idReads)
                put("result_full_success", result.isFullSuccess)
                put("actual_capture_utf8", nativeRequests.singleOrNull()?.let {
                    Json.encodeToString(HealthData.serializer(), it.data)
                })
                put("calendar_time_zone", nativeRequests.singleOrNull()?.captureContext?.zoneId?.id)
                put("capture_profile", nativeRequests.singleOrNull()?.captureContext?.exportProfileID)
                put("supplied_pin_present", nativeRequests.singleOrNull()?.suppliedPin != null)
                put("native_plan_utf8", nativePlans.singleOrNull()?.let(::planJson)?.toString())
                put("rust_plan_utf8", rustPlans.singleOrNull()?.let(::planJson)?.toString())
                put("semantic_configurations_utf8", textArray(configurations))
                put("semantic_batches_utf8", textArray(batches))
                put("render_inputs", JsonArray(renderInputs.map { render -> buildJsonObject {
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configurationBytes()))
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.semanticResultBytes()))
                    put("render_batches_utf8", textArray(render.renderBatches()))
                } }))
                put("provider_events", JsonArray(destination.events.map(::JsonPrimitive)))
                put("before_document_ids_by_path", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                put("after_document_ids_by_path", JsonObject(destination.outputIdsByPath().mapValues {
                    JsonPrimitive(it.value)
                }))
                put("selected_document_ids", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                put("output_modes", JsonArray(destination.outputModes.map(::JsonPrimitive)))
                put("unselected_sha256_by_path", JsonObject(after.filterKeys { it !in paths }.mapValues {
                    JsonPrimitive(sha256Hex(it.value))
                }))
                put("sentinel_base64", base64.encodeToString(destination.sentinelBytes()))
                put("boundary_failure_classes", JsonArray(boundaryFailures.map { JsonPrimitive(it.javaClass.name) }))
            }
            write(output.resolve("actual-owner.json"), observed.toString())
            paths.forEachIndexed { index, path ->
                Files.write(output.resolve("document-$index.bin"), after.getValue(path), CREATE_NEW)
            }

            boundaryFailures.firstOrNull()?.let { throw it }
            assertEquals(1, reads); assertEquals(1, idReads)
            assertArrayEquals(rawCapture.encodeToByteArray(), Files.readAllBytes(output.resolve("post-filter-capture.json")))
            assertEquals(rawCapture, observed.text("actual_capture_utf8"))
            val request = nativeRequests.single()
            assertEquals(clock, request.captureContext)
            assertNull(request.suppliedPin)
            assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
            assertEquals(formats, request.formats)
            assertTrue(result.isFullSuccess)
            assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
            assertFalse(result.usesDurableFolderJournal)
            assertFalse(result.wasCancelled)
            assertTrue(result.failedDateDetails.isEmpty())
            val kotlin = nativePlans.single()
            val rust = rustPlans.single()
            val winner = selections.single() as LocalDailyAggregatePlanningResult.Planned
            assertEquals(ExportEngineMode.shadow, winner.mode)
            assertSame(kotlin, winner.plan)
            assertTrue(ExportArtifactPlanComparator().compare(kotlin, rust).matches)
            assertEquals(paths, kotlin.items.map { it.relativePath })
            assertEquals(beforeIds, destination.outputIdsByPath())
            assertEquals(paths.map(beforeIds::getValue), destination.outputDocumentIds)
            assertEquals(List(formats.size) { "wt" }, destination.outputModes)
            assertEquals(1, configurations.size)
            assertEquals(1, batches.size)
            assertEquals(1, renderInputs.single().renderBatches().size)
            for (item in kotlin.items) {
                assertEquals(ExportArtifactWriteMode.overwrite, item.writeMode)
                assertArrayEquals(item.content, after.getValue(item.relativePath))
            }
            before.forEach { (path, bytes) ->
                assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, bytes)
                if (path !in paths) assertArrayEquals(bytes, after.getValue(path))
            }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
            coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 0) { provider.fetchHealthData(any()) }
        } finally {
            controller.shutdown()
        }
    }

    private fun planJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema)
        put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId)
        put("session_id", plan.sessionId)
        put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId)
            put("relative_path", item.relativePath)
            put("media_type", item.mediaType)
            put("write_mode", item.writeMode.name)
            put("byte_count", item.byteCount.toLong())
            put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }

    private fun recordFailure(directory: Path, label: String, error: Throwable, failures: MutableList<String>) {
        write(directory.resolve("verification-failure.txt"), error.stackTraceToString())
        failures += "$label:${error.javaClass.simpleName}"
    }

    private fun textArray(bytes: List<ByteArray>) =
        JsonArray(bytes.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) })

    private fun write(path: Path, value: String) { Files.write(path, value.encodeToByteArray(), CREATE_NEW) }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
}
