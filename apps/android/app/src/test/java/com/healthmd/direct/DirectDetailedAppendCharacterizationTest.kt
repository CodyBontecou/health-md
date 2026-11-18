package com.healthmd.direct

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.nio.file.Files
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** One synthetic capture through the actual fallback, observer and native staging. */
class DirectDetailedAppendCharacterizationTest {
    @Test fun frozenStepDetailAppendMatchesRustThroughTheExplicitCandidateAndKeepsNativeStaging() = runTest {
        val root = TypeScriptDailyShadowTestSupport.root()
        val bytes = Files.readAllBytes(root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-step-detail-native-capture-v1.json"))
        assertEquals(30631, bytes.size)
        assertEquals("8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1", sha256Hex(bytes))
        val record = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            .getValue("cases").jsonArray.map { it.jsonObject }.single { it.getValue("id").jsonPrimitive.content == "steps-granular" }
        val sample = TypeScriptDailyShadowCapturedCase(record)
        val data = sample.data()
        val settings = sample.settings().copy(writeMode = WriteMode.APPEND)
        val context = requireNotNull(settings.executionSleepCaptureContext)
        var fetches = 0
        var plannerCalls = 0
        var nativeInput: HealthData? = null
        var policyCalls = 0
        var shadowIds = 0
        var shadowCalls = 0
        var registryReads = 0
        var candidateRequest: FrozenDailyAggregateExportRequest? = null
        var observed: List<DirectLocalWriteShadowArtifact>? = null
        var candidate: ExportArtifactPlan? = null
        var candidateFailure: Exception? = null
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val derivedBytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-step-detail-append-capture-v1.json"))
        assertEquals(8793, derivedBytes.size)
        assertEquals("c5ea61a2b2a0e36c68f560e99fa4ada871bdcd48f5c2847129ad026271b11812", sha256Hex(derivedBytes))
        val derived = TypeScriptDailyShadowCapturedCase(Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(derivedBytes))
            .jsonObject.getValue("cases").jsonArray.single().jsonObject)
        val registry = TypeScriptDailyShadowProcessHost(root).use { TypeScriptDailyShadowTestSupport.registry(it, root) }
        val candidatePlanner = NativeTypeScriptDailyShadowPlanner(
            TypeScriptDailyShadowRegistryProvider {
                registryReads++
                assertSame(candidateRequest, it)
                registry
            },
            TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost(root).also(hosts::add) },
        )
        val repository = mockk<HealthRepository>()
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
            fetches++
            assertEquals(listOf(data.date), firstArg<List<java.time.LocalDate>>())
            assertTrue(arg<Boolean>(2))
            listOf(data)
        }
        val actualPlanner = AndroidDailyAggregateExportPlanner(
            nativePlanner = TypeScriptDailyShadowTestSupport.nativePlanner(),
            policyResolver = LocalExportEnginePolicyResolver { profile ->
                policyCalls++
                assertEquals(AndroidExportProfile.android_frozen_v4, profile)
                ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile, ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
            },
            rustPlanner = DailyAggregateRustPlanner { error("Non-overwrite guard must return Legacy before Rust") },
        )
        val observedRealPlanner = LocalDailyAggregateExportPlanner { captured, frozen ->
            plannerCalls++
            nativeInput = captured
            val selection = actualPlanner.plan(captured, frozen)
            assertSame(LocalDailyAggregatePlanningResult.Legacy, selection)
            selection
        }
        val producer = DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(),
            CsvExporter(), ObsidianBasesExporter(), dailyAggregatePlanner = observedRealPlanner,
            localWriteShadow = DirectLocalWriteShadowConfiguration(
                DailyAggregateExportIdSource { shadowIds++; sample.ids() },
                DirectLocalWriteShadowObserver { request, native ->
                    shadowCalls++
                    candidateRequest = request
                    observed = native
                    try { candidate = candidatePlanner.planAppend(request) }
                    catch (error: Exception) { candidateFailure = error; throw error }
                }, DirectLocalShadowWriteMode.APPEND))
        val owned = Files.createTempDirectory("healthmd-direct-detailed-append-").toFile()
        try {
            val files = producer.produce(owned, listOf(data.date), settings, context)
            assertEquals(1, files.size)
            val file = files.single()
            assertEquals(ArtifactFormat.JSON, file.format)
            assertEquals(FileWriteMode.APPEND, file.writeMode)
            assertNull(file.scopedNotePolicy)
            assertEquals(4, UUID.fromString(file.artifactId).version())
            val original = sample.plan().getValue("items").jsonArray.single().jsonObject
            assertEquals(original.getValue("relative_path").jsonPrimitive.content, file.relativePath)
            assertArrayEquals(Base64.getDecoder().decode(original.getValue("content_base64").jsonPrimitive.content), file.file.readBytes())
            assertEquals(original.getValue("sha256").jsonPrimitive.content, sha256Hex(file.file.readBytes()))
            assertNull("candidate failed during the isolated observer", candidateFailure)
            val plan = requireNotNull(candidate)
            TypeScriptDailyShadowTestSupport.assertPlan(derived.plan(), plan, 1)
            val protocolInput = requireNotNull(observed).single()
            val artifact = plan.items.single()
            assertEquals(data, nativeInput)
            assertSame(nativeInput, requireNotNull(candidateRequest).data)
            assertEquals(file.relativePath, protocolInput.relativePath)
            assertEquals(file.writeMode, protocolInput.writeMode)
            assertEquals(file.format, protocolInput.format)
            assertEquals(artifact.sha256, protocolInput.sha256)
            assertEquals(artifact.byteCount, protocolInput.byteCount)
            assertArrayEquals(file.file.readBytes(), artifact.content)
            assertArrayEquals(protocolInput.bytes, artifact.content)
            assertNotEquals(file.artifactId, artifact.artifactId)
            assertEquals(1, fetches)
            assertEquals(1, plannerCalls)
            assertEquals(1, policyCalls)
            assertEquals(1, shadowIds)
            assertEquals(1, shadowCalls)
            assertEquals(1, registryReads)
        } finally {
            check(owned.deleteRecursively())
        }
        val host = hosts.single()
        val uploads = listOf("semantic_configuration" to derived.text("semantic_configuration_utf8")) +
            derived.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to derived.text("render_configuration_utf8")) +
            derived.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(uploads.size, host.uploads.size)
        uploads.zip(host.uploads).forEach { (expected, actual) ->
            assertEquals(expected.first, actual.first)
            assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
        }
        val semantic = ByteArrayOutputStream()
        host.semanticReads.forEach { (offset, bytes) ->
            assertEquals(semantic.size(), offset)
            semantic.write(bytes)
        }
        assertArrayEquals(derived.text("semantic_result_utf8").encodeToByteArray(), semantic.toByteArray())
        assertEquals(1, host.closeCalls)
        assertEquals(0, host.cancelCalls)
        assertEquals(0L, host.diagnosticBytes)
        assertFalse(host.isProcessAlive)

        val failure = runCatching {
            candidatePlanner.planDirectUpdate(requireNotNull(candidateRequest))
        }.exceptionOrNull()
        assertTrue(failure is TypeScriptDailyShadowException)
        assertEquals(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED, (failure as TypeScriptDailyShadowException).reason)
        assertEquals(1, registryReads)
        assertEquals(1, hosts.size)
    }
}
