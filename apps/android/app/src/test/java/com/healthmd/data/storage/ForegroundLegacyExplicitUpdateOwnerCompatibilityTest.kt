package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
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

/** Native compatibility of explicit UPDATE calls over owned existing notes; no new renderer/observer authority. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundLegacyExplicitUpdateOwnerCompatibilityTest {
    @Test fun threeExplicitUpdatesMatchObservedLegacySequenceAndKeepOwnedDocuments(): Unit = runBlocking {
        assumeTrue("Explicit synthetic native repeated UPDATE compatibility only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_EXPLICIT_UPDATE") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_EXPLICIT_UPDATE_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { !it.findAny().isPresent })
        val root = TypeScriptDailyShadowTestSupport.root()
        val fixtureBytes = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-foreground-update-explicit-repeat-native-v1.json"))
        assertEquals(22302, fixtureBytes.size)
        assertEquals("1a93952282640cfc6ea50e56d5082f07fe3a9e73061e4655fc4f2a64319f8518", sha256Hex(fixtureBytes))
        val sequence = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject
        assertEquals("healthmd.synthetic_native_explicit_update_legacy_sequence", sequence.text("schema"))
        val expectedOperations = sequence.getValue("operations").jsonArray.map { it.jsonObject }
        assertEquals(3, expectedOperations.size)
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        val expected = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
        val paths = expected.map { it.text("relative_path") }
        assertEquals(listOf("health/2026-03-15.md", "health/2026-03-15-bases.md",
            "health/2026-03-15.json", "health/2026-03-15.csv"), paths)
        val initial = sample.settings().copy(writeMode = WriteMode.UPDATE,
            executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        assertNull(initial.executionEnginePin)
        assertFalse(initial.executionEngineAuthorityIsFrozen)
        assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(initial))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val seed = """
            ---
            date: 2000-01-01
            type: personal-note
            mood: focused
            steps: -1
            ---

            Personal synthetic preamble stays owned by the user.

            ## Activity

            - old synthetic activity

            ## Journal

            Owner-authored synthetic journal stays unchanged.
        """.trimIndent() + "\n"
        Files.write(output.resolve("source-input.json"), buildJsonObject {
            put("capture_utf8", sample.text("capture_utf8"))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), initial))
            put("existing_markdown_utf8", seed)
            put("canonical_payload_plan_utf8", sample.text("artifact_plan_utf8"))
            put("calendar_time_zone", "UTC"); put("sleep_day_attribution", "NIGHT_BEGINS")
        }.toString().encodeToByteArray(), CREATE_NEW)
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
        try {
            val provider = controller.get()
            val context = ApplicationProvider.getApplicationContext<Context>()
            val beforeIds = provider.outputIdsByPath()
            assertEquals(paths.toSet(), beforeIds.keys)
            val tree = Uri.parse(ForegroundOwnedDocumentsProvider.TREE_URI)
            // Seed only this provider's two already-owned Markdown files via its existing writer API.
            for (path in paths.take(2)) {
                val uri = DocumentsContract.buildDocumentUriUsingTree(tree, beforeIds.getValue(path))
                checkNotNull(context.contentResolver.openOutputStream(uri, "wt")).use {
                    it.write(seed.encodeToByteArray())
                }
            }
            provider.events.clear(); provider.outputModes.clear(); provider.outputDocumentIds.clear()
            val initialBytes = provider.outputBytesByPath()
            Files.write(output.resolve("initial-documents.json"), documentsJson(initialBytes).toString().encodeToByteArray(), CREATE_NEW)
            assertEquals(sequence.getValue("initial_documents"), documentsJson(initialBytes))
            for (phase in 0..2) {
                val phaseOutput = Files.createDirectory(output.resolve("phase-$phase"))
                provider.events.clear(); provider.outputModes.clear(); provider.outputDocumentIds.clear()
                var contexts = 0
                var captures = 0
                var selections = 0
                var nativePlans = 0
                var rustPlans = 0
                var shadowIds = 0
                var shadowCallbacks = 0
                val generated = linkedMapOf<ExportFormat, String>()
                fun capture(format: ExportFormat, text: String): String {
                    check(generated.put(format, text) == null)
                    Files.write(phaseOutput.resolve("generated-${format.name.lowercase()}.bin"), text.encodeToByteArray(), CREATE_NEW)
                    return text
                }
                val markdown = spyk(MarkdownExporter())
                val bases = spyk(ObsidianBasesExporter())
                val json = spyk(JsonExporter())
                val csv = spyk(CsvExporter())
                every { markdown.export(any(), any(), any(), any(), any(), any()) } answers {
                    capture(ExportFormat.MARKDOWN, callOriginal())
                }
                every { bases.export(any(), any()) } answers { capture(ExportFormat.OBSIDIAN_BASES, callOriginal()) }
                every { json.export(any(), any(), any(), any(), any()) } answers { capture(ExportFormat.JSON, callOriginal()) }
                every { csv.export(any(), any(), any(), any()) } answers { capture(ExportFormat.CSV, callOriginal()) }
                val health = mockk<HealthRepository>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(any(), any()) } coAnswers { contexts++; clock }
                coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    captures++
                    assertEquals(1, contexts)
                    assertEquals(listOf(sample.data().date), arg<List<java.time.LocalDate>>(0))
                    assertEquals(clock.zoneId, arg<ZoneId>(3)); assertFalse(arg<Boolean>(2))
                    assertFalse(arg<ExportDetailSelection>(6).any)
                    listOf(sample.data())
                }
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
                val actualPlanner = AndroidDailyAggregateExportPlanner(
                    nativePlanner = DailyAggregateNativePlanBuilder { nativePlans++; error("Ordinary UPDATE is legacy-owned") },
                    rustPlanner = DailyAggregateRustPlanner { rustPlans++; error("Ordinary UPDATE must not call Rust planning") },
                    idSource = DailyAggregateExportIdSource { shadowIds++; error("Ordinary UPDATE must not allocate planning IDs") },
                    typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                        shadowCallbacks++; error("Ordinary UPDATE has no aggregate shadow admission")
                    },
                )
                val repository = ExportRepositoryImpl(FileExportManager(context), markdown, json, csv, bases, preferences,
                    dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, settings ->
                        selections++
                        assertEquals(sample.data(), data)
                        assertEquals(WriteMode.UPDATE, settings.writeMode)
                        assertEquals(clock, settings.executionSleepCaptureContext)
                        assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
                        actualPlanner.plan(data, settings).also { assertSame(LocalDailyAggregatePlanningResult.Legacy, it) }
                    },
                    legacyForegroundShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                        shadowCallbacks++; error("UPDATE must refuse the overwrite observer before allocation")
                    },
                    legacyForegroundShadowIds = DailyAggregateExportIdSource {
                        shadowIds++; error("UPDATE must not allocate comparison IDs")
                    },
                    legacyForegroundAppendShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                        shadowCallbacks++; error("UPDATE must not select the APPEND observer")
                    },
                )
                val result = withInteractiveRouteConsent {
                    ExportOrchestrator(health, repository).exportDates(listOf(sample.data().date), initial)
                }
                val after = provider.outputBytesByPath()
                Files.write(phaseOutput.resolve("written-documents.json"), documentsJson(after).toString().encodeToByteArray(), CREATE_NEW)
                Files.write(phaseOutput.resolve("observation.json"), buildJsonObject {
                    put("context_reads", contexts); put("capture_calls", captures); put("legacy_selections", selections)
                    put("native_plan_calls", nativePlans); put("rust_plan_calls", rustPlans)
                    put("shadow_ids", shadowIds); put("shadow_callbacks", shadowCallbacks)
                    put("success_count", result.successCount); put("total_count", result.totalCount)
                    put("was_cancelled", result.wasCancelled)
                    put("generated_formats", JsonArray(generated.keys.map { JsonPrimitive(it.name) }))
                    put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    put("output_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                    put("document_ids", JsonObject(provider.outputIdsByPath().mapValues { JsonPrimitive(it.value) }))
                    put("sentinel_base64", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
                }.toString().encodeToByteArray(), CREATE_NEW)
                assertTrue(result.isFullSuccess); assertFalse(result.wasCancelled)
                assertEquals(listOf(1, 1, 1), listOf(contexts, captures, selections))
                assertEquals(listOf(0, 0, 0, 0), listOf(nativePlans, rustPlans, shadowIds, shadowCallbacks))
                assertEquals(listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV), generated.keys.toList())
                expected.zip(generated.values).forEach { (item, text) ->
                    assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), text.encodeToByteArray())
                }
                assertEquals(beforeIds, provider.outputIdsByPath())
                assertEquals(List(4) { "wt" }, provider.outputModes)
                assertEquals(paths.map(beforeIds::getValue), provider.outputDocumentIds)
                val expectedOpens = paths.flatMap { path ->
                    val id = beforeIds.getValue(path)
                    listOf("open:$id:r", "open:$id:wt")
                }
                assertEquals(expectedOpens, provider.events.filter { it.startsWith("open:") })
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                val merged = TypeScriptDailyShadowTestSupport.strictUtf8(after.getValue(paths[0]))
                val mergedBases = TypeScriptDailyShadowTestSupport.strictUtf8(after.getValue(paths[1]))
                for (text in listOf(merged, mergedBases)) {
                    assertTrue(text.contains("mood: focused"))
                    assertTrue(text.contains("date: 2026-03-15")); assertFalse(text.contains("date: 2000-01-01"))
                    assertTrue(text.contains("steps: 1234")); assertFalse(text.contains("steps: -1"))
                    assertTrue(text.contains("Personal synthetic preamble stays owned by the user."))
                    assertTrue(text.contains("## Journal\n\nOwner-authored synthetic journal stays unchanged."))
                }
                assertFalse(merged.contains("old synthetic activity"))
                assertTrue(merged.contains("## Body"))
                // Bases' regenerated document has no sections. Incumbent merge keeps its existing body.
                assertTrue(mergedBases.contains("old synthetic activity"))
                assertArrayEquals(generated.getValue(ExportFormat.JSON).encodeToByteArray(), after.getValue(paths[2]))
                assertArrayEquals(generated.getValue(ExportFormat.CSV).encodeToByteArray(), after.getValue(paths[3]))
                // Compatibility of distinct explicit user actions, not a retry/fixed-point assertion.
                val expectedOperation = expectedOperations[phase]
                assertEquals(phase + 1, expectedOperation.getValue("explicit_action").jsonPrimitive.int)
                val expectedDocuments = expectedOperation.getValue("documents").jsonObject
                assertEquals(paths.toSet(), expectedDocuments.keys)
                for (path in paths) {
                    val exact = expectedDocuments.getValue(path).jsonObject
                    val bytes = after.getValue(path)
                    assertEquals(exact.getValue("byte_count").jsonPrimitive.int, bytes.size)
                    assertEquals(exact.text("sha256"), sha256Hex(bytes))
                    assertArrayEquals(Base64.getDecoder().decode(exact.text("content_base64")), bytes)
                }
                assertEquals(sequence.getValue("provider_events"), JsonArray(provider.events.map(::JsonPrimitive)))
                assertEquals(sequence.getValue("output_modes"), JsonArray(provider.outputModes.map(::JsonPrimitive)))
                assertEquals(sequence.getValue("output_document_ids"), JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
            }
        } catch (error: Throwable) {
            Files.write(output.resolve("failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
            throw error
        } finally {
            controller.shutdown()
        }
    }

    @Test fun previewAndExplicitUpdateMatchOnIndependentSavedPreimages(): Unit = runBlocking {
        assumeTrue("Explicit synthetic foreground UPDATE preview/commit comparison only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_UPDATE_EFFECT") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_UPDATE_EFFECT_OUTPUT")))
        require(output.toRealPath() == output && Files.isDirectory(output) &&
            Files.list(output).use { !it.findAny().isPresent })
        val root = TypeScriptDailyShadowTestSupport.root()
        val fixture = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-foreground-update-explicit-repeat-native-v1.json",
        ))
        assertEquals(22302, fixture.size)
        assertEquals("1a93952282640cfc6ea50e56d5082f07fe3a9e73061e4655fc4f2a64319f8518", sha256Hex(fixture))
        val sequence = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixture)).jsonObject
        assertEquals("healthmd.synthetic_native_explicit_update_legacy_sequence", sequence.text("schema"))
        val steps = sequence.getValue("operations").jsonArray.mapIndexed { index, value ->
            value.jsonObject.let {
                assertEquals(index + 1, it.getValue("explicit_action").jsonPrimitive.int)
                it.getValue("documents").jsonObject
            }
        }
        assertEquals(3, steps.size)
        val preimages = listOf(sequence.getValue("initial_documents").jsonObject) + steps.dropLast(1)
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        val day = sample.data().date
        val paths = listOf("health/$day.md", "health/$day-bases.md", "health/$day.json", "health/$day.csv")
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val initial = sample.settings().copy(writeMode = WriteMode.UPDATE,
            executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        assertNull(initial.executionEnginePin)
        assertFalse(initial.executionEngineAuthorityIsFrozen)
        assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(initial))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)

        suspend fun observeOwnedClone(
            parent: Path, name: String, preimage: JsonObject, expected: JsonObject, previewOnly: Boolean,
        ): JsonObject {
            val lane = Files.createDirectory(parent.resolve(name))
            val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
            try {
                val provider = controller.get()
                val context = ApplicationProvider.getApplicationContext<Context>()
                val ids = provider.outputIdsByPath()
                assertEquals(paths.toSet(), ids.keys)
                assertEquals(paths.toSet(), preimage.keys)
                val tree = Uri.parse(ForegroundOwnedDocumentsProvider.TREE_URI)
                for (path in paths) {
                    val fixtureItem = preimage.getValue(path).jsonObject
                    val bytes = Base64.getDecoder().decode(fixtureItem.text("content_base64"))
                    val target = DocumentsContract.buildDocumentUriUsingTree(tree, ids.getValue(path))
                    checkNotNull(context.contentResolver.openOutputStream(target, "wt")).use { it.write(bytes) }
                }
                assertEquals(preimage, documentsJson(provider.outputBytesByPath()))
                provider.events.clear(); provider.outputModes.clear(); provider.outputDocumentIds.clear()
                var contexts = 0
                var captures = 0
                var legacyPlans = 0
                val health = mockk<HealthRepository>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(any(), any()) } coAnswers { contexts++; clock }
                coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
                coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                    captures++
                    assertEquals(1, contexts)
                    assertEquals(listOf(day), arg<List<java.time.LocalDate>>(0))
                    assertEquals(clock.zoneId, arg<ZoneId>(3))
                    assertFalse(arg<Boolean>(2))
                    assertFalse(arg<ExportDetailSelection>(6).any)
                    listOf(sample.data())
                }
                val preferences = mockk<SettingsRepository>()
                coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
                val planner = AndroidDailyAggregateExportPlanner(
                    nativePlanner = DailyAggregateNativePlanBuilder { error("UPDATE chose a native plan") },
                    rustPlanner = DailyAggregateRustPlanner { error("UPDATE chose a Rust plan") },
                    idSource = DailyAggregateExportIdSource { error("UPDATE allocated a planning ID") },
                    typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                        error("UPDATE chose an aggregate shadow observer")
                    },
                )
                val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(),
                    JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                    dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, settings ->
                        assertEquals(sample.data(), data)
                        assertEquals(WriteMode.UPDATE, settings.writeMode)
                        assertEquals(clock, settings.executionSleepCaptureContext)
                        assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
                        planner.plan(data, settings).also {
                            assertSame(LocalDailyAggregatePlanningResult.Legacy, it)
                            legacyPlans++
                        }
                    })
                val orchestrator = ExportOrchestrator(health, repository)
                val effect = withInteractiveRouteConsent {
                    if (previewOnly) {
                        val preview = orchestrator.previewDates(listOf(day), initial)
                        assertEquals(1, preview.previewedDateCount)
                        assertFalse(preview.isTruncated)
                        val item = preview.days.single()
                        assertEquals(day, item.date)
                        assertNull(item.failureReason)
                        assertTrue(item.sideEffects.isEmpty())
                        assertEquals(paths, item.files.map { it.relativePath })
                        assertEquals(formats, item.files.map { it.format })
                        documentsJson(item.files.associate { file ->
                            assertEquals(0, file.previewOmittedByteCount)
                            val bytes = file.content.encodeToByteArray()
                            assertEquals(file.byteCount, bytes.size)
                            file.relativePath to bytes
                        })
                    } else {
                        val result = orchestrator.exportDates(listOf(day), initial)
                        assertTrue(result.isFullSuccess)
                        assertFalse(result.wasCancelled)
                        assertFalse(result.usesDurableFolderJournal)
                        assertTrue(result.retryFolderOperationIds.isEmpty())
                        documentsJson(provider.outputBytesByPath())
                    }
                }
                val actualStore = documentsJson(provider.outputBytesByPath())
                Files.write(lane.resolve("effect.json"), effect.toString().encodeToByteArray(), CREATE_NEW)
                Files.write(lane.resolve("stored-documents.json"), actualStore.toString().encodeToByteArray(), CREATE_NEW)
                Files.write(lane.resolve("observation.json"), buildJsonObject {
                    put("capture_contexts", contexts)
                    put("captures", captures)
                    put("legacy_plans", legacyPlans)
                    put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                    put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    put("output_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    put("document_ids", JsonObject(provider.outputIdsByPath().mapValues { JsonPrimitive(it.value) }))
                    put("sentinel_sha256", sha256Hex(provider.sentinelBytes()))
                }.toString().encodeToByteArray(), CREATE_NEW)
                assertEquals(listOf(1, 1, 1), listOf(contexts, captures, legacyPlans))
                assertEquals(ids, provider.outputIdsByPath())
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                val events = provider.events.filter { it.startsWith("open:") }
                if (previewOnly) {
                    assertTrue(provider.outputModes.isEmpty())
                    assertTrue(provider.outputDocumentIds.isEmpty())
                    assertEquals(paths.map { "open:${ids.getValue(it)}:r" }, events)
                    assertEquals(preimage, actualStore)
                } else {
                    assertEquals(sequence.getValue("provider_events"), JsonArray(provider.events.map(::JsonPrimitive)))
                    assertEquals(sequence.getValue("output_modes"), JsonArray(provider.outputModes.map(::JsonPrimitive)))
                    assertEquals(sequence.getValue("output_document_ids"), JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                    assertEquals(expected, actualStore)
                }
                assertEquals(expected, effect)
                return effect
            } finally {
                controller.shutdown()
            }
        }

        try {
            for ((index, preimage) in preimages.withIndex()) {
                val phase = Files.createDirectory(output.resolve("preimage-$index"))
                val expected = steps[index]
                val preview = observeOwnedClone(phase, "preview", preimage, expected, previewOnly = true)
                val written = observeOwnedClone(phase, "write", preimage, expected, previewOnly = false)
                assertEquals(preview, written)
            }
        } catch (error: Throwable) {
            Files.write(output.resolve("failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
            throw error
        }
    }

    private fun documentsJson(documents: Map<String, ByteArray>): JsonObject = JsonObject(documents.mapValues { (_, bytes) ->
        buildJsonObject {
            put("byte_count", bytes.size); put("sha256", sha256Hex(bytes))
            put("content_base64", Base64.getEncoder().encodeToString(bytes))
        }
    })
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
}
