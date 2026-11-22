package com.healthmd.migration.plannerconformance

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.MarkdownMerger
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AnalyticalV7FolderOperation
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.security.MessageDigest
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertThrows
import org.junit.Test

class AnalyticalV7BodyPreviewHermesTest {
    @Test fun nativeBodyPreviewMatchesPackagedHermesAndRetires() = verifyPreview(
        "android-v7-body-native-preview-v1.json", 13677,
        "b46c757d1191b177cfaa98cfcfed21e9d79b55d91ebe42e74b071d756fef7be9",
        "renderV7BodyPreview",
    )

    @Test fun nativeExpansionPreviewMatchesPackagedHermesAndRetires() = verifyPreview(
        "android-v7-three-group-native-preview-v1.json", 42076,
        "2f1df1664ae85de2da4e63de33149f3e3b0324850d80670125c3ee5c38262c43",
        "renderV7ExpansionPreview",
    )

    @Test fun nativeFourFormatPreviewMatchesPackagedHermesAndRetires() = verifyPreview(
        "android-v7-four-format-native-preview-v1.json", 60830,
        "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27",
        "renderV7FourFormatPreview",
    )

    @Test fun nativeMetadataPreviewMatchesPackagedHermesAndRetires() = verifyPreview(
        "android-v7-four-format-native-preview-v1.json", 60830,
        "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27",
        "renderV7FourFormatPreview", includeMetadata = true,
    )

    @Test fun nativeAppendPreviewMatchesPackagedHermesAndRetires() = verifyDestination(WriteMode.APPEND)

    @Test fun nativeUpdatePreviewMatchesPackagedHermesAndRetires() = verifyDestination(WriteMode.UPDATE)

    private fun verifyDestination(mode: WriteMode) = verifyPreview(
        "android-v7-four-format-native-preview-v1.json", 60830,
        "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27",
        "renderV7FolderDestinationPreview", includeMetadata = true, mode = mode,
    )

    private fun verifyPreview(
        fixtureName: String,
        size: Int,
        digest: String,
        renderOperation: String,
        includeMetadata: Boolean = false,
        mode: WriteMode = WriteMode.OVERWRITE,
    ) = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.INTERNET))
        fun readFixture(name: String, length: Int, sha256: String): JsonObject {
            val fixture = context.assets.open(name).use { it.readBytes() }
            assertEquals(length, fixture.size)
            assertEquals(sha256, sha(fixture))
            return Json.parseToJsonElement(fixture.decodeToString()).jsonObject
        }
        val corpus = readFixture(fixtureName, size, digest)
        val metadata = if (includeMetadata) readFixture(
            "android-v7-metadata-native-writer-v1.json", 5197,
            "900c2d1e6e338e6cb27976bf58485b61cc1b0e0beaea2ace64e5afa9a8ae697a",
        ) else null
        metadata?.let { assertEquals(digest, it.getValue("base_fixture_sha256").jsonPrimitive.content) }
        fun wire(name: String, document: JsonObject = corpus): String =
            document.getValue(name).jsonObject.getValue("utf8").jsonPrimitive.content
        val destination = if (mode != WriteMode.OVERWRITE) readFixture(
            "android-v7-existing-folder-modes-native-v1.json", 9683,
            "72cb822d09ba11faaa2c1e99d9a81f67ed7fe91567eaf845d3a83fb9af7ff297",
        ) else null
        val destinationCase = destination?.getValue("cases")?.jsonObject?.getValue(mode.name.lowercase())?.jsonObject
        val settingsWire = wire("settings", destinationCase ?: metadata ?: corpus)
        val saved = Json.decodeFromString(ExportSettings.serializer(), settingsWire)
        assertEquals(includeMetadata, saved.includeMetadata)
        assertEquals(mode, saved.writeMode)
        val source = Json.decodeFromString(HealthData.serializer(), wire("capture"))
        val formats = saved.selectedExportFormats.sortedBy { it.ordinal }
        val keys = if (formats.size == 4) listOf("markdown", "bases", "json", "csv") else listOf("json")
        val baseline = destination?.getValue("destination")?.jsonObject?.let { fixture ->
            formats.zip(keys.map { wire(it, fixture) }).toMap()
        }
        val expectedContents = if (formats.size == 4) {
            val previews = corpus.getValue("previews").jsonObject
            keys.map { key -> wire(key, if (key == "markdown" && metadata != null) metadata else previews) }
        } else listOf(wire("preview_v7"))
        val configControl = """{"version":1,"op":"acceptV7BodyPreviewSettings"}"""
        val renderControl = """{"version":1,"op":"$renderOperation"}"""
        val disposeControl = """{"version":1,"op":"disposeSession"}"""
        val baselineControls = if (baseline == null) emptyList() else keys.map { key ->
            """{"version":1,"op":"acceptV7FolderBaseline","format":"$key","present":true}"""
        }
        val expectedControls = listOf(configControl) + baselineControls + listOf(renderControl, disposeControl)
        val expectedFrames = listOf(settingsWire) + baseline.orEmpty().values + listOf(wire("capture"), "")
        var expectedReply: String? = null
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val evidence = mutableListOf<Comparison>()
        val controls = mutableListOf<String>()
        var opened: TypeScriptDailyShadowHostClient? = null
        var closes = 0
        var cancels = 0
        val factory = QualifiedAnalyticalV7FolderShadow.hostFactory(context)
        val observer = checkNotNull(QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
            check(opened == null)
            val host = factory.create().also { opened = it }
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val bytes = Base64.getDecoder().decode(chunkBase64)
                    val index = controls.size
                    assertEquals(expectedControls[index], controlJSON)
                    assertEquals(expectedFrames[index], bytes.decodeToString())
                    controls += controlJSON
                    return host.execute(controlJSON, chunkBase64).also { response ->
                        val result = if (controlJSON == renderControl) checkNotNull(expectedReply) else "null"
                        assertEquals("""{"ok":true,"result":$result}""", response)
                    }
                }
                override fun cancel() { cancels++; host.cancel() }
                override fun close() { closes++; host.close() }
            }
        }, evidence::add))

        fun preview(data: HealthData): ExportPreviewDay {
            val customization = settings.formatCustomization
            val detail = settings.exportDetailSelection()
            val files = formats.map { format ->
                val generated = when (format) {
                    ExportFormat.MARKDOWN -> MarkdownExporter().export(data, settings.includeMetadata,
                        settings.groupByCategory, customization, detail = detail)
                    ExportFormat.OBSIDIAN_BASES -> ObsidianBasesExporter().export(data, customization)
                    ExportFormat.JSON -> JsonExporter().export(data, customization, detail = detail)
                    ExportFormat.CSV -> CsvExporter().export(data, customization, detail = detail)
                }
                val savedContent = baseline?.getValue(format)
                val content = when {
                    savedContent == null -> generated
                    mode == WriteMode.APPEND -> savedContent + "\n" + generated
                    format.fileExtension == "md" -> MarkdownMerger().merge(savedContent, generated)
                    else -> generated
                }
                val name = if (format == ExportFormat.OBSIDIAN_BASES) "${data.date}-bases" else "${data.date}"
                ExportPreviewFile(format, "health/$name.${format.fileExtension}", content.encodeToByteArray().size, content)
            }
            val outputs = destinationCase?.getValue("outputs")?.jsonObject
            if (outputs == null) {
                assertEquals(expectedContents, files.map { it.content })
            } else {
                for ((key, file) in keys.zip(files)) {
                    val expected = outputs.getValue(key).jsonObject
                    assertEquals(expected.getValue("bytes").jsonPrimitive.int, file.byteCount)
                    assertEquals(expected.getValue("sha256").jsonPrimitive.content, sha(file.content.encodeToByteArray()))
                }
            }
            val chunks = files.map { Base64.getEncoder().encodeToString(it.content.encodeToByteArray()) }
            expectedReply = if (formats.size == 4) {
                buildJsonObject { keys.zip(chunks).forEach { (key, chunk) -> put(key, chunk) } }.toString()
            } else JsonPrimitive(chunks.single()).toString()
            return ExportPreviewDay(data.date, files = files)
        }

        observer.observe(AnalyticalV7FolderOperation.PREVIEW, source, settings, preview(source).files, baseline)
        QualifiedAnalyticalV7FolderShadow.withFreshOwner(1, settings, settings, source) { captured ->
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, preview(captured).files, baseline)
        }
        assertEquals(null, opened)

        QualifiedAnalyticalV7FolderShadow.withFreshOwner(1, saved, settings, source) { captured ->
            assertNotSame(source, captured)
            val incumbent = preview(captured)
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, incumbent.files, baseline)
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, incumbent.files, baseline)
        }
        assertEquals(listOf(Comparison.MATCH), evidence)
        assertEquals(expectedControls, controls)
        assertEquals(1, closes)
        assertEquals(0, cancels)
        val closed = assertThrows(HealthMdDailyShadowHost.HostException::class.java) {
            checkNotNull(opened).execute("""{"version":1,"op":"disposeSession"}""", "")
        }
        assertEquals("host_disposed", closed.code)
    }

    private fun sha(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }
}
