package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.DailyNoteInjector
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.ForegroundScopedNightNoteShadow
import com.healthmd.data.export.ScopedNightNoteComparison
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.exportengine.NativeTypeScriptScopedNightPatchPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.ZoneId
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Actual legacy aggregate plus JNI scoped-note merge through the native manual folder owner. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundScopedNightNoteWriterTest {
    @Test fun manualNightNoteRechecksRealDocumentAfterAggregateWrite(): Unit = runBlocking {
        verifyNativeWriter(compare = false)
    }

    @Test fun qualifiedManualNightNoteComparesBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic foreground note shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_SCOPED_NOTE") == "1")
        verifyNativeWriter(compare = true)
    }

    private enum class Trial {
        PUBLISHED, CONCURRENT, UNMARKED, PRELOADED, MISMATCH, FAILURE, INVALID_NOTE, PARENT_CANCEL,
    }

    private suspend fun verifyNativeWriter(compare: Boolean) {
        assumeTrue("Explicit synthetic native scoped note owner only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_SCOPED_NOTE") == "1")
        val core = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(core))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", core.toString())
        val expected = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_SCOPED_NOTE_EXPECTED")))
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_SCOPED_NOTE_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        val repository = TypeScriptDailyShadowTestSupport.root()
        val raw = Files.readAllBytes(repository.resolve(
            "packages/healthmd-typescript/tests/fixtures/scoped-night-note-native-inputs-v1.json"))
        assertEquals(14353, raw.size)
        assertEquals("eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5", sha256Hex(raw))
        val rows = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
            .getValue("cases").jsonArray.map { it.jsonObject }
        val donor = rows.single { it.text("case_id") == "steps-only-sections-true-create-false" }
        val capture = donor.text("capture_utf8")
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val day = LocalDate.of(2026, 3, 15)
        assertEquals(day, data.date)
        val aggregate = donor.text("record_json_utf8").encodeToByteArray()
        val seedPatch = rows.single { it.text("case_id") == "steps-only-sections-false-create-false" }
            .text("actual_patch_utf8")
        assertEquals("cd1f24ba3b48800bd8248a35a6bcac29bb147c497fc0e612bf3bd5d89b061c98",
            sha256Hex(seedPatch.encodeToByteArray()))
        val initial = Files.readAllBytes(expected.resolve("initial.md"))
        assertEquals("f0ab12f8829e7e9eb51d80956cc892624a982b02a0b3676f9fa33ca61ece1a68", sha256Hex(initial))
        val expectedPatch = donor.text("actual_patch_utf8").encodeToByteArray()
        assertEquals(570, expectedPatch.size)
        assertEquals("796abed729561ff9568ccd5b0b674836c0268e6b32e9cdb641dcea009408ce93",
            sha256Hex(expectedPatch))
        val expectedNote = Files.readAllBytes(expected.resolve("standalone-merged.md"))
        val context = ApplicationProvider.getApplicationContext<Application>()
        val directory = Files.createTempDirectory("healthmd-scoped-note-settings-")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val savedZone = TimeZone.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            assertEquals("UTC", ZoneId.systemDefault().id)
            val store = PreferenceDataStoreFactory.create(scope = scope) {
                directory.resolve("export.preferences_pb").toFile()
            }
            val settingsRepo = SettingsRepositoryImpl(store, context)
            settingsRepo.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settingsRepo.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
                dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, createIfMissing = false,
                    injectMarkdownSections = true))
            settingsRepo.updateExportSettings(settings)
            val saved = settingsRepo.getExportSettings()
            assertEquals(settings, saved)
            val nativeClock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val patchInput = DailyNoteInjector().buildScopedNightPatchInput(
                data, saved.dailyNoteInjection, saved.formatCustomization, saved.metricSelection, nativeClock)
            val nativePatch = DailyNoteInjector().prepareScopedNightPatch(patchInput)
            assertArrayEquals(expectedPatch, nativePatch.encodeToByteArray())
            assertEquals(donor.text("record_json_utf8"), patchInput.recordJson)
            assertEquals(donor.text("bases_utf8"), patchInput.bases)
            assertEquals(donor.text("markdown_utf8"), patchInput.markdown)
            assertEquals(listOf("steps"), patchInput.selectedProperties)
            val modes = if (compare) Trial.entries else listOf(Trial.PUBLISHED, Trial.CONCURRENT)
            for (mode in modes) {
                val concurrent = mode == Trial.CONCURRENT
                val invalid = mode == Trial.INVALID_NOTE
                val parentCancel = mode == Trial.PARENT_CANCEL
                val trial = Files.createDirectory(output.resolve(mode.name.lowercase()))
                val seed = if (invalid) initial.decodeToString().replace("daily_capture_v2", "unknown_capture")
                    .encodeToByteArray() else initial
                val host = ForegroundOwnedDocumentsProvider.create(scopedNote = seed, editScopedNoteDuringAggregate = concurrent)
                try {
                    val destination = host.get()
                    val beforeIds = destination.outputIdsByPath()
                    val before = destination.outputBytesByPath()
                    val notePath = "Daily/2026-03-15.md"
                    val aggregatePath = "health/2026-03-15.json"
                    val noteId = beforeIds.getValue(notePath)
                    val aggregateId = beforeIds.getValue(aggregatePath)
                    assertArrayEquals(seed, before.getValue(notePath))
                    val source = mockk<HealthConnectDataProvider>()
                    every { source.providerId } returns "health_connect"
                    every { source.isBeforeFirstUnlock() } returns false
                    coEvery { source.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
                    coEvery { source.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                        assertEquals(listOf(day), arg<List<LocalDate>>(0))
                        assertEquals(ZoneId.of("UTC"), arg<ZoneId>(3))
                        assertEquals(SleepDayAttribution.NIGHT_BEGINS, arg<SleepDayAttribution>(5))
                        listOf(data)
                    }
                    val health = HealthRepositoryImpl(HealthProviderRegistry(source), settingsRepo)
                    var candidates = 0
                    val comparisons = mutableListOf<ScopedNightNoteComparison>()
                    val frames = mutableListOf<JsonObject>()
                    var launched: TypeScriptDailyShadowProcessHost? = null
                    val blocked = if (parentCancel) CompletableDeferred<Unit>() else null
                    val shadow = if (!compare) null else ForegroundScopedNightNoteShadow(prepare = { input ->
                        candidates++
                        assertEquals(patchInput.profile, input.profile)
                        assertEquals(patchInput.recordJson, input.recordJson)
                        assertEquals("UTC", input.calendarTimezone)
                        assertEquals(patchInput.bases, input.bases)
                        assertEquals(patchInput.markdown, input.markdown)
                        assertEquals(patchInput.selectedProperties, input.selectedProperties)
                        assertTrue(input.injectSections)
                        assertTrue(destination.outputModes.isEmpty())
                        assertEquals(beforeIds, destination.outputIdsByPath())
                        assertArrayEquals(seed, destination.outputBytesByPath().getValue(notePath))
                        assertTrue(destination.events.contains("open:$noteId:r"))
                        val planner = NativeTypeScriptScopedNightPatchPlanner(hostFactory = {
                            assertEquals(null, launched)
                            val proc = TypeScriptDailyShadowProcessHost(repository).also { launched = it }
                            object : TypeScriptDailyShadowHostClient by proc {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val response = proc.execute(controlJSON, chunkBase64)
                                    if (Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) {
                                        frames += buildJsonObject {
                                            put("control_utf8", controlJSON)
                                            put("chunk_base64", chunkBase64)
                                            put("response_utf8", response)
                                        }
                                        if (blocked != null && frames.size == 4 &&
                                            Json.parseToJsonElement(controlJSON).jsonObject.text("op") == "commitInput") {
                                            blocked.complete(Unit)
                                            CountDownLatch(1).await()
                                            error("Expected foreground scoped note interruption")
                                        }
                                    }
                                    return response
                                }
                            }
                        })
                        val bytes = planner.prepare(input)
                        assertArrayEquals(expectedPatch, bytes)
                        when (mode) {
                            Trial.MISMATCH -> bytes.copyOf().apply { this[lastIndex] = 0 }
                            Trial.FAILURE -> error("fixed synthetic foreground note comparison failure")
                            else -> bytes
                        }
                    }, evidence = comparisons::add)
                    val exports = ExportRepositoryImpl(FileExportManager(context),
                        MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), settingsRepo,
                        foregroundScopedNightNoteShadow = shadow)
                    val ownerSettings = if (mode == Trial.PRELOADED) saved.copy(executionSleepCaptureContext = nativeClock,
                        executionSleepCaptureAuthorityIsFrozen = true) else saved
                    val orchestrator = ExportOrchestrator(health, exports)
                    val result = when {
                        blocked != null -> {
                            coroutineScope {
                                val operation = async(Dispatchers.Default) {
                                    withInteractiveRouteConsent { orchestrator.exportDates(listOf(day), ownerSettings) }
                                }
                                withTimeout(20_000) { blocked.await() }
                                val reason = "fixed synthetic foreground note cancellation"
                                assertTrue(operation.isActive)
                                operation.cancel(CancellationException(reason))
                                withTimeout(20_000) { operation.join() }
                                val error = runCatching { operation.await() }.exceptionOrNull()
                                assertTrue(error is CancellationException)
                                assertEquals(reason, error?.message)
                                assertTrue(operation.isCancelled && operation.isCompleted)
                            }
                            null
                        }
                        mode == Trial.UNMARKED -> orchestrator.exportDates(listOf(day), ownerSettings)
                        else -> withInteractiveRouteConsent { orchestrator.exportDates(listOf(day), ownerSettings) }
                    }

                    val after = destination.outputBytesByPath()
                    val afterIds = destination.outputIdsByPath()
                    fun record(name: String, bytes: ByteArray) = Files.write(trial.resolve(name), bytes, CREATE_NEW)
                    record("initial-note.md", before.getValue(notePath))
                    record("actual-note.md", after.getValue(notePath))
                    record("actual-aggregate.json", after.getValue(aggregatePath))
                    record("native-patch.md", nativePatch.encodeToByteArray())
                    val evidence = buildJsonObject {
                        put("concurrent", concurrent); put("success_count", result?.successCount); put("total_count", result?.totalCount)
                        put("cancelled", result?.wasCancelled); put("durable", result?.usesDurableFolderJournal)
                        put("failures", JsonArray(result?.failedDateDetails.orEmpty().map { JsonPrimitive(it.reason.name) }))
                        if (compare) {
                            put("case", mode.name); put("parent_cancelled", parentCancel)
                            put("candidate_calls", candidates)
                            put("frames", JsonArray(frames))
                            put("statuses", JsonArray(comparisons.map { JsonPrimitive(it.name) }))
                            put("host", launched?.let { process -> buildJsonObject {
                                put("cancel", process.cancelCalls); put("close", process.closeCalls)
                                put("alive", process.isProcessAlive); put("diagnostic_bytes", process.diagnosticBytes)
                            } } ?: kotlinx.serialization.json.JsonNull)
                        }
                        put("before_ids", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                        put("after_ids", JsonObject(afterIds.mapValues { JsonPrimitive(it.value) }))
                        put("ordered_writes", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                        put("modes", JsonArray(destination.outputModes.map(::JsonPrimitive)))
                        put("events", JsonArray(destination.events.map(::JsonPrimitive)))
                        put("sentinel_sha256", sha256Hex(destination.sentinelBytes()))
                    }
                    record("writer.json", evidence.toString().encodeToByteArray())

                    val writes = when {
                        invalid || parentCancel -> emptyList()
                        concurrent -> listOf(aggregateId)
                        else -> listOf(aggregateId, noteId)
                    }
                    assertEquals(writes, destination.outputDocumentIds)
                    assertEquals(List(writes.size) { "wt" }, destination.outputModes)
                    assertEquals(beforeIds, afterIds)
                    assertArrayEquals(if (writes.isEmpty()) before.getValue(aggregatePath) else aggregate,
                        after.getValue(aggregatePath))
                    val expectedBody = when {
                        invalid || parentCancel -> seed
                        concurrent -> ForegroundOwnedDocumentsProvider.CONCURRENT_SCOPED_NOTE
                        else -> expectedNote
                    }
                    assertArrayEquals(expectedBody, after.getValue(notePath))
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
                    if (parentCancel) {
                        assertEquals(null, result)
                    } else {
                        val completed = checkNotNull(result)
                        val failed = invalid || concurrent
                        assertEquals(1, completed.totalCount); assertEquals(if (failed) 0 else 1, completed.successCount)
                        assertEquals(if (failed) listOf(FailedDateDetail(day, ExportFailureReason.FILE_WRITE_ERROR))
                            else emptyList(), completed.failedDateDetails)
                        assertFalse(completed.wasCancelled); assertFalse(completed.usesDurableFolderJournal)
                    }
                    val noteReads = destination.events.withIndex().filter { it.value == "open:$noteId:r" }.map { it.index }
                    if (writes.isEmpty()) {
                        assertTrue(noteReads.isNotEmpty())
                    } else {
                        assertTrue(noteReads.size >= 2)
                        val aggregateWrite = destination.events.indexOf("open:$aggregateId:wt")
                        assertTrue(aggregateWrite > noteReads.first() && aggregateWrite < noteReads.last())
                    }
                    if (compare) {
                        val expectedStatus = when (mode) {
                            Trial.PUBLISHED, Trial.CONCURRENT -> ScopedNightNoteComparison.MATCHED
                            Trial.MISMATCH -> ScopedNightNoteComparison.DIFFERENT
                            Trial.FAILURE -> ScopedNightNoteComparison.UNAVAILABLE
                            else -> null
                        }
                        assertEquals(listOfNotNull(expectedStatus), comparisons)
                        val expectsHost = expectedStatus != null || parentCancel
                        assertEquals(if (expectsHost) 1 else 0, candidates)
                        assertEquals(if (parentCancel) 4 else if (expectsHost) 7 else 0, frames.size)
                        if (expectsHost) {
                            val process = checkNotNull(launched)
                            assertEquals(if (parentCancel) 1 else 0, process.cancelCalls)
                            assertEquals(1, process.closeCalls)
                            assertFalse(process.isProcessAlive); assertEquals(0L, process.diagnosticBytes)
                        } else assertEquals(null, launched)
                    }
                    coVerify(exactly = 1) { source.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
                    coVerify(exactly = 0) { source.fetchHealthData(any()) }
                } finally {
                    host.shutdown()
                }
            }
        } finally {
            TimeZone.setDefault(savedZone)
            scope.coroutineContext.job.cancelAndJoin()
            directory.toFile().deleteRecursively()
        }
    }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
