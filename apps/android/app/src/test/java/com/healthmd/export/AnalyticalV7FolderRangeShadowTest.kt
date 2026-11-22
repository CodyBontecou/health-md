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
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AnalyticalV7FolderRangeShadowTest {
    @Test fun nativeRangeRetainsPreviewAndPublicationOrder() = runTest {
        val range = Range()
        val native = range.nativePreview()
        val compared = range.orchestrator(range.observer())

        assertEquals(native, compared.previewDates(range.days.reversed() + range.oldest, range.settings))
        assertEquals(listOf(listOf(range.newest), listOf(range.empty), listOf(range.oldest)), range.requests)
        assertEquals(listOf(range.newest, range.oldest), range.comparedDates)
        assertTrue(range.writes.isEmpty())
        range.requests.clear()
        range.comparedDates.clear()
        range.evidence.clear()

        val result = withInteractiveRouteConsent { compared.exportDates(range.days, range.settings) }
        assertEquals(2, result.successCount)
        assertEquals(range.days, range.requests.flatten())
        assertEquals(range.empty, result.failedDateDetails.single().date)
        assertEquals(ExportFailureReason.NO_HEALTH_DATA, result.failedDateDetails.single().reason)
        assertEquals(listOf(range.oldest, range.newest), range.comparedDates)
        assertEquals(native.days.reversed().flatMap { day -> day.files.map { it.relativePath to it.content } }, range.writes)
        assertEquals(listOf(Comparison.MATCH, Comparison.MATCH), range.evidence)
        assertEquals(4, range.closed.get())
    }

    @Test fun cancelledComparisonLeavesOnlyEarlierNativeWrites() = runTest {
        val range = Range()
        val native = range.nativePreview()
        lateinit var export: Deferred<ExportResult>
        val compared = range.orchestrator(range.observer { date ->
            if (date == range.newest) export.cancel()
        })
        export = async(start = CoroutineStart.LAZY) {
            withInteractiveRouteConsent { compared.exportDates(range.days, range.settings) }
        }
        try {
            export.await()
            fail("The cancelled export must not complete normally")
        } catch (_: CancellationException) {
            assertTrue(export.isCancelled)
        }
        assertEquals(range.days, range.requests.flatten())
        assertEquals(listOf(range.oldest, range.newest), range.comparedDates)
        assertEquals(native.days.single { it.date == range.oldest }.files.map { it.relativePath to it.content }, range.writes)
        assertEquals(listOf(Comparison.MATCH), range.evidence)
        assertEquals(2, range.closed.get())
    }

    private class Range {
        private val seed = ExportSignatureFixtures.syntheticDayV7
        val newest = seed.date
        val empty = newest.minusDays(1)
        val oldest = newest.minusDays(2)
        val days = listOf(oldest, empty, newest)
        val requests = mutableListOf<List<LocalDate>>()
        val writes = mutableListOf<Pair<String, String>>()
        val comparedDates = mutableListOf<LocalDate>()
        val evidence = mutableListOf<Comparison>()
        val closed = AtomicInteger()
        val settings = ExportSettings(
            exportFormats = ExportFormat.entries.toSet(),
            formatCustomization = FormatCustomization.analyticalDefault(),
            dataTypes = DataTypeSelection().deselectAll().copy(body = true, activity = true),
            metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "weight", "distance")),
            filenameFormat = "day-{date}",
            folderStructure = "{year}/{month}",
        ).withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.ACTIVITY, ExportDetailChoice.DETAILED)

        private val source = mapOf(
            newest to seed,
            empty to HealthData(empty),
            oldest to HealthData(oldest, activity = ActivityData(steps = 1539, walkingRunningDistance = 1200.0)),
        )
        private val captureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        private val capture = mockk<HealthRepository>()
        private val preferences = mockk<SettingsRepository>()
        private val manager = mockk<FileExportManager>()
        private val replies = mutableMapOf<LocalDate, String>()

        init {
            coEvery { capture.resolveCaptureContext(any(), any()) } returns captureContext
            coEvery { capture.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val dates = firstArg<List<LocalDate>>()
                requests += dates
                dates.map(source::getValue)
            }
            every { capture.isBeforeFirstUnlock() } returns false
            val folder = "content://synthetic.v7.range/tree/root"
            coEvery { preferences.getExportFolderUri() } returns folder
            every { manager.writeFile(folder, any(), any(), any(), any(), any()) } answers {
                assertEquals(FileExportManager.WriteMode.OVERWRITE, arg<FileExportManager.WriteMode>(5))
                writes += "${arg<String>(1)}/${arg<String>(2)}.${arg<String>(3)}" to arg<String>(4)
                true
            }
        }

        fun orchestrator(observer: AnalyticalV7FolderObserver? = null) =
            ExportOrchestrator(capture, ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                ObsidianBasesExporter(), preferences, analyticalV7FolderObserver = observer))

        suspend fun nativePreview() = orchestrator().previewDates(days, settings).also { preview ->
            assertEquals(listOf(newest, oldest), preview.days.map { it.date })
            assertTrue(writes.isEmpty())
            requests.clear()
            for (day in preview.days) {
                assertEquals(ExportFormat.entries, day.files.map { it.format })
                val keys = listOf("markdown", "bases", "json", "csv")
                val fields = buildJsonObject {
                    for ((key, file) in keys.zip(day.files)) {
                        put(key, Base64.getEncoder().encodeToString(file.content.encodeToByteArray()))
                    }
                }
                replies[day.date] = """{"ok":true,"result":$fields}"""
            }
        }

        fun observer(onCompare: (LocalDate) -> Unit = {}): AnalyticalV7FolderObserver = checkNotNull(
            QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
                object : TypeScriptDailyShadowHostClient {
                    override fun execute(controlJSON: String, chunkBase64: String): String = when (controlJSON) {
                        """{"version":1,"op":"acceptV7BodyPreviewSettings"}""" -> {
                            assertEquals(settings, Json.decodeFromString(ExportSettings.serializer(),
                                Base64.getDecoder().decode(chunkBase64).decodeToString()))
                            """{"ok":true,"result":null}"""
                        }
                        """{"version":1,"op":"renderV7FourFormatPreview"}""" -> {
                            val data = Json.decodeFromString(HealthData.serializer(),
                                Base64.getDecoder().decode(chunkBase64).decodeToString())
                            val expected = source.getValue(data.date).filtered(settings.effectiveDataTypeSelection())
                                .filtered(settings.metricSelection, captureContext)
                            assertEquals(expected, data)
                            comparedDates += data.date
                            onCompare(data.date)
                            replies.getValue(data.date)
                        }
                        """{"version":1,"op":"disposeSession"}""" -> """{"ok":true,"result":null}"""
                        else -> error("Unexpected v7 operation")
                    }

                    override fun cancel() = Unit
                    override fun close() {
                        closed.incrementAndGet()
                    }
                }
            }, evidence::add)
        )
    }
}
