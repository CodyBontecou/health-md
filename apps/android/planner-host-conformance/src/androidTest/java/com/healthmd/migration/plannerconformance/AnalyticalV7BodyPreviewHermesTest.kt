package com.healthmd.migration.plannerconformance

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.data.export.JsonExporter
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7PreviewShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7PreviewShadow.Comparison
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

    private fun verifyPreview(fixtureName: String, size: Int, digest: String, renderOperation: String) = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.INTERNET))
        val fixture = context.assets.open(fixtureName).use { it.readBytes() }
        assertEquals(size, fixture.size)
        assertEquals(digest, sha(fixture))
        val corpus = Json.parseToJsonElement(fixture.decodeToString()).jsonObject
        fun wire(name: String): String = corpus.getValue(name).jsonObject.getValue("utf8").jsonPrimitive.content
        val saved = Json.decodeFromString(ExportSettings.serializer(), wire("settings"))
        val source = Json.decodeFromString(HealthData.serializer(), wire("capture"))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val evidence = mutableListOf<Comparison>()
        val controls = mutableListOf<String>()
        var opened: TypeScriptDailyShadowHostClient? = null
        var closes = 0
        var cancels = 0
        val factory = QualifiedAnalyticalV7PreviewShadow.hostFactory(context)
        val observer = checkNotNull(QualifiedAnalyticalV7PreviewShadow.observer(TypeScriptDailyShadowHostFactory {
            check(opened == null)
            val host = factory.create().also { opened = it }
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val bytes = Base64.getDecoder().decode(chunkBase64)
                    val index = controls.size
                    val operation = listOf("acceptV7BodyPreviewSettings", renderOperation, "disposeSession")[index]
                    assertEquals("""{"version":1,"op":"$operation"}""", controlJSON)
                    assertEquals(listOf(wire("settings"), wire("capture"), "")[index], bytes.decodeToString())
                    controls += operation
                    return host.execute(controlJSON, chunkBase64).also { response ->
                        val expected = if (index == 1) Base64.getEncoder().encodeToString(wire("preview_v7").encodeToByteArray()) else null
                        assertEquals(if (expected == null) """{"ok":true,"result":null}""" else """{"ok":true,"result":"$expected"}""", response)
                    }
                }
                override fun cancel() { cancels++; host.cancel() }
                override fun close() { closes++; host.close() }
            }
        }, evidence::add))

        fun preview(data: HealthData): ExportPreviewDay {
            val content = JsonExporter().export(data, settings.formatCustomization,
                detail = settings.exportDetailSelection())
            assertEquals(wire("preview_v7"), content)
            return ExportPreviewDay(data.date, files = listOf(
                ExportPreviewFile(ExportFormat.JSON, "health/${data.date}.json", content.encodeToByteArray().size, content),
            ))
        }

        observer.observe(source, settings, preview(source))
        QualifiedAnalyticalV7PreviewShadow.withFreshOwner(1, settings, settings, source) { captured ->
            observer.observe(captured, settings, preview(captured))
        }
        assertEquals(null, opened)

        QualifiedAnalyticalV7PreviewShadow.withFreshOwner(1, saved, settings, source) { captured ->
            assertNotSame(source, captured)
            val incumbent = preview(captured)
            observer.observe(captured, settings, incumbent)
            observer.observe(captured, settings, incumbent)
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
