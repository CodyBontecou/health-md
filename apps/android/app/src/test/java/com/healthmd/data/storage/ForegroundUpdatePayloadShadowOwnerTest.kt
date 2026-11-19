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
import kotlinx.coroutines.async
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
class ForegroundUpdatePayloadShadowOwnerTest {
    @Test fun actualFreshUpdateComparesFourGeneratedPayloadsBeforeEachNativeRead(): Unit = runBlocking { exercise(Mode.MATCH) }
    @Test fun unmarkedPreloadedAndEquivalentTemplateStayNative(): Unit = runBlocking {
        exercise(Mode.UNMARKED); exercise(Mode.PRELOADED); exercise(Mode.EQUIVALENT_TEMPLATE)
    }
    @Test fun retainedRegistryPinKeepsNativeUpdateFailClosedWithoutCandidate(): Unit = runBlocking { exercise(Mode.RETAINED_PIN) }
    @Test fun retainedLegacyRegistryPinKeepsNativeUpdateBytesWithoutCandidate(): Unit = runBlocking { exercise(Mode.RETAINED_LEGACY_PIN) }
    @Test fun openedHostFailureKeepsExactFirstNativeUpdate(): Unit = runBlocking { exercise(Mode.HOST_FAILURE) }
    @Test fun actualParentCancellationAtOpenedHostLeavesAllDocumentsUntouched(): Unit = runBlocking { exercise(Mode.PARENT_CANCEL) }

    @Test fun freshMarkAloneCannotForgePreparedGeneratedPayloadRole(): Unit = runBlocking {
        assumeTrue(System.getenv("HEALTHMD_COMPARE_FOREGROUND_UPDATE_PAYLOAD") == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val sample = TypeScriptDailyShadowTestSupport.cases(TypeScriptDailyShadowTestSupport.root()).single { it.id == "steps-body-bmi" }
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = sample.settings().copy(writeMode = WriteMode.UPDATE, executionSleepCaptureContext = clock)
        val request = FrozenDailyAggregateExportRequest.capture(sample.data(), settings,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids())
        val native = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        var factories = 0
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.updatePayloadObserver(
            enabled = true, candidate = { factories++; error("Missing prepared role cannot allocate") },
            evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
        ))
        QualifiedForegroundTypeScriptShadow.withOwnerDay(sample.data().date, freshSingleDay = true) {
            observer.observe(request, native)
        }
        assertEquals(0, factories); assertTrue(evidence.isEmpty())
    }

    private enum class Mode { MATCH, UNMARKED, PRELOADED, EQUIVALENT_TEMPLATE, RETAINED_PIN, RETAINED_LEGACY_PIN, HOST_FAILURE, PARENT_CANCEL }
    private class InjectedPayloadHostFailure : IllegalStateException("fixed synthetic raw-payload host failure")

    private suspend fun exercise(mode: Mode) {
        assumeTrue("Explicit synthetic native repeated UPDATE compatibility only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_UPDATE_PAYLOAD") == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_UPDATE_PAYLOAD_OUTPUT")))
        require(Files.isDirectory(parent))
        val output = Files.createDirectory(parent.resolve(mode.name.lowercase()))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(property)
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        System.setProperty(property, library.toString())
        try {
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
            val baseSettings = sample.settings().copy(writeMode = WriteMode.UPDATE,
                executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val retainedPin = if (mode in setOf(Mode.RETAINED_PIN, Mode.RETAINED_LEGACY_PIN)) {
                val core = com.healthmd.core.HealthMdCoreService()
                val profile = AndroidExportProfile.android_frozen_v4
                val ready = core.checkReadiness()
                val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                val engine = if (mode == Mode.RETAINED_LEGACY_PIN) ExportEngineMode.legacy else ExportEngineMode.shadow
                ExportEnginePin.create(engine, profile, "UTC", ready, registry).copy(
                    registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u,
                ).also { pin ->
                    val old = core.getMetricRegistryAtAuthority(profile.coreProfile, pin.registryVersion, pin.registrySha256)
                    assertTrue(ExportEnginePinValidator().validate(pin, ready, old).isCompatible)
                }
            } else null
            val initial = when (mode) {
                Mode.RETAINED_PIN, Mode.RETAINED_LEGACY_PIN -> baseSettings.copy(executionEnginePin = retainedPin, executionEngineAuthorityIsFrozen = true)
                Mode.PRELOADED -> baseSettings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                Mode.EQUIVALENT_TEMPLATE -> baseSettings.copy(filenameFormat = "{year}-{month}-{day}")
                else -> baseSettings
            }
            assertFalse(AndroidDailyAggregateExportPlanner.supportsNonLegacy(initial))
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
            if (retainedPin != null) {
                Files.write(output.resolve("native-engine-pin.json"), ExportEnginePinCodec.encodeCanonical(retainedPin).encodeToByteArray(), CREATE_NEW)
            }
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
                val operationCount = if (mode == Mode.MATCH) 3 else 1
                for (phase in 0 until operationCount) {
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
                    val boundaryFailures = mutableListOf<Throwable>()
                    fun checked(block: () -> Unit) {
                        try { block() } catch (error: Throwable) { boundaryFailures += error; throw error }
                    }
                    var candidates = 0
                    var registryReads = 0
                    var observerCalls = 0
                    var comparisonIds = 0
                    var rawPlan: ExportArtifactPlan? = null
                    var candidatePlan: ExportArtifactPlan? = null
                    val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                    val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
                    val frames = mutableListOf<JsonObject>()
                    val blocked = kotlinx.coroutines.CompletableDeferred<Unit>()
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
                        assertEquals(if (mode == Mode.PRELOADED) 0 else 1, contexts)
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
                            checked {
                                assertEquals(sample.data(), data)
                                assertEquals(WriteMode.UPDATE, settings.writeMode)
                                assertEquals(clock, settings.executionSleepCaptureContext)
                                assertEquals(retainedPin, settings.executionEnginePin)
                                assertEquals(retainedPin != null, settings.executionEngineAuthorityIsFrozen)
                                assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
                            }
                            actualPlanner.plan(data, settings).also { selected ->
                                checked {
                                    if (mode == Mode.RETAINED_PIN) assertTrue(selected is LocalDailyAggregatePlanningResult.Failed)
                                    else assertSame(LocalDailyAggregatePlanningResult.Legacy, selected)
                                }
                            }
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
                        legacyForegroundUpdatePayloadShadowObserver = DailyAggregateTypeScriptShadowObserver { request, native ->
                            observerCalls++
                            checked {
                                assertTrue(provider.events.isEmpty()); assertTrue(provider.outputModes.isEmpty())
                                assertEquals(4, generated.size)
                                TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), native, 4)
                            }
                            rawPlan = native
                            val qualified = checkNotNull(QualifiedForegroundTypeScriptShadow.updatePayloadObserver(
                                enabled = true,
                                candidate = {
                                    candidates++
                                    checked { assertTrue(provider.events.isEmpty()); assertTrue(provider.outputModes.isEmpty()) }
                                    val core = com.healthmd.core.HealthMdCoreService()
                                    val planner = NativeTypeScriptDailyShadowPlanner(
                                        registryProvider = {
                                            registryReads++
                                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                                        },
                                        hostFactory = {
                                            val process = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                                            object : TypeScriptDailyShadowHostClient {
                                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                                    val ordinal = frames.size
                                                    Files.write(phaseOutput.resolve("host-control-$ordinal.json"), controlJSON.encodeToByteArray(), CREATE_NEW)
                                                    Files.write(phaseOutput.resolve("host-chunk-$ordinal.txt"), chunkBase64.encodeToByteArray(), CREATE_NEW)
                                                    val response = process.execute(controlJSON, chunkBase64)
                                                    Files.write(phaseOutput.resolve("host-response-$ordinal.json"), response.encodeToByteArray(), CREATE_NEW)
                                                    frames += buildJsonObject {
                                                        put("control_utf8", controlJSON); put("chunk_base64", chunkBase64); put("response_utf8", response)
                                                    }
                                                    if (Json.parseToJsonElement(controlJSON).jsonObject.text("op") == "beginInput" &&
                                                        mode in setOf(Mode.HOST_FAILURE, Mode.PARENT_CANCEL)) {
                                                        checked { assertTrue(Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) }
                                                        if (mode == Mode.PARENT_CANCEL) {
                                                            blocked.complete(Unit)
                                                            java.util.concurrent.CountDownLatch(1).await()
                                                            error("Owning cancellation barrier unexpectedly returned")
                                                        }
                                                        throw InjectedPayloadHostFailure()
                                                    }
                                                    return response
                                                }
                                                override fun cancel() = process.cancel()
                                                override fun close() = process.close()
                                            }
                                        },
                                    )
                                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                                        checked {
                                            assertEquals(sample.data(), supplied.data)
                                            assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                                            assertNull(supplied.suppliedPin)
                                        }
                                        planner.plan(supplied).also { candidatePlan = it }
                                    }
                                },
                                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
                            ))
                            qualified.observe(request, native)
                        },
                        legacyForegroundUpdatePayloadShadowIds = DailyAggregateExportIdSource { comparisonIds++; sample.ids() },
                    )
                    val orchestrator = ExportOrchestrator(health, repository)
                    if (mode == Mode.PARENT_CANCEL) {
                        kotlinx.coroutines.coroutineScope {
                            val operation = async(kotlinx.coroutines.Dispatchers.Default) {
                                withInteractiveRouteConsent { orchestrator.exportDates(listOf(sample.data().date), initial) }
                            }
                            kotlinx.coroutines.withTimeout(10_000) { blocked.await() }
                            assertTrue(operation.isActive)
                            operation.cancel(kotlinx.coroutines.CancellationException("fixed owning update payload cancellation"))
                            try {
                                kotlinx.coroutines.withTimeout(10_000) { operation.await() }
                                fail("Owning parent cancellation was swallowed")
                            } catch (_: kotlinx.coroutines.CancellationException) {
                                assertTrue(operation.isCancelled); assertTrue(operation.isCompleted)
                            }
                        }
                        Files.write(phaseOutput.resolve("cancelled-documents.json"), documentsJson(provider.outputBytesByPath()).toString().encodeToByteArray(), CREATE_NEW)
                        Files.write(phaseOutput.resolve("cancelled-host-prefix.json"), JsonArray(frames).toString().encodeToByteArray(), CREATE_NEW)
                        Files.write(phaseOutput.resolve("cancelled-observation.json"), buildJsonObject {
                            put("contexts", contexts); put("captures", captures); put("selections", selections)
                            put("payload_ids", comparisonIds); put("observer_calls", observerCalls)
                            put("candidates", candidates); put("registry_reads", registryReads); put("hosts", hosts.size)
                            put("generated_count", generated.size); put("evidence_count", evidence.size)
                            put("host_close_calls", hosts.singleOrNull()?.closeCalls)
                            put("host_cancel_calls", hosts.singleOrNull()?.cancelCalls)
                            put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                        }.toString().encodeToByteArray(), CREATE_NEW)
                        boundaryFailures.firstOrNull()?.let { throw it }
                        assertEquals(sequence.getValue("initial_documents"), documentsJson(provider.outputBytesByPath()))
                        assertTrue(provider.events.isEmpty()); assertTrue(provider.outputModes.isEmpty())
                        assertEquals(listOf(1, 1, 1, 1, 1, 1, 1), listOf(contexts, captures, selections, comparisonIds, observerCalls, candidates, registryReads))
                        assertEquals(4, generated.size); assertTrue(evidence.isEmpty()); assertNull(candidatePlan)
                        val host = hosts.single()
                        assertEquals(1, host.cancelCalls); assertEquals(1, host.closeCalls); assertFalse(host.isProcessAlive)
                        assertEquals(0L, host.diagnosticBytes)
                        assertEquals(listOf("open", "beginInput"), frames.map { Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") })
                        return
                    }
                    val result = if (mode == Mode.UNMARKED) orchestrator.exportDates(listOf(sample.data().date), initial)
                        else withInteractiveRouteConsent { orchestrator.exportDates(listOf(sample.data().date), initial) }
                    if (mode == Mode.RETAINED_PIN) {
                        Files.write(phaseOutput.resolve("retained-pin.json"), ExportEnginePinCodec.encodeCanonical(checkNotNull(retainedPin)).encodeToByteArray(), CREATE_NEW)
                        Files.write(phaseOutput.resolve("refused-documents.json"), documentsJson(provider.outputBytesByPath()).toString().encodeToByteArray(), CREATE_NEW)
                        Files.write(phaseOutput.resolve("retained-refusal.json"), buildJsonObject {
                            put("success_count", result.successCount); put("total_count", result.totalCount)
                            put("contexts", contexts); put("captures", captures); put("selections", selections)
                            put("payload_ids", comparisonIds); put("observer_calls", observerCalls)
                            put("candidates", candidates); put("registry_reads", registryReads); put("hosts", hosts.size)
                            put("generated_count", generated.size); put("evidence_count", evidence.size)
                            put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                        }.toString().encodeToByteArray(), CREATE_NEW)
                        assertEquals(0, result.successCount); assertEquals(1, result.totalCount)
                        assertEquals(listOf(FailedDateDetail(sample.data().date, ExportFailureReason.FILE_WRITE_ERROR)), result.failedDateDetails)
                        boundaryFailures.firstOrNull()?.let { throw it }
                        assertEquals(sequence.getValue("initial_documents"), documentsJson(provider.outputBytesByPath()))
                        assertTrue(provider.events.isEmpty()); assertTrue(provider.outputModes.isEmpty()); assertTrue(generated.isEmpty())
                        assertEquals(listOf(if (mode == Mode.PRELOADED) 0 else 1, 1, 1), listOf(contexts, captures, selections))
                        assertEquals(listOf(0, 0, 0, 0, 0, 0, 0), listOf(nativePlans, rustPlans, shadowIds, shadowCallbacks, comparisonIds, candidates, registryReads))
                        assertEquals(0, observerCalls); assertTrue(evidence.isEmpty()); assertTrue(hosts.isEmpty())
                        return
                    }
                    val after = provider.outputBytesByPath()
                    Files.write(phaseOutput.resolve("written-documents.json"), documentsJson(after).toString().encodeToByteArray(), CREATE_NEW)
                    Files.write(phaseOutput.resolve("observation.json"), buildJsonObject {
                        put("context_reads", contexts); put("capture_calls", captures); put("legacy_selections", selections)
                        put("native_plan_calls", nativePlans); put("rust_plan_calls", rustPlans)
                        put("shadow_ids", shadowIds); put("shadow_callbacks", shadowCallbacks)
                        put("payload_ids", comparisonIds); put("payload_observer_calls", observerCalls)
                        put("payload_candidates", candidates); put("payload_registry_reads", registryReads)
                        put("payload_hosts", hosts.size); put("payload_evidence", evidence.size)
                        put("success_count", result.successCount); put("total_count", result.totalCount)
                        put("was_cancelled", result.wasCancelled)
                        put("generated_formats", JsonArray(generated.keys.map { JsonPrimitive(it.name) }))
                        put("output_modes", JsonArray(provider.outputModes.map(::JsonPrimitive)))
                        put("output_document_ids", JsonArray(provider.outputDocumentIds.map(::JsonPrimitive)))
                        put("provider_events", JsonArray(provider.events.map(::JsonPrimitive)))
                        put("document_ids", JsonObject(provider.outputIdsByPath().mapValues { JsonPrimitive(it.value) }))
                        put("sentinel_base64", Base64.getEncoder().encodeToString(provider.sentinelBytes()))
                    }.toString().encodeToByteArray(), CREATE_NEW)
                    boundaryFailures.firstOrNull()?.let { throw it }
                    assertTrue(result.isFullSuccess); assertFalse(result.wasCancelled)
                    assertEquals(listOf(if (mode == Mode.PRELOADED) 0 else 1, 1, 1), listOf(contexts, captures, selections))
                    assertEquals(listOf(0, 0, 0, 0), listOf(nativePlans, rustPlans, shadowIds, shadowCallbacks))
                    val observed = mode in setOf(Mode.MATCH, Mode.HOST_FAILURE)
                    assertEquals(List(4) { if (observed) 1 else 0 }, listOf(comparisonIds, observerCalls, candidates, registryReads))
                    if (observed) {
                        val host = hosts.single()
                        assertEquals(1, host.closeCalls); assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                        if (mode == Mode.MATCH) {
                            assertEquals(0, host.cancelCalls)
                            host.uploads.forEach { (_, bytes) ->
                                val sent = TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
                                assertFalse(sent.contains("Personal synthetic preamble stays owned by the user."))
                                assertFalse(sent.contains("mood: focused"))
                                assertFalse(sent.contains("Owner-authored synthetic journal stays unchanged."))
                            }
                            TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), checkNotNull(candidatePlan), 4)
                            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                            Files.write(phaseOutput.resolve("accepted-generated-payload-trace.json"), buildJsonObject {
                                put("role", "new_generated_payloads_only")
                                put("native_destination_mode", "UPDATE")
                                put("frames", JsonArray(frames)); put("packet_count", frames.size)
                                put("native_raw_plan", planJson(checkNotNull(rawPlan)))
                                put("candidate_plan", planJson(checkNotNull(candidatePlan)))
                                put("uploads", JsonArray(host.uploads.mapIndexed { index, (kind, bytes) -> buildJsonObject {
                                    put("ordinal", index); put("kind", kind); put("utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                                } }))
                            }.toString().encodeToByteArray(), CREATE_NEW)
                        } else {
                            assertEquals(1, host.cancelCalls); assertNull(candidatePlan)
                            assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE, (evidence.single() as TypeScriptDailyShadowEvidence.Failed).reason)
                            Files.write(phaseOutput.resolve("failed-host-prefix.json"), JsonArray(frames).toString().encodeToByteArray(), CREATE_NEW)
                        }
                    } else { assertTrue(hosts.isEmpty()); assertTrue(evidence.isEmpty()); assertTrue(frames.isEmpty()); assertNull(candidatePlan) }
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
        } finally {
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
        }
    }

    private fun planJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema); put("artifact_plan_version", plan.artifactPlanVersion.toInt())
        put("request_id", plan.requestId); put("session_id", plan.sessionId); put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId); put("relative_path", item.relativePath)
            put("media_type", item.mediaType); put("write_mode", item.writeMode.name)
            put("byte_count", item.byteCount.toInt()); put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }

    private fun documentsJson(documents: Map<String, ByteArray>): JsonObject = JsonObject(documents.mapValues { (_, bytes) ->
        buildJsonObject {
            put("byte_count", bytes.size); put("sha256", sha256Hex(bytes))
            put("content_base64", Base64.getEncoder().encodeToString(bytes))
        }
    })
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
}
