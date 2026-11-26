package com.healthmd.direct

import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.data.export.*
import com.healthmd.direct.protocol.*
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.HealthRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Real incumbent JNI + packaged synthetic Node; no SDK/destination/receiver admission. */
class DirectScopedNightPatchShadowCutTest {
    @Before fun incumbentLibrary() {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Explicit native host JNI required", library != null && Files.isRegularFile(Path.of(library)))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", requireNotNull(library))
    }
    private class Counts { var capture = 0; var aggregate = 0; var observed = 0 }
    private val source get() = TypeScriptDailyShadowTestSupport.cases().first { it.id == "steps-only" }
    private fun settings(sample: TypeScriptDailyShadowCapturedCase = source, sections: Boolean = false, create: Boolean = false) =
        sample.settings().copy(dailyNoteInjection = sample.settings().dailyNoteInjection.copy(enabled = true,
            folderPath = "Daily", filenamePattern = "{date}", createIfMissing = create, injectMarkdownSections = sections))
    private fun producer(c: Counts, observer: DirectScopedNightPatchShadowObserver?, sample: TypeScriptDailyShadowCapturedCase = source): DirectGeneratedFilesProducer {
        val repository = mockk<HealthRepository>()
        coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
            c.capture++; listOf(sample.data())
        }
        return DirectGeneratedFilesProducer(repository, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> c.aggregate++; LocalDailyAggregatePlanningResult.Legacy },
            scopedNightPatchShadow = observer)
    }
    private suspend fun staged(p: DirectGeneratedFilesProducer, s: ExportSettings = settings(), scoped: Int? = 1,
        block: (List<ProducedGeneratedFile>) -> Unit) {
        val root = Files.createTempDirectory("healthmd-direct-scoped-night-cut-").toFile()
        try { block(p.produce(root, listOf(source.data().date), s, requireNotNull(s.executionSleepCaptureContext), scopedNoteVersion = scoped)) }
        finally { check(root.deleteRecursively()) }
    }

    @Test fun analyticalV5ScopedDirectPatchMatchesPinnedFixture() = runTest {
        val original = settings(sections = true, create = true)
        val analytical = original.copy(
            exportFormats = emptySet(),
            formatCustomization = original.formatCustomization.copy(
                compatibilitySchemaProfile = CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5,
            ),
            executionSleepCaptureContext = requireNotNull(original.executionSleepCaptureContext)
                .copy(exportProfileID = "android-analytical-v5"),
        )
        val counts = Counts()
        staged(producer(counts, observer = null), analytical) { files ->
            val note = files.single()
            assertEquals("Daily/2026-03-15.md", note.relativePath)
            assertEquals(ArtifactFormat.MARKDOWN, note.format)
            assertEquals(FileWriteMode.MERGE_MARKDOWN_PRESERVING_PREAMBLE, note.writeMode)
            assertEquals(ScopedDailyNotePolicy(1, "android-analytical-v5", "2026-03-15", "UTC", true, true), note.scopedNotePolicy)
            val fixture = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "apps/cli/crates/healthmd-client/tests/fixtures/android-analytical-v5-scoped-note.md",
            ))
            assertEquals(666, fixture.size)
            assertEquals("ad1c9ff5dcec9b4840a2ecb4ad7c7bfcc32c13c3a20aa1b492f6f677fc4ae78a", sha256Hex(fixture))
            assertArrayEquals(fixture, note.file.readBytes())
        }
        assertEquals(1, counts.capture)
    }
    private fun fixtures(): List<JsonObject> {
        val bytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/scoped-night-note-native-inputs-v1.json"))
        assertEquals(14353, bytes.size)
        assertEquals("eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5", sha256Hex(bytes))
        return Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
            .also { assertEquals(8, it.size) }
    }
    private fun assertInput(expected: JsonObject, input: ScopedNightPatchInput) {
        assertEquals(CoreMetricRegistryProfile.ANDROID_FROZEN_V4, input.profile)
        assertEquals(expected.text("record_json_utf8"), input.recordJson)
        assertEquals(expected.text("calendar_timezone"), input.calendarTimezone)
        assertEquals(expected.text("bases_utf8"), input.bases); assertEquals(expected.text("markdown_utf8"), input.markdown)
        assertEquals(expected.getValue("selected_properties").jsonArray.map { it.jsonPrimitive.content }, input.selectedProperties)
        assertEquals(expected.getValue("inject_sections").jsonPrimitive.boolean, input.injectSections)
    }
    private fun assertFiles(files: List<ProducedGeneratedFile>, sample: TypeScriptDailyShadowCapturedCase, expected: JsonObject,
        s: ExportSettings): ProducedGeneratedFile {
        assertEquals(5, files.size)
        val originals = sample.plan().getValue("items").jsonArray.map { it.jsonObject }
        files.take(4).zip(originals).forEach { (file, old) ->
            assertEquals(old.text("relative_path"), file.relativePath)
            assertArrayEquals(Base64.getDecoder().decode(old.text("content_base64")), file.file.readBytes())
            assertEquals(FileWriteMode.OVERWRITE, file.writeMode); assertNull(file.scopedNotePolicy)
        }
        val note = files.last(); assertEquals("Daily/2026-03-15.md", note.relativePath)
        assertEquals(ArtifactFormat.MARKDOWN, note.format); assertEquals(FileWriteMode.MERGE_MARKDOWN_PRESERVING_PREAMBLE, note.writeMode)
        assertEquals(ScopedDailyNotePolicy(1, "android-frozen-v4", "2026-03-15", "UTC",
            s.dailyNoteInjection.createIfMissing, s.dailyNoteInjection.injectMarkdownSections), note.scopedNotePolicy)
        assertArrayEquals(expected.text("actual_patch_utf8").encodeToByteArray(), note.file.readBytes())
        assertEquals(expected.text("actual_patch_sha256"), sha256Hex(note.file.readBytes()))
        files.forEach { assertEquals(4, UUID.fromString(it.artifactId).version()) }
        assertEquals(5, files.map { it.artifactId }.distinct().size)
        return note
    }
    @Test fun eightActualNativeTuplesCompareThroughPackagedHostWithoutChangingStage() = runBlocking {
        val samples = TypeScriptDailyShadowTestSupport.cases().associateBy { it.id }
        for (expected in fixtures()) {
            val sample = samples.getValue(expected.text("source_capture_id")); val sections = expected.getValue("inject_sections").jsonPrimitive.boolean
            val s = settings(sample, sections, expected.getValue("create_if_missing").jsonPrimitive.boolean)
            assertEquals(expected.text("capture_utf8"), sample.text("capture_utf8"))
            val c = Counts(); val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val planner = NativeTypeScriptScopedNightPatchPlanner(TypeScriptDailyShadowHostFactory { TypeScriptDailyShadowProcessHost().also(hosts::add) })
            var recorded: ScopedNightPatchInput? = null; var incumbent: DirectScopedNightPatchShadowArtifact? = null
            var candidate: ByteArray? = null; var candidateFailure: Throwable? = null; var originalBytes = byteArrayOf(); var afterMutation = byteArrayOf()
            val p = producer(c, DirectScopedNightPatchShadowObserver { input, old ->
                c.observed++; recorded = input; incumbent = old; originalBytes = old.bytes
                old.bytes.fill(0); afterMutation = old.bytes
                try { candidate = planner.prepare(input) } catch (error: Throwable) { candidateFailure = error; throw error }
            }, sample)
            staged(p, s) { files ->
                // Assertions outside callback: observer faults, including AssertionError, are isolated by design.
                assertNull("actual packaged candidate failed", candidateFailure)
                val input = requireNotNull(recorded); val old = requireNotNull(incumbent); val actual = requireNotNull(candidate)
                assertInput(expected, input); val note = assertFiles(files, sample, expected, s)
                assertArrayEquals(note.file.readBytes(), actual); assertArrayEquals(originalBytes, afterMutation)
                assertArrayEquals(note.file.readBytes(), old.bytes); assertEquals(note.relativePath, old.relativePath)
                assertEquals(note.format, old.format); assertEquals(note.writeMode, old.writeMode); assertEquals(note.scopedNotePolicy, old.policy)
                assertEquals(actual.size.toULong(), old.byteCount); assertEquals(sha256Hex(actual), old.sha256)
            }
            assertEquals(1, c.capture); assertEquals(1, c.aggregate); assertEquals(1, c.observed)
            val host = hosts.single(); assertEquals(1, host.uploads.size); assertEquals("scoped_note_input", host.uploads.single().first)
            assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls); assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
        }
    }
    @Test fun defaultNullAndObserverOnlyFaultsPreserveOldPatchAndNativeIdentity() = runTest {
        val expected = fixtures().first { it.text("case_id") == "steps-only-sections-false-create-false" }
        for (fault in listOf<Throwable?>(null, IllegalStateException("synthetic"), CancellationException("observer-only"), AssertionError("observer-only"))) {
            val c = Counts(); val observer = fault?.let { DirectScopedNightPatchShadowObserver { _, _ -> c.observed++; throw it } }
            staged(producer(c, observer)) { assertFiles(it, source, expected, settings()) }
            assertEquals(1, c.capture); assertEquals(1, c.aggregate); assertEquals(if (fault == null) 0 else 1, c.observed)
        }
    }
    @Test fun unsupportedNegotiationAndFrozenAuthorityNeverInvokeObserver() = runTest {
        for ((s, version) in listOf(settings().copy(executionEngineAuthorityIsFrozen = true) to 1,
            settings().copy(executionEnginePin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")) to 1,
            settings(create = true) to null)) {
            val c = Counts(); staged(producer(c, DirectScopedNightPatchShadowObserver { _, _ -> c.observed++ }), s, version) { assertTrue(it.isNotEmpty()) }
            assertEquals(0, c.observed); assertEquals(1, c.capture); assertEquals(1, c.aggregate)
        }
    }
    @Test fun actualParentCancellationAndVmFatalPropagateBeforeStage() = runTest {
        val parent = Job(); val c = Counts()
        try { withContext(parent) { staged(producer(c, DirectScopedNightPatchShadowObserver { _, _ -> parent.cancel() })) { fail("cancelled observer staged") } }; fail("cancel swallowed") }
        catch (_: CancellationException) { assertTrue(parent.isCancelled) }
        val fatal = object : VirtualMachineError("synthetic") { }; val f = Counts()
        try { staged(producer(f, DirectScopedNightPatchShadowObserver { _, _ -> throw fatal })) { fail("fatal staged") }; fail("fatal swallowed") }
        catch (error: VirtualMachineError) { assertSame(fatal, error) }
    }
    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content
}
