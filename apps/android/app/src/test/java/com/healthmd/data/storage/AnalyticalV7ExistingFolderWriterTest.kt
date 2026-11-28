package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AnalyticalV7FolderObserver
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class AnalyticalV7ExistingFolderWriterTest {
    @Test fun allModesCompareOnlyCompleteNativePublications() = runBlocking {
        assumeTrue("Requires pinned Node", System.getenv("HEALTHMD_NODE_BINARY") != null)
        val fixtureDir = TypeScriptDailyShadowTestSupport.root().resolve("packages/healthmd-typescript/tests/fixtures")
        fun read(name: String, sha: String): JsonObject {
            val bytes = fixtureDir.resolve(name).toFile().readBytes()
            assertEquals(sha, sha256Hex(bytes))
            return Json.parseToJsonElement(bytes.decodeToString()).jsonObject
        }
        fun JsonObject.wire(key: String) = getValue(key).jsonObject.getValue("utf8").jsonPrimitive.content
        val capture = read("android-v7-four-format-native-preview-v1.json",
            "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27")
        val oracle = read("android-v7-existing-folder-modes-native-v1.json",
            "72cb822d09ba11faaa2c1e99d9a81f67ed7fe91567eaf845d3a83fb9af7ff297")
        val data = Json.decodeFromString(HealthData.serializer(), capture.wire("capture"))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val context = ApplicationProvider.getApplicationContext<Context>()
        val formats = listOf("markdown", "bases", "json", "csv")
        for (mode in WriteMode.entries) {
            val overwrite = mode == WriteMode.OVERWRITE
            val row = if (overwrite) capture else oracle.getValue("cases").jsonObject.getValue(mode.name.lowercase()).jsonObject
            val settings = Json.decodeFromString(ExportSettings.serializer(), row.wire("settings"))
            assertEquals(mode, settings.writeMode)
            val paths = settings.selectedExportFormats.sortedBy { it.ordinal }.map { settings.aggregateRelativePath(data.date, it) }
            val baselines = paths.zip(formats.map { oracle.getValue("destination").jsonObject.wire(it).encodeToByteArray() }).toMap()
            val outputs = row.getValue(if (overwrite) "previews" else "outputs").jsonObject
            val expected = paths.zip(formats.map { outputs.getValue(it).jsonObject }).toMap()
            fun assertPublished(path: String, bytes: ByteArray) {
                val output = expected.getValue(path)
                assertEquals(output.getValue("bytes").jsonPrimitive.int, bytes.size)
                assertEquals(output.getValue("sha256").jsonPrimitive.content, sha256Hex(bytes))
            }
            for (scenario in listOf("match", "host unavailable", "cancelled diagnostic", "second write refused")) {
                val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
                try {
                    val provider = controller.get()
                    provider.seedExistingOutputBytes(baselines)
                    val ids = provider.outputIdsByPath()
                    if (scenario == "second write refused") provider.refuseWritesAt(paths[1])
                    var captures = 0
                    val health = mockk<HealthRepository>()
                    coEvery { health.resolveCaptureContext(any(), any()) } returns clock
                    coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                        assertEquals(listOf(data.date), firstArg<List<LocalDate>>())
                        captures++
                        listOf(data)
                    }
                    every { health.isBeforeFirstUnlock() } returns false
                    val preferences = mockk<SettingsRepository>()
                    coEvery { preferences.getExportFolderUri() } returns ForegroundOwnedDocumentsProvider.TREE_URI
                    var attempts = 0
                    val evidence = mutableListOf<Comparison>()
                    val comparison = checkNotNull(QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
                        if (scenario == "host unavailable") error("Synthetic host unavailable")
                        TypeScriptDailyShadowProcessHost(v7Folder = true)
                    }, evidence::add))
                    val observer = AnalyticalV7FolderObserver { operation, captured, settings, files, baseline ->
                        attempts++
                        assertEquals(paths.map(ids::getValue), provider.outputDocumentIds)
                        val installed = provider.outputBytesByPath()
                        for (path in paths) assertPublished(path, installed.getValue(path))
                        if (scenario == "cancelled diagnostic") throw CancellationException("Synthetic comparison cancelled")
                        comparison.observe(operation, captured, settings, files, baseline)
                    }
                    val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                        CsvExporter(), ObsidianBasesExporter(), preferences, analyticalV7FolderObserver = observer)
                    val result = withInteractiveRouteConsent {
                        ExportOrchestrator(health, repository).exportDates(listOf(data.date), settings)
                    }
                    assertEquals(1, captures)
                    assertEquals(ids, provider.outputIdsByPath())
                    assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
                    if (overwrite) assertTrue(provider.events.none { it.startsWith("open:") && it.endsWith(":r") })
                    val installed = provider.outputBytesByPath()
                    if (scenario == "second write refused") {
                        assertFalse(result.isFullSuccess)
                        assertEquals(0, attempts)
                        assertTrue(evidence.isEmpty())
                        assertEquals(listOf(ids.getValue(paths.first())), provider.outputDocumentIds)
                        assertPublished(paths.first(), installed.getValue(paths.first()))
                        for (path in paths.drop(1)) assertArrayEquals(baselines.getValue(path), installed.getValue(path))
                    } else {
                        assertTrue(result.isFullSuccess)
                        assertEquals(1, attempts)
                        val expectedEvidence = when (scenario) {
                            "match" -> listOf(Comparison.MATCH)
                            "host unavailable" -> listOf(Comparison.FAILED)
                            else -> emptyList()
                        }
                        assertEquals(expectedEvidence, evidence)
                        for (path in paths) assertPublished(path, installed.getValue(path))
                    }
                } finally {
                    controller.shutdown()
                }
            }
        }
    }
}
