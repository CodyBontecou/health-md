package com.healthmd.direct

import com.healthmd.data.export.*
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.nio.file.Files
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Native cut isolation plus one real synthetic Node APPEND planner pair; no provider SDK or real destination. */
class DirectAppendShadowCutTest {
    private val source get() = TypeScriptDailyShadowTestSupport.cases().first { it.id == "steps-only" }
    private fun settings() = source.settings().copy(writeMode = WriteMode.APPEND)
    private class Counters { var fetch = 0; var native = 0; var ids = 0; var observed = 0; var data: HealthData? = null }

    private fun producer(c: Counters, configuration: DirectLocalWriteShadowConfiguration?,
        sample: TypeScriptDailyShadowCapturedCase = source): DirectGeneratedFilesProducer {
        val repository = mockk<HealthRepository>()
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
            c.fetch++; listOf(sample.data())
        }
        return DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, _ ->
                c.native++; c.data = data; LocalDailyAggregatePlanningResult.Legacy
            }, localWriteShadow = configuration)
    }
    private fun config(c: Counters, observer: DirectLocalWriteShadowObserver) = DirectLocalWriteShadowConfiguration(
        DailyAggregateExportIdSource { c.ids++; DailyAggregateExportIds("direct-shadow-request", "direct-shadow-session") }, observer)
    private suspend fun staged(producer: DirectGeneratedFilesProducer, settings: ExportSettings = settings(),
        block: (List<ProducedGeneratedFile>) -> Unit) {
        val root = Files.createTempDirectory("healthmd-direct-append-cut-").toFile()
        try { block(producer.produce(root, listOf(source.data().date), settings, requireNotNull(settings.executionSleepCaptureContext))) }
        finally { check(root.deleteRecursively()) }
    }
    private fun exactIncumbent(files: List<ProducedGeneratedFile>) {
        val expected = Json.parseToJsonElement(source.text("artifact_plan_utf8")).jsonObject.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(expected.map { it.getValue("relative_path").jsonPrimitive.content }, files.map { it.relativePath })
        assertEquals(4, files.size)
        files.zip(expected).forEach { (item, old) ->
            assertEquals(FileWriteMode.APPEND, item.writeMode)
            assertEquals(4, UUID.fromString(item.artifactId).version())
            assertArrayEquals(Base64.getDecoder().decode(old.getValue("content_base64").jsonPrimitive.content), item.file.readBytes())
        }
        assertEquals(4, files.map { it.artifactId }.distinct().size)
    }

    @Test fun defaultNullAndExplicitObservationRetainSameCaptureAndNativeStage() = runTest {
        val disabled = Counters(); staged(producer(disabled, null), block = ::exactIncumbent)
        assertEquals(1, disabled.fetch); assertEquals(1, disabled.native); assertEquals(0, disabled.ids)
        val enabled = Counters()
        var recordedRequest: FrozenDailyAggregateExportRequest? = null
        var recordedIncumbent: List<DirectLocalWriteShadowArtifact>? = null
        var originalBytes = emptyList<ByteArray>(); var bytesAfterMutation = emptyList<ByteArray>()
        var immutableList = false; var immutableFormats = false
        val observer = config(enabled, DirectLocalWriteShadowObserver { request, incumbent ->
            enabled.observed++; recordedRequest = request; recordedIncumbent = incumbent
            originalBytes = incumbent.map { it.bytes }
            incumbent.forEach { it.bytes.fill(0) }
            bytesAfterMutation = incumbent.map { it.bytes }
            immutableList = runCatching { (incumbent as MutableList<*>).clear() }.exceptionOrNull() is UnsupportedOperationException
            immutableFormats = runCatching { (request.formats as MutableList<*>).clear() }.exceptionOrNull() is UnsupportedOperationException
        })
        staged(producer(enabled, observer), block = ::exactIncumbent)
        // Assertions deliberately remain OUTSIDE the fault-isolated observer callback.
        val request = requireNotNull(recordedRequest); val incumbent = requireNotNull(recordedIncumbent)
        assertSame(enabled.data, request.data)
        assertEquals(ExportEngineMode.shadow, request.mode); assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
        assertNull(request.suppliedPin); assertEquals("android-frozen-v4", request.captureContext!!.exportProfileID)
        assertEquals("direct-shadow-request", request.ids.requestId); assertEquals(4, incumbent.size)
        assertEquals(request.formats.map(request::relativePath), incumbent.map { it.relativePath })
        assertTrue("observer artifact list must be immutable", immutableList)
        assertTrue("audited request formats must be immutable", immutableFormats)
        incumbent.forEachIndexed { index, item ->
            assertEquals(FileWriteMode.APPEND, item.writeMode)
            assertEquals(originalBytes[index].size.toULong(), item.byteCount); assertEquals(sha256Hex(originalBytes[index]), item.sha256)
            assertArrayEquals(originalBytes[index], bytesAfterMutation[index])
        }
        assertEquals(1, enabled.fetch); assertEquals(1, enabled.native); assertEquals(1, enabled.ids); assertEquals(1, enabled.observed)
    }

    @Test fun observerAndIdFaultsIncludingActiveFakeCancellationCannotChangeIncumbent() = runTest {
        for (failure in listOf(IllegalStateException("synthetic"), CancellationException("observer-only"))) {
            val c = Counters(); val configuration = config(c, DirectLocalWriteShadowObserver { _, _ -> c.observed++; throw failure })
            staged(producer(c, configuration), block = ::exactIncumbent)
            assertEquals(1, c.fetch); assertEquals(1, c.native); assertEquals(1, c.ids); assertEquals(1, c.observed)
        }
        val c = Counters(); val configuration = DirectLocalWriteShadowConfiguration(DailyAggregateExportIdSource { c.ids++; error("synthetic id fault") },
            DirectLocalWriteShadowObserver { _, _ -> c.observed++ })
        staged(producer(c, configuration), block = ::exactIncumbent)
        assertEquals(1, c.ids); assertEquals(0, c.observed); assertEquals(1, c.fetch); assertEquals(1, c.native)
    }

    @Test fun frozenAuthorityAndNonAppendScopesNeverAllocateShadowIds() = runTest {
        for (settings in listOf(settings().copy(executionEngineAuthorityIsFrozen = true), settings().copy(writeMode = WriteMode.OVERWRITE),
            settings().copy(executionEnginePin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")))) {
            val c = Counters(); val configuration = config(c, DirectLocalWriteShadowObserver { _, _ -> c.observed++ })
            staged(producer(c, configuration), settings) { assertEquals(4, it.size) }
            assertEquals(0, c.ids); assertEquals(0, c.observed); assertEquals(1, c.fetch); assertEquals(1, c.native)
        }
    }

    @Test fun realParentCancellationAndVmFatalStillPropagateBeforeNativeStage() = runTest {
        val parent = Job(); val c = Counters(); val configuration = config(c, DirectLocalWriteShadowObserver { _, _ -> parent.cancel() })
        try { withContext(parent) { staged(producer(c, configuration)) { fail("cancelled callback staged") } }; fail("parent cancellation hidden") }
        catch (_: CancellationException) { assertTrue(parent.isCancelled) }
        val fatal = object : VirtualMachineError("synthetic fatal") { }; val f = Counters()
        try { staged(producer(f, config(f, DirectLocalWriteShadowObserver { _, _ -> throw fatal }))) { fail("fatal callback staged") }; fail("fatal swallowed") }
        catch (error: VirtualMachineError) { assertSame(fatal, error) }
    }
    @Test fun realAppendPlannerFromNativeCutMatchesBothExactRustPlansAndLeavesProtocolStageNative() = runBlocking {
        val fixtureBytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-direct-append-native-capture-v1.json"))
        assertEquals(48433, fixtureBytes.size)
        assertEquals("e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f", sha256Hex(fixtureBytes))
        val fixtures = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject
            .getValue("cases").jsonArray.map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
        assertEquals(2, fixtures.size)
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (sample in fixtures) {
            val c = Counters(); var registryReads = 0
            var recordedRequest: FrozenDailyAggregateExportRequest? = null
            var registryRequest: FrozenDailyAggregateExportRequest? = null
            var nativeArtifacts: List<DirectLocalWriteShadowArtifact>? = null
            var candidatePlan: ExportArtifactPlan? = null
            var candidateFailure: Throwable? = null
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val planner = NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider {
                registryReads++; registryRequest = it; registry
            }, TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
            val configuration = DirectLocalWriteShadowConfiguration(DailyAggregateExportIdSource { c.ids++; sample.ids() },
                DirectLocalWriteShadowObserver { request, incumbent ->
                    c.observed++; recordedRequest = request; nativeArtifacts = incumbent
                    try { candidatePlan = planner.planAppend(request) }
                    catch (error: Throwable) { candidateFailure = error; throw error }
                })
            staged(producer(c, configuration, sample), sample.settings().copy(writeMode = WriteMode.APPEND)) { files ->
                // Every assertion is outside the intentionally fault-isolated callback.
                assertNull("actual append candidate failed", candidateFailure)
                val actual = requireNotNull(candidatePlan); val request = requireNotNull(recordedRequest)
                val incumbent = requireNotNull(nativeArtifacts)
                assertSame(c.data, request.data); assertSame(request, registryRequest)
                TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), actual)
                assertEquals(4, files.size); assertEquals(actual.items.size, incumbent.size)
                assertEquals(request.formats.map { it.name }, files.map { it.format.name })
                files.zip(actual.items).forEachIndexed { index, (protocol, rendered) ->
                    assertEquals(FileWriteMode.APPEND, protocol.writeMode); assertEquals(ExportArtifactWriteMode.append, rendered.writeMode)
                    assertEquals(protocol.relativePath, rendered.relativePath); assertEquals(protocol.relativePath, incumbent[index].relativePath)
                    assertArrayEquals(protocol.file.readBytes(), rendered.content); assertArrayEquals(incumbent[index].bytes, rendered.content)
                    assertEquals(incumbent[index].byteCount, rendered.byteCount); assertEquals(incumbent[index].sha256, rendered.sha256)
                    assertEquals(4, UUID.fromString(protocol.artifactId).version())
                    assertNotEquals("native transport UUID differs from renderer SHA identity", protocol.artifactId, rendered.artifactId)
                }
            }
            assertEquals(1, c.fetch); assertEquals(1, c.native); assertEquals(1, c.ids); assertEquals(1, c.observed); assertEquals(1, registryReads)
            val host = hosts.single()
            val expected = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
                sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                listOf("render_configuration" to sample.text("render_configuration_utf8")) +
                sample.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(expected.size, host.uploads.size)
            expected.zip(host.uploads).forEach { (wanted, upload) -> assertEquals(wanted.first, upload.first); assertArrayEquals(wanted.second.encodeToByteArray(), upload.second) }
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls); assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
        }
    }

}
