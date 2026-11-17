package com.healthmd.direct

import com.healthmd.data.export.*
import com.healthmd.direct.protocol.ArtifactFormat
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
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Direct UPDATE only; no local/cloud Bases rule, receiver merge or real health authority. */
class DirectUpdateShadowCutTest {
    private val source get() = TypeScriptDailyShadowTestSupport.cases().first { it.id == "steps-only" }
    private class Counters { var fetch = 0; var native = 0; var ids = 0; var observe = 0; var data: HealthData? = null }
    private fun settings(sample: TypeScriptDailyShadowCapturedCase = source) = sample.settings().copy(writeMode = WriteMode.UPDATE)
    private fun producer(c: Counters, configuration: DirectLocalWriteShadowConfiguration?, sample: TypeScriptDailyShadowCapturedCase = source): DirectGeneratedFilesProducer {
        val repository = mockk<HealthRepository>()
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers { c.fetch++; listOf(sample.data()) }
        return DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, _ -> c.native++; c.data = data; LocalDailyAggregatePlanningResult.Legacy },
            localWriteShadow = configuration)
    }
    private fun configuration(c: Counters, mode: DirectLocalShadowWriteMode = DirectLocalShadowWriteMode.DIRECT_UPDATE,
        callback: DirectLocalWriteShadowObserver) = DirectLocalWriteShadowConfiguration(
        DailyAggregateExportIdSource { c.ids++; source.ids() }, callback, mode)
    private suspend fun staged(producer: DirectGeneratedFilesProducer, settings: ExportSettings = settings(), block: (List<ProducedGeneratedFile>) -> Unit) {
        val root = Files.createTempDirectory("healthmd-direct-update-cut-").toFile()
        try { block(producer.produce(root, listOf(source.data().date), settings, requireNotNull(settings.executionSleepCaptureContext))) }
        finally { check(root.deleteRecursively()) }
    }
    private fun exactNative(files: List<ProducedGeneratedFile>, mode: WriteMode = WriteMode.UPDATE) {
        val original = Json.parseToJsonElement(source.text("artifact_plan_utf8")).jsonObject.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(original.map { it.getValue("relative_path").jsonPrimitive.content }, files.map { it.relativePath })
        assertEquals(4, files.size)
        files.zip(original).forEach { (file, expected) ->
            val expectedMode = if (mode == WriteMode.APPEND) FileWriteMode.APPEND
                else if (file.format == ArtifactFormat.MARKDOWN) FileWriteMode.MERGE_MARKDOWN else FileWriteMode.OVERWRITE
            assertEquals(expectedMode, file.writeMode); assertNull(file.scopedNotePolicy)
            assertEquals(4, UUID.fromString(file.artifactId).version())
            assertArrayEquals(Base64.getDecoder().decode(expected.getValue("content_base64").jsonPrimitive.content), file.file.readBytes())
        }
        assertEquals(4, files.map { it.artifactId }.distinct().size)
    }

    @Test fun explicitUpdateCutAndDefaultNullRetainSameCaptureNativeBytesModesAndOwnedDescriptors() = runTest {
        val none = Counters(); staged(producer(none, null), block = { exactNative(it) })
        assertEquals(1, none.fetch); assertEquals(1, none.native); assertEquals(0, none.ids)
        val c = Counters(); var request: FrozenDailyAggregateExportRequest? = null; var native: List<DirectLocalWriteShadowArtifact>? = null
        var before = emptyList<ByteArray>(); var after = emptyList<ByteArray>(); var immutable = false
        val cfg = configuration(c, callback = DirectLocalWriteShadowObserver { captured, incumbent ->
            c.observe++; request = captured; native = incumbent; before = incumbent.map { it.bytes }
            incumbent.forEach { it.bytes.fill(0) }; after = incumbent.map { it.bytes }
            immutable = runCatching { (incumbent as MutableList<*>).clear() }.exceptionOrNull() is UnsupportedOperationException
        })
        staged(producer(c, cfg), block = { exactNative(it) })
        // Every assertion is outside the producer's fault-isolated callback.
        val observed = requireNotNull(request); val incumbent = requireNotNull(native)
        assertSame(c.data, observed.data); assertEquals(ExportEngineMode.shadow, observed.mode); assertNull(observed.suppliedPin)
        assertEquals(AndroidExportProfile.android_frozen_v4, observed.profile); assertTrue(immutable)
        assertEquals(observed.formats.map(observed::relativePath), incumbent.map { it.relativePath })
        incumbent.forEachIndexed { i, item ->
            assertEquals(if (item.format == ArtifactFormat.MARKDOWN) FileWriteMode.MERGE_MARKDOWN else FileWriteMode.OVERWRITE, item.writeMode)
            assertArrayEquals(before[i], after[i]); assertEquals(before[i].size.toULong(), item.byteCount); assertEquals(sha256Hex(before[i]), item.sha256)
        }
        assertEquals(1, c.fetch); assertEquals(1, c.native); assertEquals(1, c.ids); assertEquals(1, c.observe)
    }

    @Test fun modeMismatchAndRetainedAuthoritySkipWhileActiveUpdateFaultsKeepIncumbent() = runTest {
        val skipped = listOf(
            settings() to DirectLocalShadowWriteMode.APPEND,
            settings().copy(writeMode = WriteMode.APPEND) to DirectLocalShadowWriteMode.DIRECT_UPDATE,
            settings().copy(executionEngineAuthorityIsFrozen = true) to DirectLocalShadowWriteMode.DIRECT_UPDATE,
            settings().copy(executionEnginePin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")) to DirectLocalShadowWriteMode.DIRECT_UPDATE,
        )
        for ((settings, mode) in skipped) {
            val c = Counters(); val cfg = configuration(c, mode, DirectLocalWriteShadowObserver { _, _ -> c.observe++ })
            staged(producer(c, cfg), settings) { exactNative(it, settings.writeMode) }
            assertEquals(0, c.ids); assertEquals(0, c.observe); assertEquals(1, c.fetch); assertEquals(1, c.native)
        }
        for (fault in listOf(IllegalStateException("synthetic"), CancellationException("observer-only"))) {
            val c = Counters(); val cfg = configuration(c, callback = DirectLocalWriteShadowObserver { _, _ -> c.observe++; throw fault })
            staged(producer(c, cfg), block = { exactNative(it) })
            assertEquals(1, c.ids); assertEquals(1, c.observe); assertEquals(1, c.fetch); assertEquals(1, c.native)
        }
    }

    @Test fun actualDirectUpdatePlannerFromCutMatchesBothRustPlansAndOriginalNativeStage() = runBlocking {
        val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-direct-update-native-capture-v1.json"))
        assertEquals(UPDATE_FIXTURE_BYTES, bytes.size); assertEquals(UPDATE_FIXTURE_SHA256, sha256Hex(bytes))
        val samples = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray
            .map { TypeScriptDailyShadowCapturedCase(it.jsonObject) }
        assertEquals(2, samples.size)
        val registry = TypeScriptDailyShadowProcessHost().use { TypeScriptDailyShadowTestSupport.registry(it) }
        for (sample in samples) {
            val c = Counters(); var request: FrozenDailyAggregateExportRequest? = null; var registryRequest: FrozenDailyAggregateExportRequest? = null
            var incumbent: List<DirectLocalWriteShadowArtifact>? = null; var plan: ExportArtifactPlan? = null; var failure: Throwable? = null; var registryCalls = 0
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val candidate = NativeTypeScriptDailyShadowPlanner(TypeScriptDailyShadowRegistryProvider { registryCalls++; registryRequest = it; registry },
                TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
            val cfg = DirectLocalWriteShadowConfiguration(DailyAggregateExportIdSource { c.ids++; sample.ids() },
                DirectLocalWriteShadowObserver { captured, native ->
                    c.observe++; request = captured; incumbent = native
                    try { plan = candidate.planDirectUpdate(captured) } catch (error: Throwable) { failure = error; throw error }
                }, DirectLocalShadowWriteMode.DIRECT_UPDATE)
            staged(producer(c, cfg, sample), settings(sample)) { files ->
                assertNull("Direct UPDATE candidate failed", failure)
                val actual = requireNotNull(plan); val observed = requireNotNull(request); val native = requireNotNull(incumbent)
                assertSame(c.data, observed.data); assertSame(observed, registryRequest)
                TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), actual)
                assertEquals(4, files.size); assertEquals(4, native.size)
                assertEquals(observed.formats.map { it.name }, files.map { it.format.name })
                files.zip(actual.items).forEachIndexed { index, (protocol, rendered) ->
                    val markdown = protocol.format == ArtifactFormat.MARKDOWN
                    assertEquals(if (markdown) FileWriteMode.MERGE_MARKDOWN else FileWriteMode.OVERWRITE, protocol.writeMode)
                    assertEquals(if (markdown) ExportArtifactWriteMode.markdown_merge else ExportArtifactWriteMode.overwrite, rendered.writeMode)
                    assertEquals(protocol.relativePath, rendered.relativePath); assertEquals(protocol.relativePath, native[index].relativePath)
                    assertArrayEquals(protocol.file.readBytes(), rendered.content); assertArrayEquals(native[index].bytes, rendered.content)
                    assertEquals(native[index].byteCount, rendered.byteCount); assertEquals(native[index].sha256, rendered.sha256)
                    assertEquals(4, UUID.fromString(protocol.artifactId).version()); assertNotEquals(protocol.artifactId, rendered.artifactId)
                }
            }
            assertEquals(1, c.fetch); assertEquals(1, c.native); assertEquals(1, c.ids); assertEquals(1, c.observe); assertEquals(1, registryCalls)
            val host = hosts.single(); val uploads = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
                sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } + listOf("render_configuration" to sample.text("render_configuration_utf8")) +
                sample.texts("render_batches_utf8").map { "render_batch" to it }
            assertEquals(uploads.size, host.uploads.size)
            uploads.zip(host.uploads).forEach { (expected, actual) -> assertEquals(expected.first, actual.first); assertArrayEquals(expected.second.encodeToByteArray(), actual.second) }
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls); assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
        }
    }
    private companion object {
        const val UPDATE_FIXTURE_BYTES = 48613
        const val UPDATE_FIXTURE_SHA256 = "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588"
    }
}
