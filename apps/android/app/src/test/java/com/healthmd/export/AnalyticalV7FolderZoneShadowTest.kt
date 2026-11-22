package com.healthmd.export

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.AnalyticalV7FolderObserver
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepSessionEntry
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.Base64
import kotlin.time.toKotlinDuration
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AnalyticalV7FolderZoneShadowTest {
    private val settings = ExportSettings(
        exportFormats = ExportFormat.entries.toSet(),
        dataTypes = DataTypeSelection().deselectAll().copy(body = true, sleep = true),
        formatCustomization = FormatCustomization.analyticalDefault().copy(
            dateFormat = DateFormatPreference.EU_DOT, timeFormat = TimeFormatPreference.HOUR_24_SECONDS,
        ),
        filenameFormat = "day-{date}",
        folderStructure = "{year}/{month}",
    ).withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.SLEEP, ExportDetailChoice.DETAILED)

    @Test fun previewAndWriteRetainNativeSleepOwnerAndSourceOffsets() = runTest {
        val cases = listOf(
            Triple("America/New_York", "2026-03-08T01:30:00.123456789-05:00", "2026-03-08T03:30:00.123456789-04:00"),
            Triple("America/New_York", "2026-11-01T01:30:00.123456789-04:00", "2026-11-01T01:30:00.123456789-05:00"),
            Triple("Asia/Kathmandu", "2026-03-07T23:30:00.987654321+05:45", "2026-03-08T01:15:00.987654321+05:45"),
        )
        for ((zone, startText, endText) in cases) {
            val start = OffsetDateTime.parse(startText)
            val end = OffsetDateTime.parse(endText)
            val date = start.toLocalDate()
            val dates = listOf(date)
            val context = AndroidCaptureContext(ZoneId.of(zone), SleepDayAttribution.NIGHT_BEGINS)
            val session = SleepSessionEntry(
                startTime = start.toLocalDateTime(),
                endTime = end.toLocalDateTime(),
                title = "Synthetic sleep",
                exactStartTime = ExactSourceTimestamp.from(start.toInstant(), start.offset),
                exactEndTime = ExactSourceTimestamp.from(end.toInstant(), end.offset),
            )
            val source = HealthData(
                date,
                body = BodyData(weight = 73.0),
                sleep = SleepData(
                    totalDuration = Duration.between(start.toInstant(), end.toInstant()).toKotlinDuration(),
                    sessions = listOf(session),
                    sessionStart = session.startTime,
                    sessionEnd = session.endTime,
                ),
            )
            val expectedCapture = source.filtered(settings.effectiveDataTypeSelection()).filtered(settings.metricSelection, context)
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } returns context
            coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                assertEquals(dates, firstArg<List<LocalDate>>())
                assertEquals(context.zoneId, arg<ZoneId>(3))
                listOf(source)
            }
            every { health.isBeforeFirstUnlock() } returns false
            val folder = "content://synthetic.v7.zone/tree/root"
            val preferences = mockk<SettingsRepository>()
            coEvery { preferences.getExportFolderUri() } returns folder
            val writes = mutableListOf<Pair<String, String>>()
            val manager = mockk<FileExportManager>()
            every { manager.writeFile(folder, any(), any(), any(), any(), any()) } answers {
                assertEquals(FileExportManager.WriteMode.OVERWRITE, arg<FileExportManager.WriteMode>(5))
                writes += "${arg<String>(1)}/${arg<String>(2)}.${arg<String>(3)}" to arg<String>(4)
                true
            }
            fun repository(observer: AnalyticalV7FolderObserver? = null) =
                ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                    preferences, analyticalV7FolderObserver = observer)

            val baseline = ExportOrchestrator(health, repository()).previewDates(dates, settings)
            val files = baseline.days.single().files
            assertEquals(ExportFormat.entries, files.map { it.format })
            assertEquals(files.map { settings.aggregateRelativePath(date, it.format) }, files.map { it.relativePath })
            val reply = buildJsonObject {
                for ((key, file) in listOf("markdown", "bases", "json", "csv").zip(files)) {
                    put(key, Base64.getEncoder().encodeToString(file.content.encodeToByteArray()))
                }
            }
            val evidence = mutableListOf<Comparison>()
            var renders = 0
            val observer = QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
                object : TypeScriptDailyShadowHostClient {
                    override fun execute(controlJSON: String, chunkBase64: String): String = when (controlJSON) {
                        """{"version":1,"op":"acceptV7BodyPreviewSettings"}""" -> {
                            val raw = Base64.getDecoder().decode(chunkBase64).decodeToString()
                            assertEquals(settings, Json.decodeFromString(ExportSettings.serializer(), raw))
                            """{"ok":true,"result":null}"""
                        }
                        """{"version":1,"op":"renderV7FourFormatPreview"}""" -> {
                            val raw = Base64.getDecoder().decode(chunkBase64).decodeToString()
                            val captured = Json.decodeFromString(HealthData.serializer(), raw)
                            assertEquals(expectedCapture, captured)
                            assertEquals(session.exactStartTime, captured.sleep.sessions.single().exactStartTime)
                            assertEquals(session.exactEndTime, captured.sleep.sessions.single().exactEndTime)
                            renders++
                            """{"ok":true,"result":$reply}"""
                        }
                        """{"version":1,"op":"disposeSession"}""" -> """{"ok":true,"result":null}"""
                        else -> error("Unexpected v7 operation")
                    }
                    override fun cancel() = Unit
                    override fun close() = Unit
                }
            }, evidence::add)
            val compared = ExportOrchestrator(health, repository(checkNotNull(observer)))
            assertEquals(baseline, compared.previewDates(dates, settings))
            assertTrue(writes.isEmpty())
            assertEquals(1, renders)
            assertEquals(listOf(Comparison.MATCH), evidence)
            assertEquals(1, withInteractiveRouteConsent { compared.exportDates(dates, settings) }.successCount)
            assertEquals(2, renders)
            assertEquals(listOf(Comparison.MATCH, Comparison.MATCH), evidence)
            assertEquals(files.map { it.relativePath to it.content }, writes)
            coVerify(exactly = 3) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
        }
    }

    @Test fun nativeProfileAuthoritiesStayOutsideTheV7Shadow() = runTest {
        val zone = ZoneId.of("America/New_York")
        val contexts = listOf(
            AndroidCaptureContext(zone, SleepDayAttribution.MORNING_ENDS),
            AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS, exportProfileID = "android-analytical-v5"),
        )
        val data = HealthData(
            LocalDate.of(2026, 11, 1),
            body = BodyData(weight = 73.0),
            sleep = SleepData(
                totalDuration = Duration.ofHours(8).toKotlinDuration(),
                sessionStart = LocalDateTime.of(2026, 10, 31, 23, 0),
                sessionEnd = LocalDateTime.of(2026, 11, 1, 7, 0),
            ),
        )
        for (context in contexts) {
            val captured = settings.copy(executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
            QualifiedAnalyticalV7FolderShadow.withFreshOwner(1, settings, captured, data) { native ->
                assertSame(data, native)
            }
        }
    }
}
