package com.healthmd.export

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow.Comparison
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.FrontmatterKeyStyle
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.BulletStyle
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Base64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AnalyticalV7BodyPreviewShadowTest {
    @Test fun bodyPreviewKeepsKotlinAuthority() = verifyNativePreview("renderV7BodyPreview")

    @Test fun threeGroupPreviewKeepsKotlinAuthority() = verifyNativePreview("renderV7ExpansionPreview")

    @Test fun fourFormatPreviewKeepsKotlinAuthorityForMismatchAndIncompleteReply() =
        verifyNativePreview("renderV7FourFormatPreview")

    @Test fun fourFormatMetadataKeepsKotlinPreviewAndWriteAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true)

    @Test fun appendPreviewComparesTheBaselineFromTheNativeRead() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true, writeMode = WriteMode.APPEND)

    @Test fun updatePreviewComparesTheBaselineFromTheNativeRead() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true, writeMode = WriteMode.UPDATE)

    @Test fun appendUsesMissingAndEmptyBaselinesInTheSameExport() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true, writeMode = WriteMode.APPEND, mixed = true)

    @Test fun updateUsesMissingAndEmptyBaselinesInTheSameExport() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true, writeMode = WriteMode.UPDATE, mixed = true)

    @Test fun heartAndVitalsKeepNativePreviewAndWriteAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, heartAndVitals = true)

    @Test fun sleepAndMobilityKeepNativePreviewAndWriteAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, heartAndVitals = true, sleepAndMobility = true)

    @Test fun reproductiveAndMindfulnessKeepNativePreviewAndWriteAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, heartAndVitals = true,
            sleepAndMobility = true, reproductiveAndMindfulness = true)

    @Test fun configuredPathsKeepNativePublicationAuthority() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true,
            writeMode = WriteMode.UPDATE, configuredPath = true)

    @Test fun savedLocalizedDateKeepsNativePublicationAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true,
            sleepAndMobility = true, displayDate = DateFormatPreference.FRIENDLY)

    @Test fun savedLocalizedClockKeepsNativePublicationAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true,
            sleepAndMobility = true, clockStyle = TimeFormatPreference.HOUR_12_SECONDS)

    @Test fun savedImperialUnitsKeepNativePublicationAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, heartAndVitals = true,
            unitPreference = UnitPreference.IMPERIAL)

    @Test fun savedCamelCaseFrontmatterKeepsNativePublicationAuthority() =
        verifyNativePreview("renderV7FolderDestinationPreview", includeMetadata = true, writeMode = WriteMode.APPEND,
            frontmatter = FrontmatterConfiguration().withKeyStyle(FrontmatterKeyStyle.CAMEL_CASE))

    @Test fun savedCustomMarkdownTemplateKeepsNativePublicationAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, sleepAndMobility = true,
            markdownTemplate = MarkdownTemplateConfig(
                style = MarkdownTemplateStyle.CUSTOM,
                customTemplate = "{{date}}\n{{#sleep}}sleep\n{{sleep_metrics}}{{/sleep}}\n{{metrics}}",
                sectionHeaderLevel = 3,
                bulletStyle = BulletStyle.PLUS,
                useEmoji = true,
            ))

    @Test fun nativeCategoryAndMetricSelectionKeepCapturedDataAndPublicationAuthority() =
        verifyNativePreview("renderV7FourFormatPreview", includeMetadata = true, heartAndVitals = true,
            sleepAndMobility = true, dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = true),
            metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "weight", "resting_hr")))

    private fun verifyNativePreview(
        operation: String,
        includeMetadata: Boolean = false,
        writeMode: WriteMode = WriteMode.OVERWRITE,
        mixed: Boolean = false,
        heartAndVitals: Boolean = false,
        sleepAndMobility: Boolean = false,
        reproductiveAndMindfulness: Boolean = false,
        configuredPath: Boolean = false,
        displayDate: DateFormatPreference = DateFormatPreference.ISO8601,
        clockStyle: TimeFormatPreference = TimeFormatPreference.HOUR_24,
        unitPreference: UnitPreference = UnitPreference.METRIC,
        frontmatter: FrontmatterConfiguration = FrontmatterConfiguration(),
        markdownTemplate: MarkdownTemplateConfig = MarkdownTemplateConfig(),
        dataTypes: DataTypeSelection = DataTypeSelection(),
        metricSelection: MetricSelectionState = MetricSelectionState(),
    ) = runTest {
        val expanded = operation != "renderV7BodyPreview"
        val destination = writeMode != WriteMode.OVERWRITE
        val allFormats = operation == "renderV7FourFormatPreview" || destination
        val formats = if (allFormats) ExportFormat.entries.toSet() else setOf(ExportFormat.JSON)
        val fixture = ExportSignatureFixtures.syntheticDayV7
        val base = if (expanded) HealthData(fixture.date, activity = fixture.activity, body = fixture.body, nutrition = fixture.nutrition)
        else HealthData(fixture.date, body = fixture.body)
        val cardiac = if (heartAndVitals) base.copy(heart = fixture.heart, vitals = fixture.vitals) else base
        val sleepMobility = if (sleepAndMobility) cardiac.copy(sleep = fixture.sleep, mobility = fixture.mobility) else cardiac
        val rawSource = if (reproductiveAndMindfulness) sleepMobility.copy(
            reproductiveHealth = fixture.reproductiveHealth, mindfulness = fixture.mindfulness,
        ) else sleepMobility
        val date = rawSource.date
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val bodySettings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = formats,
            includeMetadata = includeMetadata,
            formatCustomization = FormatCustomization.analyticalDefault().copy(
                dateFormat = displayDate, timeFormat = clockStyle, unitPreference = unitPreference, frontmatterConfig = frontmatter, markdownTemplate = markdownTemplate,
            ),
            writeMode = writeMode, dataTypes = dataTypes, metricSelection = metricSelection)
            .withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)
        val expansionSettings = if (expanded) bodySettings
            .withDetailChoice(ExportDetailGroup.ACTIVITY, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.NUTRITION, ExportDetailChoice.DETAILED)
        else bodySettings
        val cardiacSettings = if (heartAndVitals) expansionSettings
            .withDetailChoice(ExportDetailGroup.HEART, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.VITALS, ExportDetailChoice.DETAILED)
        else expansionSettings
        val sleepMobilitySettings = if (sleepAndMobility) cardiacSettings
            .withDetailChoice(ExportDetailGroup.SLEEP, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.MOBILITY, ExportDetailChoice.DETAILED)
        else cardiacSettings
        val detailSettings = if (reproductiveAndMindfulness) sleepMobilitySettings
            .withDetailChoice(ExportDetailGroup.REPRODUCTIVE_HEALTH, ExportDetailChoice.DETAILED)
            .withDetailChoice(ExportDetailGroup.MINDFULNESS, ExportDetailChoice.DETAILED)
        else sleepMobilitySettings
        val saved = if (configuredPath) detailSettings.copy(
            filenameFormat = "daily-{date}", subfolder = "/archive/source/", folderStructure = "{year}/{month}",
        ) else detailSettings
        val captured = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val configuredSelection = dataTypes != DataTypeSelection() || metricSelection != MetricSelectionState()
        val source = if (configuredSelection) rawSource
            .filtered(saved.effectiveDataTypeSelection()).filtered(saved.metricSelection, clock) else rawSource
        val exporter = JsonExporter()
        val evidence = mutableListOf<Comparison>()
        val manager = mockk<FileExportManager>()
        val preferences = mockk<SettingsRepository>()
        val folder = "content://synthetic.v7/tree/root"
        coEvery { preferences.getExportFolderUri() } returns if (destination) folder else null
        val readPaths = mutableListOf<String>()
        var unreadablePath: String? = null
        val prior = mapOf("markdown" to "## Custom\nmy note", "bases" to "", "json" to "{}", "csv" to "old csv")
            .mapValues { (format, bytes) -> if (mixed && (format == "json" || format == "csv")) null else bytes }
        val prefix = if (configuredPath) "archive/source/2026/03/daily-$date" else "health/$date"
        val paths = listOf("$prefix.md", "$prefix-bases.md", "$prefix.json", "$prefix.csv")
        val priorByPath = paths.zip(prior.values).toMap()
        every { manager.readFileAtRelativePath(folder, any()) } answers {
            val path = secondArg<String>()
            readPaths += path
            if (path == unreadablePath) null else priorByPath[path]
        }
        every { manager.readPreviewFile(folder, any()) } answers {
            val path = secondArg<String>()
            readPaths += path
            FileExportManager.PreviewFileRead(if (path == unreadablePath) null else priorByPath[path],
                missing = path != unreadablePath && path in priorByPath && priorByPath[path] == null)
        }
        every { manager.fileExistsAtRelativePath(folder, any()) } answers {
            secondArg<String>() == unreadablePath || priorByPath[secondArg<String>()] != null
        }
        val health = mockk<HealthRepository>()
        var offered = rawSource
        coEvery { health.resolveCaptureContext(any(), any()) } returns clock
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            listOf(offered.copy(date = firstArg<List<java.time.LocalDate>>().single()))
        }
        every { health.isBeforeFirstUnlock() } returns false
        var hosts = 0
        var closes = 0
        var cancels = 0
        var response = ""
        val observer = QualifiedAnalyticalV7FolderShadow.observer(TypeScriptDailyShadowHostFactory {
            hosts++
            object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val chunk = Base64.getDecoder().decode(chunkBase64).decodeToString()
                    return when (controlJSON) {
                        """{"version":1,"op":"acceptV7BodyPreviewSettings"}""" -> {
                            val configuration = Json.parseToJsonElement(chunk).jsonObject
                            val nativeDates = configuration["localizedDisplayDates"]
                            val expectedDates = if (displayDate == DateFormatPreference.ISO8601) null
                                else buildJsonObject {
                                    put(date.toString(), displayDate.format(date))
                                    val sleepDates = source.sleep.sessions.single()
                                    val startDay = sleepDates.startTime.toLocalDate()
                                    val endDay = sleepDates.endTime.toLocalDate()
                                    put(startDay.toString(), displayDate.format(startDay))
                                    put(endDay.toString(), displayDate.format(endDay))
                                }
                            assertEquals(expectedDates, nativeDates)
                            val expectedPeriods = if (clockStyle == TimeFormatPreference.HOUR_12_SECONDS) {
                                val labels = DateTimeFormatter.ofPattern("a")
                                buildJsonObject {
                                    put("am", LocalTime.MIDNIGHT.format(labels))
                                    put("pm", LocalTime.NOON.format(labels))
                                }
                            } else null
                            assertEquals(expectedPeriods, configuration["localizedClockPeriods"])
                            assertEquals(saved, Json.decodeFromString(ExportSettings.serializer(),
                                JsonObject(configuration - "localizedDisplayDates" - "localizedClockPeriods").toString()))
                            """{"ok":true,"result":null}"""
                        }
                        """{"version":1,"op":"$operation"}""" -> {
                            assertEquals(source, Json.decodeFromString(HealthData.serializer(), chunk))
                            response
                        }
                        """{"version":1,"op":"disposeSession"}""" -> {
                            assertTrue(chunk.isEmpty())
                            """{"ok":true,"result":null}"""
                        }
                        else -> {
                            val baseline = prior.entries.single { (format, content) -> controlJSON ==
                                """{"version":1,"op":"acceptV7FolderBaseline","format":"$format","present":${content != null}}""" }
                            assertEquals(baseline.value.orEmpty(), chunk)
                            """{"ok":true,"result":null}"""
                        }
                    }
                }
                override fun cancel() { cancels++ }
                override fun close() { closes++ }
            }
        }, evidence::add)
        val repository = ExportRepositoryImpl(manager, MarkdownExporter(), exporter, CsvExporter(),
            ObsidianBasesExporter(), preferences, analyticalV7FolderObserver = checkNotNull(observer))
        val orchestrator = ExportOrchestrator(health, repository)

        val incumbent = repository.previewHealthData(source, captured)
        assertEquals(formats.toList(), incumbent.files.map { it.format })
        val expected = incumbent.files.map { it.content }
        val keys = if (allFormats) listOf("markdown", "bases", "json", "csv") else listOf("json")
        fun reply(values: List<String>): String {
            val chunks = values.map { Base64.getEncoder().encodeToString(it.encodeToByteArray()) }
            val result = if (allFormats) buildJsonObject { keys.zip(chunks).forEach { (key, value) -> put(key, value) } }
            else JsonPrimitive(chunks.single())
            return """{"ok":true,"result":$result}"""
        }

        val mismatch = if (allFormats) expected.reversed() else listOf("different")
        val malformed = if (allFormats) reply(expected.dropLast(1)) else """{"ok":true,"result":"*"}"""
        for (candidate in listOf(reply(expected), reply(mismatch), malformed)) {
            response = candidate
            readPaths.clear()
            assertEquals(incumbent, orchestrator.previewDates(listOf(date), saved).days.single())
            if (destination) assertEquals(paths, readPaths)
        }
        assertEquals(listOf(Comparison.MATCH, Comparison.MISMATCH, Comparison.FAILED), evidence)
        assertEquals(listOf(3, 3, 1), listOf(hosts, closes, cancels))
        assertEquals(incumbent, orchestrator.previewDates(listOf(date), captured).days.single())
        assertEquals(2, orchestrator.previewDates(listOf(date, date.minusDays(1)), saved).previewedDateCount)
        val incompatible = saved.copy(detailOverrides = saved.detailOverrides + ("heart" to "sessions"))
        assertEquals(1, orchestrator.previewDates(listOf(date), incompatible).previewedDateCount)
        if (configuredSelection) {
            assertTrue(rawSource != source)
            assertEquals(ExportSignatureFixtures.syntheticDayV7.activity.steps, source.activity.steps)
            assertEquals(null, source.heart.restingHeartRate)
            assertEquals(null, source.body.bmi)
            val empty = saved.copy(dataTypes = dataTypes.deselectAll())
            val emptyPreview = orchestrator.previewDates(listOf(date), empty)
            assertEquals(0, emptyPreview.previewedDateCount)
            assertTrue(emptyPreview.days.isEmpty())
            val withNativeRecordCompanion = saved.copy(metricSelection = metricSelection.withNativeDetail("steps", true))
            assertEquals(1, orchestrator.previewDates(listOf(date), withNativeRecordCompanion).previewedDateCount)
        }
        if (destination) {
            offered = source
            unreadablePath = paths.last()
            assertEquals(1, orchestrator.previewDates(listOf(date), saved).previewedDateCount)
        }
        assertEquals(3, hosts)
        verify(exactly = 0) { manager.writeFileAtRelativePath(any(), any(), any(), any()) }
        verify(exactly = 0) { manager.writeFile(any(), any(), any(), any(), any(), any()) }

        if (allFormats && !destination) {
            offered = source
            coEvery { preferences.getExportFolderUri() } returns "content://synthetic.v7/tree/root"
            coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            val written = mutableListOf<Pair<String, String>>()
            every { manager.writeFile(any(), any(), any(), any(), any(), any()) } answers {
                assertEquals(FileExportManager.WriteMode.OVERWRITE, arg<FileExportManager.WriteMode>(5))
                written += "${arg<String>(1)}/${arg<String>(2)}.${arg<String>(3)}" to arg<String>(4)
                true
            }
            val nativeFiles = incumbent.files.map { it.relativePath to it.content }
            assertTrue(orchestrator.exportDates(listOf(date), saved).isFullSuccess)
            assertEquals(nativeFiles, written)
            assertEquals(3, hosts)
            evidence.clear()
            for (candidate in listOf(reply(expected), reply(mismatch), malformed)) {
                written.clear()
                response = candidate
                val result = withInteractiveRouteConsent { orchestrator.exportDates(listOf(date), saved) }
                assertTrue(result.isFullSuccess)
                assertEquals(nativeFiles, written)
            }
            assertEquals(listOf(Comparison.MATCH, Comparison.MISMATCH, Comparison.FAILED), evidence)
            assertEquals(listOf(6, 6, 2), listOf(hosts, closes, cancels))
        }

        if (destination) {
            unreadablePath = null
            coEvery { health.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            val written = mutableListOf<String>()
            var failedPath: String? = null
            var missingBaseline: String? = null
            every { manager.writeFileCapturingPublication(folder, any(), any(), any(), any(), any()) } answers {
                val path = "${arg<String>(1)}/${arg<String>(2)}.${arg<String>(3)}"
                written += path
                val succeeded = path != failedPath
                val merged = if (succeeded && path != missingBaseline) FileExportManager.PublishedFile(
                    priorByPath.getValue(path), incumbent.files.single { it.relativePath == path }.content,
                ) else null
                FileExportManager.CapturedWrite(succeeded, merged)
            }
            evidence.clear()
            for (candidate in listOf(reply(expected), reply(mismatch), malformed)) {
                written.clear()
                readPaths.clear()
                response = candidate
                assertTrue(withInteractiveRouteConsent { orchestrator.exportDates(listOf(date), saved) }.isFullSuccess)
                assertEquals(paths, written)
                assertTrue(readPaths.isEmpty())
            }
            assertEquals(listOf(Comparison.MATCH, Comparison.MISMATCH, Comparison.FAILED), evidence)
            assertEquals(listOf(6, 6, 2), listOf(hosts, closes, cancels))

            written.clear()
            failedPath = paths[1]
            assertTrue(!withInteractiveRouteConsent { orchestrator.exportDates(listOf(date), saved) }.isFullSuccess)
            assertEquals(paths.take(2), written)
            failedPath = null
            missingBaseline = paths.last()
            written.clear()
            assertTrue(withInteractiveRouteConsent { orchestrator.exportDates(listOf(date), saved) }.isFullSuccess)
            assertEquals(paths, written)
            assertEquals(6, hosts)
        }
    }
}
