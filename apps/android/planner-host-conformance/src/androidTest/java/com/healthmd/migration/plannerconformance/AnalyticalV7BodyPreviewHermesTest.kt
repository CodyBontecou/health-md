package com.healthmd.migration.plannerconformance

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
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

    private fun verifyPreview(
        fixtureName: String,
        size: Int,
        digest: String,
        renderOperation: String,
        includeMetadata: Boolean = false,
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
        val settingsWire = wire("settings", metadata ?: corpus)
        val saved = Json.decodeFromString(ExportSettings.serializer(), settingsWire)
        assertEquals(includeMetadata, saved.includeMetadata)
        val source = Json.decodeFromString(HealthData.serializer(), wire("capture"))
        val formats = saved.selectedExportFormats.sortedBy { it.ordinal }
        val keys = if (formats.size == 4) listOf("markdown", "bases", "json", "csv") else listOf("json")
        val expectedContents = if (formats.size == 4) {
            val previews = corpus.getValue("previews").jsonObject
            keys.map { key -> wire(key, if (key == "markdown" && metadata != null) metadata else previews) }
        } else listOf(wire("preview_v7"))
        val chunks = expectedContents.map { Base64.getEncoder().encodeToString(it.encodeToByteArray()) }
        val rendered = if (formats.size == 4) buildJsonObject { keys.zip(chunks).forEach { (key, chunk) -> put(key, chunk) } }
        else JsonPrimitive(chunks.single())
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
                    val operation = listOf("acceptV7BodyPreviewSettings", renderOperation, "disposeSession")[index]
                    assertEquals("""{"version":1,"op":"$operation"}""", controlJSON)
                    assertEquals(listOf(settingsWire, wire("capture"), "")[index], bytes.decodeToString())
                    controls += operation
                    return host.execute(controlJSON, chunkBase64).also { response ->
                        val result = if (index == 1) rendered.toString() else "null"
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
                val content = when (format) {
                    ExportFormat.MARKDOWN -> MarkdownExporter().export(data, settings.includeMetadata,
                        settings.groupByCategory, customization, detail = detail)
                    ExportFormat.OBSIDIAN_BASES -> ObsidianBasesExporter().export(data, customization)
                    ExportFormat.JSON -> JsonExporter().export(data, customization, detail = detail)
                    ExportFormat.CSV -> CsvExporter().export(data, customization, detail = detail)
                }
                val name = if (format == ExportFormat.OBSIDIAN_BASES) "${data.date}-bases" else "${data.date}"
                ExportPreviewFile(format, "health/$name.${format.fileExtension}", content.encodeToByteArray().size, content)
            }
            assertEquals(expectedContents, files.map { it.content })
            return ExportPreviewDay(data.date, files = files)
        }

        observer.observe(AnalyticalV7FolderOperation.PREVIEW, source, settings, preview(source).files)
        QualifiedAnalyticalV7FolderShadow.withFreshOwner(1, settings, settings, source) { captured ->
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, preview(captured).files)
        }
        assertEquals(null, opened)

        QualifiedAnalyticalV7FolderShadow.withFreshOwner(1, saved, settings, source) { captured ->
            assertNotSame(source, captured)
            val incumbent = preview(captured)
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, incumbent.files)
            observer.observe(AnalyticalV7FolderOperation.PREVIEW, captured, settings, incumbent.files)
        }
        assertEquals(listOf(Comparison.MATCH), evidence)
        assertEquals(3, controls.size)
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
