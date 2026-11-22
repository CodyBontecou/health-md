package com.healthmd.export

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7BodyPreviewShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7BodyPreviewShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AnalyticalV7BodyPreviewShadowTest {
    @Test fun nativePreviewOwnsMatchMismatchRefusalAndUnqualifiedRequests() = runTest {
        val fixture = ExportSignatureFixtures.syntheticDayV7
        val source = HealthData(fixture.date, body = fixture.body)
        val date = source.date
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val saved = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeMetadata = false, formatCustomization = FormatCustomization.analyticalDefault())
            .withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)
        val captured = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val exporter = JsonExporter()
        val expected = exporter.export(source, saved.formatCustomization, detail = saved.exportDetailSelection())
        val evidence = mutableListOf<Comparison>()
        val manager = mockk<FileExportManager>()
        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getExportFolderUri() } returns null
        val health = mockk<HealthRepository>()
        var offered = source
        coEvery { health.resolveCaptureContext(any(), any()) } returns clock
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            listOf(offered.copy(date = firstArg<List<java.time.LocalDate>>().single()))
        }
        every { health.isBeforeFirstUnlock() } returns false
        var hosts = 0
        var closes = 0
        var cancels = 0
        var candidate = expected
        val observer = QualifiedAnalyticalV7BodyPreviewShadow.observer(TypeScriptDailyShadowHostFactory {
            hosts++
            object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val chunk = Base64.getDecoder().decode(chunkBase64).decodeToString()
                    return when (controlJSON) {
                        """{"version":1,"op":"acceptV7BodyPreviewSettings"}""" -> {
                            assertEquals(saved, Json.decodeFromString(ExportSettings.serializer(), chunk))
                            """{"ok":true,"result":null}"""
                        }
                        """{"version":1,"op":"renderV7BodyPreview"}""" -> {
                            assertEquals(source, Json.decodeFromString(HealthData.serializer(), chunk))
                            val result = if (candidate == "*") candidate
                            else Base64.getEncoder().encodeToString(candidate.encodeToByteArray())
                            """{"ok":true,"result":"$result"}"""
                        }
                        """{"version":1,"op":"disposeSession"}""" -> {
                            assertTrue(chunk.isEmpty())
                            """{"ok":true,"result":null}"""
                        }
                        else -> error("unexpected synthetic protocol")
                    }
                }
                override fun cancel() { cancels++ }
                override fun close() { closes++ }
            }
        }, evidence::add)
        val repository = ExportRepositoryImpl(manager, MarkdownExporter(), exporter, CsvExporter(),
            ObsidianBasesExporter(), preferences, analyticalV7BodyPreviewObserver = checkNotNull(observer))
        val orchestrator = ExportOrchestrator(health, repository)

        for (reply in listOf(expected, "different", "*")) {
            candidate = reply
            assertEquals(expected, orchestrator.previewDates(listOf(date), saved).days.single().files.single().content)
        }
        assertEquals(listOf(Comparison.MATCH, Comparison.MISMATCH, Comparison.FAILED), evidence)
        assertEquals(listOf(3, 3, 1), listOf(hosts, closes, cancels))

        assertEquals(expected, repository.previewHealthData(source, captured).files.single().content)
        assertEquals(expected, orchestrator.previewDates(listOf(date), captured).days.single().files.single().content)
        assertEquals(2, orchestrator.previewDates(listOf(date, date.minusDays(1)), saved).previewedDateCount)
        offered = source.copy(activity = ActivityData(steps = 123))
        assertEquals(1, orchestrator.previewDates(listOf(date), saved).previewedDateCount)
        assertEquals(3, hosts)
        verify(exactly = 0) { manager.writeFileAtRelativePath(any(), any(), any(), any()) }
        verify(exactly = 0) { manager.writeFile(any(), any(), any(), any(), any(), any()) }
    }
}
