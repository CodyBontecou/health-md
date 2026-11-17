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
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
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
    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
