package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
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
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportPreviewSleepWindow
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.ZoneId
import java.util.Base64
import java.util.TimeZone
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
import kotlinx.serialization.json.boolean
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

/** Real Android dry-run owner and native preview projection with an unopened synthetic provider. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundNativeFolderPreviewTest {
    @Test fun previewCanonicalStepsMasksConsumesExactNativePlansWithoutDestinationIo(): Unit = runBlocking {
        verifyPreview(compare = false)
    }

    @Test fun qualifiedFolderPreviewComparesCanonicalStepsWithoutDestinationIo(): Unit = runBlocking {
        assumeTrue("Explicit exact synthetic preview shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_FOLDER_PREVIEW") == "1")
        verifyPreview(compare = true)
    }

    private enum class Control { PRELOADED, DUPLICATE_DATE, LOOKALIKE_PATH, RUST_FAILED, HOST_FAILED }

    private suspend fun verifyPreview(compare: Boolean) {
        assumeTrue("Explicit synthetic device-folder preview oracle only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_FOLDER_PREVIEW") == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library.toString())
        val matrix = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_MATRIX")))
        val rows = readPinned(matrix, "19fa5c5d50a16092b7514ee776e416cbd45a0ac020aaf38669282d3958112c24")
            .getValue("cases").jsonArray.map { it.jsonObject }.associateBy { it.text("case_id") }
        val oracle = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_FOLDER_PREVIEW_ORACLE")))
        val witness = readPinned(oracle.resolve("native-matrix-witnesses.json"),
            "465cc196c81214acf9d773676ea227a1f2bf2077e38d7fc9130be9e700bb54bf")
        val evidence = witness.getValue("trials").jsonObject.getValue("primary").jsonObject
            .getValue("cases").jsonArray.map { it.jsonObject }.associateBy { it.text("case") }
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_FOLDER_PREVIEW_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        val temporary = Files.createTempDirectory("healthmd-folder-preview-prefs-")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val previousZone = TimeZone.getDefault()
        val context = ApplicationProvider.getApplicationContext<Application>()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            assertEquals("UTC", ZoneId.systemDefault().id)
            val configured = SettingsRepositoryImpl(PreferenceDataStoreFactory.create(scope = scope) {
                temporary.resolve("configured.preferences_pb").toFile()
            }, context)
            configured.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            configured.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            val unset = SettingsRepositoryImpl(PreferenceDataStoreFactory.create(scope = scope) {
                temporary.resolve("unset.preferences_pb").toFile()
            }, context)
            unset.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            assertNull(unset.getExportFolderUri())
            for (mask in 1..15) {
                val name = "mask-${mask.toString().padStart(2, '0')}"
                val key = "2026-03-15/$name"
                val exact = readOracle(oracle, key, evidence.getValue(key))
                capture(rows.getValue(key), exact, configured, context, Files.createDirectory(output.resolve(name)),
                    compare = compare)
            }
            val key = "2026-03-16/mask-05"
            val exact = readOracle(oracle, key, evidence.getValue(key))
            capture(rows.getValue(key), exact, unset, context, Files.createDirectory(output.resolve("unset-folder")),
                compare = compare)
            capture(rows.getValue(key), exact, unset, context, Files.createDirectory(output.resolve("no-data")),
                noData = true, compare = compare)
            if (compare) {
                val controls = Files.createDirectory(output.resolve("controls"))
                val sample = "2026-03-15/mask-05"
                val expected = readOracle(oracle, sample, evidence.getValue(sample))
                for (control in Control.entries) {
                    capture(rows.getValue(sample), expected, configured, context,
                        Files.createDirectory(controls.resolve(control.name.lowercase())), compare = true, control = control)
                }
            }
        } finally {
            TimeZone.setDefault(previousZone)
            scope.coroutineContext.job.cancelAndJoin()
            temporary.toFile().deleteRecursively()
        }
    }

    private suspend fun capture(
        row: JsonObject,
        expected: JsonObject,
        preferences: SettingsRepositoryImpl,
        context: Application,
        output: Path,
        noData: Boolean = false,
        compare: Boolean = false,
        control: Control? = null,
    ) {
        val captureUtf8 = row.text("capture_utf8")
        assertEquals(row.text("capture_sha256"), sha256Hex(captureUtf8.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), captureUtf8)
        val date = data.date
        val steps = requireNotNull(data.activity.steps)
        assertTrue(steps > 0)
        assertEquals(HealthData(date, activity = ActivityData(steps = steps)), data)
        val settings = Json.decodeFromString(ExportSettings.serializer(), row.getValue("settings").toString())
        val formats = settings.selectedExportFormats.sortedBy { it.ordinal }
        assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), settings)
        val requested = if (control == Control.LOOKALIKE_PATH)
            settings.copy(filenameFormat = "{year}-{month}-{day}") else settings
        preferences.updateExportSettings(requested)
        val saved = preferences.getExportSettings()
        assertEquals(requested, saved)
        assertEquals(formats, saved.exportFormats.toList())
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val owned = ForegroundOwnedDocumentsProvider.create(fourFormats = true, secondDay = true)
        try {
            val documents = owned.get()
            val before = documents.outputBytesByPath()
            val beforeIds = documents.outputIdsByPath()
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            var reads = 0
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                reads++
                assertEquals(listOf(date), arg<List<java.time.LocalDate>>(0))
                assertEquals(saved.effectiveDataTypeSelection(), arg<DataTypeSelection>(1))
                assertFalse(arg<Boolean>(2))
                assertEquals(clock.zoneId, arg<ZoneId>(3))
                assertFalse(arg<Boolean>(4))
                assertEquals(clock.sleepDayAttribution, arg<SleepDayAttribution>(5))
                assertEquals(ExportDetailSelection(), arg<ExportDetailSelection>(6))
                if (noData) emptyList() else listOf(data)
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), preferences)
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val rust = HealthMdRustDailyAggregatePlanner(
                zoneIdProvider = { error("Preview must use its native frozen clock") })
            val requests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val frames = mutableListOf<JsonObject>()
            val observedEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidates = 0
            var registryReads = 0
            var host: TypeScriptDailyShadowProcessHost? = null
            val observer = if (!compare) null else QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            HealthMdCoreService().getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = {
                            val process = TypeScriptDailyShadowProcessHost().also { host = it }
                            object : TypeScriptDailyShadowHostClient by process {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val response = process.execute(controlJSON, chunkBase64)
                                    if (Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) {
                                        frames += buildJsonObject {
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
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        candidates++
                        assertEquals(1, reads)
                        assertTrue(documents.events.isEmpty())
                        val incumbent = requests.single()
                        assertSame(incumbent.data, request.data)
                        assertEquals(incumbent.ids, request.ids)
                        assertEquals(clock.copy(exportProfileID = "android-frozen-v4"), request.captureContext)
                        assertNull(request.suppliedPin)
                        TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans.single(), formats.size)
                        TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans.single(), formats.size)
                        candidate.plan(request).also { rendered ->
                            TypeScriptDailyShadowTestSupport.assertPlan(expected, rendered, formats.size)
                            if (control == Control.HOST_FAILED) error("fixed synthetic preview comparison failure")
                        }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(observedEvidence::add),
            )
            var returnedNativePlan = false
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = { request ->
                    requests += request
                    native.plan(request).also(nativePlans::add)
                },
                rustPlanner = { request -> rust.plan(request).also {
                    rustPlans += it.plan
                    if (control == Control.RUST_FAILED) error("fixed synthetic incumbent Rust failure after plan")
                } },
                idSource = { DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id")) },
                typeScriptShadowObserver = observer,
            )
            val exports = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(),
                JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = { captured, operationSettings ->
                    planner.plan(captured, operationSettings).also { selection ->
                        check(selection is LocalDailyAggregatePlanningResult.Planned)
                        assertEquals(ExportEngineMode.shadow, selection.mode)
                        assertSame(nativePlans.single(), selection.plan)
                        returnedNativePlan = true
                    }
                })
            val progress = mutableListOf<String>()
            val dates = if (control == Control.DUPLICATE_DATE) listOf(date, date) else listOf(date)
            val ownerSettings = if (control == Control.PRELOADED) saved.copy(executionSleepCaptureContext = clock,
                executionSleepCaptureAuthorityIsFrozen = true) else saved
            val result = ExportOrchestrator(health, exports).previewDates(dates, ownerSettings) { current, total, owner ->
                progress += "$current/$total/$owner"
            }
            val observed = buildJsonObject {
                put("case", row.text("case_id")); put("no_data", noData)
                put("saved_folder", preferences.getExportFolderUri() != null)
                put("requested_date_count", result.requestedDateCount)
                put("previewed_date_count", result.previewedDateCount)
                put("is_truncated", result.isTruncated); put("is_range_artifact", result.isRangeArtifact)
                put("source_reads", reads); put("returned_native_plan", returnedNativePlan)
                put("progress", JsonArray(progress.map(::JsonPrimitive)))
                put("document_events", JsonArray(documents.events.map(::JsonPrimitive)))
                if (compare) {
                    put("control", control?.name)
                    put("candidate_calls", candidates)
                    put("registry_reads", registryReads)
                    put("frames", JsonArray(frames))
                    put("evidence", JsonArray(observedEvidence.map {
                        JsonPrimitive(when (it) {
                            is TypeScriptDailyShadowEvidence.Compared -> if (it.comparison.matches) "matched" else "different"
                            is TypeScriptDailyShadowEvidence.Failed -> "failed"
                            is TypeScriptDailyShadowEvidence.Skipped -> "skipped"
                        })
                    }))
                    put("host", host?.let { proc -> buildJsonObject {
                        put("close", proc.closeCalls); put("cancel", proc.cancelCalls)
                        put("alive", proc.isProcessAlive); put("diagnostic_bytes", proc.diagnosticBytes)
                    } } ?: kotlinx.serialization.json.JsonNull)
                }
                put("days", JsonArray(result.days.map { preview -> buildJsonObject {
                    put("date", preview.date.toString())
                    put("failure", preview.failureReason?.name)
                    put("side_effect_count", preview.sideEffects.size)
                    put("issue_count", preview.issues.size)
                    put("files", JsonArray(preview.files.map { file -> buildJsonObject {
                        val bytes = file.content.encodeToByteArray()
                        put("format", file.format.name)
                        put("relative_path", file.relativePath)
                        put("byte_count", file.byteCount); put("sha256", sha256Hex(bytes))
                        put("body_base64", Base64.getEncoder().encodeToString(bytes))
                    } }))
                } }))
            }
            Files.write(output.resolve("preview.json"), observed.toString().encodeToByteArray(), CREATE_NEW)

            assertEquals(1, result.requestedDateCount)
            assertEquals(if (noData) 0 else 1, result.previewedDateCount)
            assertEquals(ExportPreviewSleepWindow(date, date, clock), result.sleepWindow)
            assertFalse(result.isTruncated); assertFalse(result.isRangeArtifact)
            assertEquals(listOf("1/1/$date"), progress)
            assertEquals(1, reads)
            assertEquals(!noData, returnedNativePlan)
            assertEquals(result.previewedDateCount, requests.size)
            assertEquals(result.previewedDateCount, nativePlans.size)
            assertEquals(result.previewedDateCount, rustPlans.size)
            if (noData) {
                assertTrue(result.days.isEmpty())
                assertEquals(0, result.totalByteCount); assertEquals(0, result.totalFileCount)
            } else {
                val request = requests.single()
                assertEquals(clock, request.captureContext); assertEquals(data, request.data)
                assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
                assertNull(request.suppliedPin)
                TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans.single(), formats.size)
                TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans.single(), formats.size)
                assertEquals(formats.size, result.totalFileCount)
                assertEquals(expected.text("total_byte_count").toInt(), result.totalByteCount)
                val preview = result.days.single()
                assertEquals(date, preview.date); assertEquals(listOf(date), preview.requestedDates)
                assertNull(preview.failureReason); assertNull(preview.warning)
                assertTrue(preview.sideEffects.isEmpty() && preview.issues.isEmpty())
                assertEquals(formats, preview.files.map { it.format })
                assertEquals(row.getValue("expected_artifact_paths").jsonArray.map { it.jsonPrimitive.content },
                    preview.files.map { it.relativePath })
                for ((file, artifact) in preview.files.zip(nativePlans.single().items)) {
                    assertEquals(artifact.relativePath, file.relativePath)
                    assertEquals(artifact.byteCount.toInt(), file.byteCount)
                    assertArrayEquals(artifact.content, file.content.encodeToByteArray())
                    assertEquals(0, file.previewOmittedByteCount); assertEquals("", file.previewTailContent)
                }
            }
            if (compare) {
                val expectedHost = !noData && (control == null || control == Control.HOST_FAILED)
                assertEquals(if (expectedHost) 1 else 0, candidates)
                assertEquals(if (expectedHost) 1 else 0, registryReads)
                if (expectedHost) {
                    val proc = checkNotNull(host)
                    assertEquals(1, proc.closeCalls); assertEquals(0, proc.cancelCalls)
                    assertFalse(proc.isProcessAlive); assertEquals(0L, proc.diagnosticBytes)
                    assertEquals(17 + formats.size * 2, frames.size)
                    val single = observedEvidence.single()
                    if (control == Control.HOST_FAILED) {
                        assertTrue(single is TypeScriptDailyShadowEvidence.Failed)
                    } else {
                        assertTrue((single as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                    }
                } else {
                    assertNull(host)
                    assertTrue(frames.isEmpty() && observedEvidence.isEmpty())
                }
            }
            assertTrue(documents.events.isEmpty())
            assertTrue(documents.outputModes.isEmpty() && documents.outputDocumentIds.isEmpty())
            assertEquals(beforeIds, documents.outputIdsByPath())
            val after = documents.outputBytesByPath()
            assertEquals(before.keys, after.keys)
            for ((path, body) in before) assertArrayEquals(body, after.getValue(path))
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, documents.sentinelBytes())
            coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 0) { provider.fetchHealthData(any()) }
            coVerify(exactly = 0) { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) }
        } finally {
            owned.shutdown()
        }
    }

    private fun readOracle(root: Path, key: String, witness: JsonObject): JsonObject {
        val original = readPinned(root.resolve("primary/$key/standalone-rust.stdout"), witness.text("rust_response_sha256"))
        val raw = Base64.getDecoder().decode(original.getValue("results").jsonArray.last().jsonObject.text("bytes_base64"))
        assertEquals(witness.text("plan_sha256"), sha256Hex(raw))
        return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
    }

    private fun readPinned(path: Path, sha: String): JsonObject {
        val bytes = Files.readAllBytes(path)
        assertEquals(sha, sha256Hex(bytes))
        return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
}
